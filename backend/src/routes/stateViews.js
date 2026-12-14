import { query } from '../db.js';
import { decryptPassword, sanitizeBatchForUser } from '../security.js';
import { hasPerm, resolvePermissions } from '../permissions.js';
import { addDays, getTodayStr, round2 } from '../utils/pharmaMath.js';

export function parsePageParams(q = {}, defaultLimit = 12) {
  const page = Math.max(1, parseInt(q.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(q.limit, 10) || defaultLimit));
  const offset = (page - 1) * limit;
  const search = String(q.search || '').trim();
  const filter = String(q.filter || 'all').trim();
  const subTab = String(q.subTab || '').trim();
  return { page, limit, offset, search, filter, subTab };
}

export function buildPagination(page, limit, totalItems) {
  const total = Math.max(0, Number(totalItems) || 0);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return { page: Math.min(page, totalPages), limit, totalItems: total, totalPages };
}

function mapPartyRow(p) {
  return {
    id: p.id,
    shop_id: p.shop_id,
    panel_scope: p.panel_scope,
    name: p.name,
    type: p.type,
    mobile: p.mobile,
    state: p.state,
    stateCode: p.state_code,
    gstin: p.gstin,
    dlNo: p.dl_no,
    dlExpiry: p.dl_expiry,
    openingBalance: Number(p.opening_balance),
    currentBalance: Number(p.current_balance)
  };
}

function mapMedRow(m) {
  return {
    ...m,
    gst_rate: Number(m.gst_rate),
    mrp_per_strip: Number(m.mrp_per_strip),
    ptr_per_strip: Number(m.ptr_per_strip)
  };
}

async function attachInvoiceItems(invoices) {
  if (!invoices.length) return [];
  const ids = invoices.map(i => i.id);
  const itemsRes = await query(
    'SELECT * FROM sales_invoice_items WHERE invoice_id = ANY($1::text[]) ORDER BY id ASC',
    [ids]
  );
  const map = new Map();
  for (const it of itemsRes.rows) {
    const list = map.get(it.invoice_id) || [];
    list.push({
      ...it,
      rate_per_base: Number(it.rate_per_base),
      gst_rate: Number(it.gst_rate),
      taxable: Number(it.taxable),
      gst_amt: Number(it.gst_amt),
      amount: Number(it.amount)
    });
    map.set(it.invoice_id, list);
  }
  return invoices.map(inv => ({
    ...inv,
    subtotal: Number(inv.subtotal),
    total_gst: Number(inv.total_gst),
    total: Number(inv.total),
    paid: Number(inv.paid),
    items: map.get(inv.id) || []
  }));
}

async function attachPurchaseItems(purchases) {
  if (!purchases.length) return [];
  const ids = purchases.map(p => p.id);
  const itemsRes = await query(
    'SELECT * FROM purchase_items WHERE purchase_id = ANY($1::text[]) ORDER BY id ASC',
    [ids]
  );
  const map = new Map();
  for (const it of itemsRes.rows) {
    const list = map.get(it.purchase_id) || [];
    list.push({
      ...it,
      rate_per_strip: Number(it.rate_per_strip),
      gst_rate: Number(it.gst_rate),
      taxable: Number(it.taxable),
      gst_amt: Number(it.gst_amt),
      amount: Number(it.amount)
    });
    map.set(it.purchase_id, list);
  }
  return purchases.map(p => ({
    ...p,
    subtotal: Number(p.subtotal),
    total_gst: Number(p.total_gst),
    total: Number(p.total),
    paid: Number(p.paid),
    items: map.get(p.id) || []
  }));
}

export async function loadSessionMeta(user) {
  const today = getTodayStr();
  const nextDay = addDays(today, 1);
  const isAdminUser = user?.role === 'ADMIN';
  const [lockRes, todayDcRes, unreadRes] = await Promise.all([
    isAdminUser
      ? Promise.resolve({ rows: [] })
      : query(
          `SELECT business_date, status
           FROM day_closings
           WHERE shop_id = 'SHOP-1'
             AND business_date <= $1 AND status = 'MISMATCHED'
           ORDER BY business_date ASC LIMIT 1`,
          [today]
        ),
    query(
      `SELECT business_date, status
       FROM day_closings
       WHERE shop_id = 'SHOP-1' AND business_date = $1 LIMIT 1`,
      [today]
    ),
    query(
      `SELECT COUNT(*)::int AS c
       FROM notifications
       WHERE target_roles @> $1::jsonb AND NOT (read_by @> $2::jsonb)`,
      [JSON.stringify([user.role]), JSON.stringify([user.id])]
    )
  ]);

  const lockRow = lockRes.rows[0] || null;
  const todayDc = todayDcRes.rows[0] || null;
  const postEodMode = Boolean(todayDc && ['PENDING', 'RECONCILED', 'MISMATCHED'].includes(todayDc.status));
  return {
    dayEndLock: lockRow
      ? {
          locked: true,
          business_date: lockRow.business_date,
          status: lockRow.status,
          postEodMode,
          postEodDate: nextDay,
          todayClosingStatus: todayDc?.status || null
        }
      : {
          locked: false,
          business_date: null,
          status: null,
          postEodMode,
          postEodDate: nextDay,
          todayClosingStatus: todayDc?.status || null
        },
    unreadNotifCount: Number(unreadRes.rows[0]?.c || 0)
  };
}

export async function loadCoreContext(user, includeMasters = false) {
  const meta = await loadSessionMeta(user);
  let states;
  let categories;
  if (includeMasters) {
    const [stRes, catRes] = await Promise.all([
      query('SELECT code, name, state_type FROM states WHERE is_active = TRUE ORDER BY name ASC'),
      query('SELECT id, name FROM medicine_categories ORDER BY name ASC')
    ]);
    states = stRes.rows;
    categories = catRes.rows;
  }

  return {
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      panel_scope: user.panel_scope,
      name: user.name,
      title: user.title,
      permissions: user.permissions
    },
    ...meta,
    ...(states ? { states } : {}),
    ...(categories ? { categories } : {})
  };
}

export async function loadOverviewSlice(user) {
  const today = getTodayStr();
  const nearLimitDate = addDays(today, 60);
  const isSuper = user.role === 'SUPERADMIN';
  const isAdminOrSuper = user.role === 'ADMIN' || isSuper;
  const canViewCost = isSuper || hasPerm(user, 'view_purchase_cost');
  const canSeePurchases = isSuper || isAdminOrSuper || hasPerm(user, 'create_purchase') || hasPerm(user, 'view_purchase_cost');
  const channel = user.panel_scope === 'RETAIL' ? 'RETAIL' : 'WHOLESALE';

  const [
    stockAggRes,
    salesTodayRes,
    partyAggRes,
    alertsAggRes,
    expiryWatchRes,
    recentSalesRes,
    recentPurRes,
    reminderNotifsRes
  ] = await Promise.all([
    query(
      `WITH med_stock AS (
         SELECT m.id, m.min_base_qty,
                COALESCE(SUM(CASE WHEN b.expiry_date >= $1 THEN (b.sealed_cartons * m.strips_per_box * m.tabs_per_strip + b.open_base_qty) ELSE 0 END), 0) AS valid_base,
                COALESCE(SUM(CASE WHEN b.expiry_date >= $1 THEN ((b.sealed_cartons * m.strips_per_box * m.tabs_per_strip + b.open_base_qty)::numeric / GREATEST(1, m.tabs_per_strip)) ELSE 0 END), 0) AS valid_strips,
                COALESCE(SUM(CASE WHEN b.expiry_date >= $1 THEN ((b.sealed_cartons * m.strips_per_box * m.tabs_per_strip + b.open_base_qty) * b.cost_per_base) ELSE 0 END), 0) AS cost_val
         FROM medicines m
         LEFT JOIN batches b ON b.medicine_id = m.id AND b.shop_id = 'SHOP-1'
         WHERE m.is_active = TRUE
         GROUP BY m.id
       )
       SELECT COUNT(*)::int AS total_medicines,
              COALESCE(SUM(valid_strips), 0)::numeric AS total_strips,
              COALESCE(SUM(cost_val), 0)::numeric AS total_cost,
              COUNT(*) FILTER (WHERE valid_base < min_base_qty)::int AS low_stock_count
       FROM med_stock`,
      [today]
    ),
    query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(total), 0)::numeric AS val
       FROM sales_invoices
       WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND date = $1 ${isSuper ? '' : 'AND channel = $2'}`,
      isSuper ? [today] : [today, channel]
    ),
    query(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'Customer' AND current_balance > 0 THEN current_balance ELSE 0 END), 0)::numeric AS receivable,
         COALESCE(SUM(CASE WHEN type = 'Supplier' AND current_balance > 0 THEN current_balance ELSE 0 END), 0)::numeric AS payable,
         COUNT(*) FILTER (WHERE type = 'Customer' AND dl_expiry < $1)::int AS expired_dl_count
       FROM parties
       WHERE shop_id = 'SHOP-1' ${isSuper ? '' : 'AND panel_scope = $2'}`,
      isSuper ? [today] : [today, channel]
    ),
    query(
      `SELECT
         (SELECT COUNT(*)::int FROM day_closings WHERE shop_id = 'SHOP-1' AND status = 'MISMATCHED') AS mismatch_eods,
         (SELECT COUNT(*)::int FROM day_closings WHERE shop_id = 'SHOP-1' AND status = 'PENDING') AS pending_eods,
         (SELECT COUNT(*)::int FROM cancel_requests WHERE shop_id = 'SHOP-1' AND status = 'PENDING') AS pending_cancels,
         (SELECT COUNT(*)::int FROM quarantine_items WHERE shop_id = 'SHOP-1' AND status = 'QUARANTINE') AS pending_quarantine,
         (SELECT COUNT(*)::int FROM sales_invoices WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND (total - paid) > 0 AND due_date < $1 AND (reminder_sent_at IS NULL OR reminder_sent_at = '')) AS overdue_count`,
      [today]
    ),
    query(
      `SELECT b.*, m.name AS medicine_name, m.rack_id, m.tabs_per_strip, m.strips_per_box
       FROM batches b
       JOIN medicines m ON m.id = b.medicine_id
       WHERE b.shop_id = 'SHOP-1'
         AND m.is_active = TRUE
         AND (b.sealed_cartons > 0 OR b.open_base_qty > 0)
         AND b.expiry_date <= $1
       ORDER BY b.expiry_date ASC
       LIMIT 20`,
      [nearLimitDate]
    ),
    query(
      `SELECT * FROM sales_invoices
       WHERE shop_id = 'SHOP-1' AND status <> 'REVERSED' ${isSuper ? '' : 'AND channel = $1'}
       ORDER BY created_at DESC, id DESC LIMIT 8`,
      isSuper ? [] : [channel]
    ),
    canSeePurchases
      ? query("SELECT * FROM purchases WHERE shop_id = 'SHOP-1' ORDER BY created_at DESC, id DESC LIMIT 8")
      : Promise.resolve({ rows: [] }),
    query(
      `SELECT * FROM notifications
       WHERE type = 'REMINDER'
         AND target_roles @> $1::jsonb
         AND NOT (read_by @> $2::jsonb)
       ORDER BY created_at DESC LIMIT 15`,
      [JSON.stringify([user.role]), JSON.stringify([user.id])]
    )
  ]);

  const sa = stockAggRes.rows[0] || {};
  const st = salesTodayRes.rows[0] || {};
  const pa = partyAggRes.rows[0] || {};
  const aa = alertsAggRes.rows[0] || {};

  const [salesInvoices, purchases, meta] = await Promise.all([
    attachInvoiceItems(recentSalesRes.rows),
    attachPurchaseItems(recentPurRes.rows),
    loadSessionMeta(user)
  ]);

  return {
    ...meta,
    overview: {
      totalMedicines: Number(sa.total_medicines || 0),
      totalSaleableStrips: round2(Number(sa.total_strips || 0)),
      totalCostValue: canViewCost ? round2(Number(sa.total_cost || 0)) : null,
      lowStockCount: Number(sa.low_stock_count || 0),
      todaySalesCount: Number(st.cnt || 0),
      todaySalesVal: round2(Number(st.val || 0)),
      totalReceivable: round2(Number(pa.receivable || 0)),
      totalPayable: round2(Number(pa.payable || 0)),
      expiredDlCount: Number(pa.expired_dl_count || 0),
      mismatchClosingsCount: Number(aa.mismatch_eods || 0),
      pendingEodsCount: Number(aa.pending_eods || 0),
      pendingCancelsCount: Number(aa.pending_cancels || 0),
      pendingQuarantineCount: Number(aa.pending_quarantine || 0),
      overdueInvoicesCount: Number(aa.overdue_count || 0),
      expiryWatch: expiryWatchRes.rows.map(r => ({
        ...sanitizeBatchForUser(r, user),
        medicine_name: r.medicine_name,
        rack_id: r.rack_id,
        tabs_per_strip: Number(r.tabs_per_strip),
        strips_per_box: Number(r.strips_per_box)
      }))
    },
    sales_invoices: salesInvoices,
    purchases,
    notifications: reminderNotifsRes.rows
  };
}

export async function loadSalesSlice(user, qParams) {
  const { page, limit, offset, search } = parsePageParams(qParams, 10);
  const partyId = String(qParams?.partyId || '').trim();
  const isSuper = user.role === 'SUPERADMIN';
  const channel = user.panel_scope === 'RETAIL' ? 'RETAIL' : 'WHOLESALE';
  const searchLike = `%${search.toLowerCase()}%`;

  const whereParts = ["shop_id = 'SHOP-1'"];
  const params = [];
  if (!isSuper) {
    params.push(channel);
    whereParts.push(`panel_scope = $${params.length}`);
  }
  const custRes = await query(`SELECT * FROM parties WHERE ${whereParts.join(' AND ')} AND type = 'Customer' ORDER BY name ASC`, params);

  const invWhere = ["shop_id = 'SHOP-1'"];
  const invParams = [];
  if (!isSuper) {
    invParams.push(channel);
    invWhere.push(`channel = $${invParams.length}`);
  }
  if (partyId) {
    invParams.push(partyId);
    invWhere.push(`party_id = $${invParams.length}`);
  }
  if (search) {
    invParams.push(searchLike);
    const pIdx = invParams.length;
    invWhere.push(
      `(LOWER(id) LIKE $${pIdx} OR LOWER(party_name) LIKE $${pIdx} OR date::text LIKE $${pIdx} OR EXISTS (SELECT 1 FROM sales_invoice_items si WHERE si.invoice_id = sales_invoices.id AND (LOWER(si.medicine_name) LIKE $${pIdx} OR LOWER(si.batch_no) LIKE $${pIdx})))`
    );
  }
  const invSqlWhere = invWhere.join(' AND ');

  const [medRes, batchRes, freqRes, cntRes, invRes] = await Promise.all([
    query('SELECT * FROM medicines WHERE is_active = TRUE ORDER BY name ASC'),
    query(
      `SELECT b.*
       FROM batches b
       JOIN medicines m ON m.id = b.medicine_id
       WHERE b.shop_id = 'SHOP-1' AND m.is_active = TRUE AND (b.sealed_cartons > 0 OR b.open_base_qty > 0)
       ORDER BY b.expiry_date ASC`
    ),
    query(
      `SELECT si.medicine_id
       FROM sales_invoice_items si
       JOIN sales_invoices s ON s.id = si.invoice_id
       WHERE s.shop_id = 'SHOP-1' AND s.status = 'POSTED'
       GROUP BY si.medicine_id
       ORDER BY SUM(si.base_qty) DESC, COUNT(*) DESC
       LIMIT 10`
    ),
    query(`SELECT COUNT(*)::int AS c FROM sales_invoices WHERE ${invSqlWhere}`, invParams),
    query(
      `SELECT * FROM sales_invoices WHERE ${invSqlWhere} ORDER BY created_at DESC, id DESC LIMIT $${invParams.length + 1} OFFSET $${invParams.length + 2}`,
      [...invParams, limit, offset]
    )
  ]);

  const totalItems = Number(cntRes.rows[0]?.c || 0);
  const pg = buildPagination(page, limit, totalItems);
  const salesInvoices = await attachInvoiceItems(invRes.rows);

  return {
    parties: custRes.rows.map(mapPartyRow),
    medicines: medRes.rows.map(mapMedRow),
    batches: batchRes.rows.map(b => sanitizeBatchForUser(b, user)),
    frequentMedIds: freqRes.rows.map(r => r.medicine_id),
    sales_invoices: salesInvoices,
    pagination: { sales: pg }
  };
}

export async function loadPurchaseSlice(user, qParams) {
  const { page, limit, offset, search } = parsePageParams(qParams, 10);
  const isSuper = user.role === 'SUPERADMIN';
  const canSee = isSuper || user.role === 'ADMIN' || hasPerm(user, 'create_purchase') || hasPerm(user, 'view_purchase_cost');
  if (!canSee || (!isSuper && user.panel_scope === 'RETAIL')) {
    return { parties: [], medicines: [], pending_pos: [], purchases: [], pagination: { purchases: buildPagination(1, limit, 0) } };
  }

  const purWhere = ["shop_id = 'SHOP-1'"];
  const purParams = [];
  if (search) {
    purParams.push(`%${search.toLowerCase()}%`);
    const pIdx = purParams.length;
    purWhere.push(
      `(LOWER(id) LIKE $${pIdx} OR LOWER(supplier_inv_no) LIKE $${pIdx} OR LOWER(supplier_name) LIKE $${pIdx} OR EXISTS (SELECT 1 FROM purchase_items pi WHERE pi.purchase_id = purchases.id AND (LOWER(pi.medicine_name) LIKE $${pIdx} OR LOWER(pi.batch_no) LIKE $${pIdx})))`
    );
  }
  const purSqlWhere = purWhere.join(' AND ');

  const [supRes, medRes, poRes, cntRes, purRes] = await Promise.all([
    query("SELECT * FROM parties WHERE shop_id = 'SHOP-1' AND type = 'Supplier' ORDER BY name ASC"),
    query('SELECT * FROM medicines WHERE is_active = TRUE ORDER BY name ASC'),
    query("SELECT * FROM pending_pos WHERE shop_id = 'SHOP-1' AND status = 'PENDING' ORDER BY created_at DESC"),
    query(`SELECT COUNT(*)::int AS c FROM purchases WHERE ${purSqlWhere}`, purParams),
    query(
      `SELECT * FROM purchases WHERE ${purSqlWhere} ORDER BY created_at DESC, id DESC LIMIT $${purParams.length + 1} OFFSET $${purParams.length + 2}`,
      [...purParams, limit, offset]
    )
  ]);

  const totalItems = Number(cntRes.rows[0]?.c || 0);
  const pg = buildPagination(page, limit, totalItems);
  const purchases = await attachPurchaseItems(purRes.rows);

  return {
    parties: supRes.rows.map(mapPartyRow),
    medicines: medRes.rows.map(mapMedRow),
    pending_pos: poRes.rows.map(po => ({ ...po, rate_per_strip: Number(po.rate_per_strip), gst_rate: Number(po.gst_rate) })),
    purchases,
    pagination: { purchases: pg }
  };
}

export async function loadInventorySlice(user, qParams) {
  const { page, limit, offset, search, filter, subTab } = parsePageParams(qParams, 12);
  const viewTab = subTab || 'batches';
  const today = getTodayStr();
  const nearDate = addDays(today, 60);
  const searchLike = `%${search.toLowerCase()}%`;

  const countsRes = await query(
    `SELECT
       (SELECT COUNT(*)::int FROM batches b JOIN medicines m ON m.id = b.medicine_id WHERE b.shop_id = 'SHOP-1' AND m.is_active = TRUE AND (b.sealed_cartons > 0 OR b.open_base_qty > 0)) AS batches_cnt,
       (SELECT COUNT(*)::int FROM medicines WHERE is_active = TRUE) AS master_cnt,
       (SELECT COUNT(*)::int FROM quarantine_items WHERE shop_id = 'SHOP-1') AS quarantine_cnt,
       (SELECT COUNT(*)::int FROM quarantine_items WHERE shop_id = 'SHOP-1' AND status = 'QUARANTINE') AS qrn_pending_cnt,
       (SELECT COUNT(*)::int FROM stock_ledger WHERE shop_id = 'SHOP-1') AS ledger_cnt`
  );
  const invCounts = {
    batches: Number(countsRes.rows[0]?.batches_cnt || 0),
    master: Number(countsRes.rows[0]?.master_cnt || 0),
    quarantine: Number(countsRes.rows[0]?.quarantine_cnt || 0),
    quarantinePending: Number(countsRes.rows[0]?.qrn_pending_cnt || 0),
    ledger: Number(countsRes.rows[0]?.ledger_cnt || 0)
  };

  if (viewTab === 'master') {
    const where = ['is_active = TRUE'];
    const params = [];
    if (search) {
      params.push(searchLike);
      where.push(`(LOWER(name) LIKE $1 OR LOWER(brand) LIKE $1 OR LOWER(rack_id) LIKE $1 OR LOWER(barcode) LIKE $1)`);
    }
    const sqlWhere = where.join(' AND ');
    const [cntRes, medRes] = await Promise.all([
      query(`SELECT COUNT(*)::int AS c FROM medicines WHERE ${sqlWhere}`, params),
      query(`SELECT * FROM medicines WHERE ${sqlWhere} ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset])
    ]);
    const medIds = medRes.rows.map(m => m.id);
    const batchRes = medIds.length
      ? await query("SELECT * FROM batches WHERE shop_id = 'SHOP-1' AND medicine_id = ANY($1::text[]) AND (sealed_cartons > 0 OR open_base_qty > 0) ORDER BY created_at DESC, id DESC", [medIds])
      : { rows: [] };
    return {
      medicines: medRes.rows.map(mapMedRow),
      batches: batchRes.rows.map(b => sanitizeBatchForUser(b, user)),
      invCounts,
      pagination: { inventory_master: buildPagination(page, limit, cntRes.rows[0]?.c || 0) }
    };
  }

  if (viewTab === 'quarantine') {
    const [cntRes, qrnRes] = await Promise.all([
      query("SELECT COUNT(*)::int AS c FROM quarantine_items WHERE shop_id = 'SHOP-1'"),
      query("SELECT * FROM quarantine_items WHERE shop_id = 'SHOP-1' ORDER BY id DESC LIMIT $1 OFFSET $2", [limit, offset])
    ]);
    const medIds = [...new Set(qrnRes.rows.map(q => q.medicine_id))];
    const medRes = medIds.length
      ? await query('SELECT * FROM medicines WHERE id = ANY($1::text[])', [medIds])
      : { rows: [] };
    return {
      quarantine_items: qrnRes.rows.map(q => ({ ...q, credit_amount: Number(q.credit_amount) })),
      medicines: medRes.rows.map(mapMedRow),
      invCounts,
      pagination: { inventory_quarantine: buildPagination(page, limit, cntRes.rows[0]?.c || 0) }
    };
  }

  if (viewTab === 'ledger') {
    const where = ["shop_id = 'SHOP-1'"];
    const params = [];
    if (search) {
      params.push(searchLike);
      where.push(`(LOWER(medicine_name) LIKE $1 OR LOWER(batch_no) LIKE $1 OR LOWER(ref_doc) LIKE $1)`);
    }
    const sqlWhere = where.join(' AND ');
    const [cntRes, slRes] = await Promise.all([
      query(`SELECT COUNT(*)::int AS c FROM stock_ledger WHERE ${sqlWhere}`, params),
      query(`SELECT * FROM stock_ledger WHERE ${sqlWhere} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, offset])
    ]);
    const medNames = [...new Set(slRes.rows.map(s => s.medicine_name))];
    const medRes = medNames.length
      ? await query('SELECT * FROM medicines WHERE name = ANY($1::text[])', [medNames])
      : { rows: [] };
    return {
      stock_ledger: slRes.rows,
      medicines: medRes.rows.map(mapMedRow),
      invCounts,
      pagination: { inventory_ledger: buildPagination(page, limit, cntRes.rows[0]?.c || 0) }
    };
  }

  // Default: batches
  const where = ["b.shop_id = 'SHOP-1'", 'm.is_active = TRUE', '(b.sealed_cartons > 0 OR b.open_base_qty > 0)'];
  const params = [];
  if (search) {
    params.push(searchLike);
    const i = params.length;
    where.push(`(LOWER(m.name) LIKE $${i} OR LOWER(m.rack_id) LIKE $${i} OR LOWER(b.batch_no) LIKE $${i} OR LOWER(m.barcode) LIKE $${i})`);
  }
  if (filter === 'expired') {
    params.push(today);
    where.push(`b.expiry_date < $${params.length}`);
  } else if (filter === 'near') {
    params.push(today, nearDate);
    where.push(`b.expiry_date >= $${params.length - 1} AND b.expiry_date <= $${params.length}`);
  } else if (filter === 'low') {
    params.push(today);
    where.push(
      `(SELECT COALESCE(SUM(CASE WHEN b2.expiry_date >= $${params.length} THEN (b2.sealed_cartons * m.strips_per_box * m.tabs_per_strip + b2.open_base_qty) ELSE 0 END), 0)
        FROM batches b2 WHERE b2.shop_id = 'SHOP-1' AND b2.medicine_id = m.id) < m.min_base_qty`
    );
  }
  const sqlWhere = where.join(' AND ');
  const [cntRes, rowsRes] = await Promise.all([
    query(`SELECT COUNT(*)::int AS c FROM batches b JOIN medicines m ON m.id = b.medicine_id WHERE ${sqlWhere}`, params),
    query(
      `SELECT b.*, row_to_json(m.*) AS med_obj
       FROM batches b
       JOIN medicines m ON m.id = b.medicine_id
       WHERE ${sqlWhere}
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    )
  ]);

  const medsMap = new Map();
  const batches = [];
  for (const r of rowsRes.rows) {
    const { med_obj, ...batchRow } = r;
    if (med_obj && !medsMap.has(med_obj.id)) medsMap.set(med_obj.id, mapMedRow(med_obj));
    batches.push(sanitizeBatchForUser(batchRow, user));
  }

  return {
    medicines: [...medsMap.values()],
    batches,
    invCounts,
    pagination: { inventory_batches: buildPagination(page, limit, cntRes.rows[0]?.c || 0) }
  };
}

export async function lookupReturnableInvoices(user, qParams) {
  const isSuper = user.role === 'SUPERADMIN';
  const channel = user.panel_scope === 'RETAIL' ? 'RETAIL' : 'WHOLESALE';
  const partyId = String(qParams?.partyId || '').trim();
  const search = String(qParams?.search || '').trim();

  const custWhere = ["p.shop_id = 'SHOP-1'", "i.shop_id = 'SHOP-1'", "i.status = 'POSTED'"];
  const custParams = [];
  if (!isSuper) {
    custParams.push(channel);
    custWhere.push(`i.channel = $${custParams.length}`);
  }
  if (search) {
    custParams.push(`%${search.toLowerCase()}%`);
    const sIdx = custParams.length;
    custWhere.push(`(LOWER(p.name) LIKE $${sIdx} OR LOWER(p.mobile) LIKE $${sIdx} OR LOWER(i.id) LIKE $${sIdx} OR i.date::text LIKE $${sIdx})`);
  }

  const invWhere = ["shop_id = 'SHOP-1'", "status = 'POSTED'"];
  const invParams = [];
  if (!isSuper) {
    invParams.push(channel);
    invWhere.push(`channel = $${invParams.length}`);
  }
  if (partyId) {
    invParams.push(partyId);
    invWhere.push(`party_id = $${invParams.length}`);
  }
  if (search) {
    invParams.push(`%${search.toLowerCase()}%`);
    const sIdx = invParams.length;
    invWhere.push(
      `(LOWER(id) LIKE $${sIdx} OR LOWER(party_name) LIKE $${sIdx} OR date::text LIKE $${sIdx} OR EXISTS (SELECT 1 FROM parties px WHERE px.id = sales_invoices.party_id AND LOWER(px.mobile) LIKE $${sIdx}))`
    );
  }

  const [custRes, invRes] = await Promise.all([
    query(
      `SELECT p.id, p.name, p.mobile,
              COUNT(i.id)::int AS bill_count,
              COALESCE(SUM(i.total), 0)::numeric AS total_billed,
              MAX(i.date) AS last_bill_date
       FROM parties p
       JOIN sales_invoices i ON i.party_id = p.id
       WHERE ${custWhere.join(' AND ')}
       GROUP BY p.id, p.name, p.mobile
       ORDER BY p.name ASC
       LIMIT 500`,
      custParams
    ),
    query(
      `SELECT * FROM sales_invoices
       WHERE ${invWhere.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT ${partyId ? 200 : 40}`,
      invParams
    )
  ]);

  return {
    returnCustomers: custRes.rows.map(r => ({
      ...r,
      total_billed: Number(r.total_billed || 0)
    })),
    sales_invoices: await attachInvoiceItems(invRes.rows)
  };
}

export async function loadReturnsSlice(user, qParams) {
  const { page, limit, offset } = parsePageParams(qParams, 10);

  const [lookup, retCntRes, retRes, crCntRes, crRes, qrnRes, medRes] = await Promise.all([
    lookupReturnableInvoices(user, qParams),
    query("SELECT COUNT(*)::int AS c FROM sales_returns WHERE shop_id = 'SHOP-1'"),
    query("SELECT * FROM sales_returns WHERE shop_id = 'SHOP-1' ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2", [limit, offset]),
    query("SELECT COUNT(*)::int AS c FROM cancel_requests WHERE shop_id = 'SHOP-1'"),
    query("SELECT * FROM cancel_requests WHERE shop_id = 'SHOP-1' ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2", [limit, offset]),
    query("SELECT * FROM quarantine_items WHERE shop_id = 'SHOP-1'"),
    query('SELECT * FROM medicines WHERE is_active = TRUE')
  ]);

  return {
    sales_invoices: lookup.sales_invoices,
    returnCustomers: lookup.returnCustomers,
    sales_returns: retRes.rows.map(r => ({ ...r, original_rate_per_base: Number(r.original_rate_per_base), gst_rate: Number(r.gst_rate), credit_amount: Number(r.credit_amount) })),
    cancel_requests: crRes.rows,
    quarantine_items: qrnRes.rows.map(q => ({ ...q, credit_amount: Number(q.credit_amount) })),
    medicines: medRes.rows.map(mapMedRow),
    pagination: {
      returns: buildPagination(page, limit, retCntRes.rows[0]?.c || 0),
      cancels: buildPagination(page, limit, crCntRes.rows[0]?.c || 0)
    }
  };
}

export async function loadPartiesSlice(user, qParams) {
  const { page, limit, offset, search, filter } = parsePageParams(qParams, 12);
  const today = getTodayStr();
  const isSuper = user.role === 'SUPERADMIN';
  const canSeeParties = isSuper || user.role === 'ADMIN' || hasPerm(user, 'manage_parties') || hasPerm(user, 'create_purchase');
  const channel = user.panel_scope === 'RETAIL' ? 'RETAIL' : 'WHOLESALE';

  const baseWhere = ["p.shop_id = 'SHOP-1'"];
  const baseParams = [];
  if (!isSuper) {
    baseParams.push(channel);
    baseWhere.push(`p.panel_scope = $${baseParams.length}`);
  }
  if (!canSeeParties) {
    baseWhere.push("p.type = 'Customer'");
  }

  const baseSql = baseWhere.join(' AND ');
  const countsRes = await query(
    `SELECT
       COUNT(*)::int AS all_cnt,
       COUNT(*) FILTER (WHERE p.type = 'Customer')::int AS cust_cnt,
       COUNT(*) FILTER (WHERE p.type = 'Supplier')::int AS sup_cnt,
       (SELECT COUNT(*)::int FROM sales_invoices i WHERE i.shop_id = 'SHOP-1' AND i.status = 'POSTED' AND (i.total - i.paid) > 0 AND i.due_date < $${baseParams.length + 1} AND (i.reminder_sent_at IS NULL OR i.reminder_sent_at = '')) AS overdue_cnt
     FROM parties p WHERE ${baseSql}`,
    [...baseParams, today]
  );
  const partyCounts = {
    all: Number(countsRes.rows[0]?.all_cnt || 0),
    Customer: Number(countsRes.rows[0]?.cust_cnt || 0),
    Supplier: Number(countsRes.rows[0]?.sup_cnt || 0),
    overduePending: Number(countsRes.rows[0]?.overdue_cnt || 0)
  };

  const where = [...baseWhere];
  const params = [...baseParams];
  if (filter === 'Customer' || filter === 'Supplier') {
    params.push(filter);
    where.push(`p.type = $${params.length}`);
  } else if (filter === 'overdue') {
    params.push(today);
    where.push(
      `p.type = 'Customer' AND EXISTS (
         SELECT 1 FROM sales_invoices i
         WHERE i.party_id = p.id AND i.status = 'POSTED' AND (i.total - i.paid) > 0 AND i.due_date < $${params.length}
       )`
    );
  }
  if (search) {
    params.push(`%${search.toLowerCase()}%`);
    const i = params.length;
    where.push(`(LOWER(p.name) LIKE $${i} OR LOWER(p.mobile) LIKE $${i} OR LOWER(p.gstin) LIKE $${i})`);
  }

  const sqlWhere = where.join(' AND ');
  const [cntRes, rowsRes] = await Promise.all([
    query(`SELECT COUNT(*)::int AS c FROM parties p WHERE ${sqlWhere}`, params),
    query(
      `SELECT p.* FROM parties p WHERE ${sqlWhere} ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    )
  ]);

  const pageParties = rowsRes.rows.map(mapPartyRow);
  const pids = pageParties.map(p => p.id);

  // Fetch compact activity stats + overdue status ONLY for the parties on the current page
  let statsByParty = {};
  let overdueByParty = {};
  if (pids.length > 0) {
    const [custStatRes, supStatRes, ovRes] = await Promise.all([
      query(
        `SELECT i.party_id,
                COUNT(DISTINCT i.id)::int AS doc_count,
                COALESCE(SUM(i.paid), 0)::numeric AS total_paid_rec
         FROM sales_invoices i
         WHERE i.party_id = ANY($1::text[]) AND i.status <> 'REVERSED'
         GROUP BY i.party_id`,
        [pids]
      ),
      canSeeParties
        ? query(
            `SELECT pu.supplier_id AS party_id,
                    COUNT(DISTINCT pu.id)::int AS doc_count,
                    COALESCE(SUM(pu.paid), 0)::numeric AS total_paid_rec
             FROM purchases pu
             WHERE pu.supplier_id = ANY($1::text[])
             GROUP BY pu.supplier_id`,
            [pids]
          )
        : Promise.resolve({ rows: [] }),
      query(
        `SELECT DISTINCT ON (party_id) id, party_id, date, due_date, total, paid, reminder_sent_at
         FROM sales_invoices
         WHERE party_id = ANY($1::text[]) AND status = 'POSTED' AND (total - paid) > 0 AND due_date < $2
         ORDER BY party_id, due_date ASC`,
        [pids, today]
      )
    ]);

    const [stripCustRes, stripSupRes] = await Promise.all([
      query(
        `SELECT i.party_id,
                COALESCE(SUM(si.base_qty::numeric / GREATEST(1, m.tabs_per_strip)), 0)::numeric AS total_strips
         FROM sales_invoices i
         JOIN sales_invoice_items si ON si.invoice_id = i.id
         LEFT JOIN medicines m ON m.id = si.medicine_id
         WHERE i.party_id = ANY($1::text[]) AND i.status <> 'REVERSED'
         GROUP BY i.party_id`,
        [pids]
      ),
      canSeeParties
        ? query(
            `SELECT pu.supplier_id AS party_id,
                    COALESCE(SUM(pi.received_strips), 0)::numeric AS total_strips,
                    COALESCE(SUM(pi.free_strips), 0)::numeric AS free_strips
             FROM purchases pu
             JOIN purchase_items pi ON pi.purchase_id = pu.id
             WHERE pu.supplier_id = ANY($1::text[])
             GROUP BY pu.supplier_id`,
            [pids]
          )
        : Promise.resolve({ rows: [] })
    ]);

    const stripMap = {};
    for (const r of stripCustRes.rows) stripMap[r.party_id] = { totalStrips: round2(Number(r.total_strips)), freeStrips: 0 };
    for (const r of stripSupRes.rows) stripMap[r.party_id] = { totalStrips: round2(Number(r.total_strips)), freeStrips: round2(Number(r.free_strips)) };

    for (const r of [...custStatRes.rows, ...supStatRes.rows]) {
      statsByParty[r.party_id] = {
        docCount: Number(r.doc_count || 0),
        totalPaidOrRec: round2(Number(r.total_paid_rec || 0)),
        totalStrips: stripMap[r.party_id]?.totalStrips || 0,
        totalFreeStrips: stripMap[r.party_id]?.freeStrips || 0
      };
    }
    for (const r of ovRes.rows) {
      overdueByParty[r.party_id] = { ...r, total: Number(r.total), paid: Number(r.paid) };
    }
  }

  return {
    parties: pageParties,
    partyCounts,
    partyStatsById: statsByParty,
    partyOverdueById: overdueByParty,
    pagination: { parties: buildPagination(page, limit, cntRes.rows[0]?.c || 0) }
  };
}

export async function loadClosingsSlice(user, qParams) {
  const { page, limit, offset } = parsePageParams(qParams, 10);
  const today = getTodayStr();
  const tomorrow = addDays(today, 1);
  const canViewCost = user.role === 'SUPERADMIN' || user.role === 'ADMIN' || hasPerm(user, 'view_purchase_cost');

  const [
    priorOrTodayDcRes,
    dcCntRes,
    dcRes,
    crCntRes,
    crRes,
    qrnCntRes,
    qrnRes,
    medRes,
    overallSalesRes,
    overallColRes,
    overallPurRes,
    nextDaySalesRes
  ] = await Promise.all([
    query(
      "SELECT * FROM day_closings WHERE shop_id = 'SHOP-1' AND (business_date = $1 OR status IN ('PENDING', 'MISMATCHED', 'REJECTED')) ORDER BY business_date ASC",
      [today]
    ),
    query("SELECT COUNT(*)::int AS c FROM day_closings WHERE shop_id = 'SHOP-1'"),
    query("SELECT * FROM day_closings WHERE shop_id = 'SHOP-1' ORDER BY business_date DESC LIMIT $1 OFFSET $2", [limit, offset]),
    query("SELECT COUNT(*)::int AS c FROM cancel_requests WHERE shop_id = 'SHOP-1'"),
    query("SELECT * FROM cancel_requests WHERE shop_id = 'SHOP-1' ORDER BY created_at DESC LIMIT $1 OFFSET $2", [limit, offset]),
    query("SELECT COUNT(*)::int AS c FROM quarantine_items WHERE shop_id = 'SHOP-1'"),
    query("SELECT * FROM quarantine_items WHERE shop_id = 'SHOP-1' ORDER BY id DESC LIMIT $1 OFFSET $2", [limit, offset]),
    query('SELECT * FROM medicines WHERE is_active = TRUE'),
    query(
      `SELECT COUNT(*)::int AS total_bills,
              COALESCE(SUM(total), 0)::numeric AS total_revenue,
              COALESCE(SUM(CASE WHEN date = $1 THEN total ELSE 0 END), 0)::numeric AS today_revenue
       FROM sales_invoices WHERE shop_id = 'SHOP-1' AND status = 'POSTED'`,
      [today]
    ),
    query(
      `SELECT COALESCE(SUM(pl.credit), 0)::numeric AS total_collected,
              COALESCE(SUM(CASE WHEN pl.date = $1 THEN pl.credit ELSE 0 END), 0)::numeric AS today_collected
       FROM party_ledger pl
       JOIN parties p ON p.id = pl.party_id
       WHERE pl.shop_id = 'SHOP-1' AND p.type = 'Customer' AND pl.mode IN ('Cash', 'UPI', 'Bank', 'Cheque')`,
      [today]
    ),
    query(
      `SELECT COUNT(*)::int AS pur_bills,
              COALESCE(SUM(total), 0)::numeric AS total_stock_inward,
              COALESCE(SUM(CASE WHEN date = $1 THEN total ELSE 0 END), 0)::numeric AS today_stock_inward,
              COUNT(*) FILTER (WHERE date = $1)::int AS today_pur_bills
       FROM purchases WHERE shop_id = 'SHOP-1'`,
      [today]
    ),
    query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(total), 0)::numeric AS total_val
       FROM sales_invoices WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND date = $1`,
      [tomorrow]
    )
  ]);

  const activeList = priorOrTodayDcRes.rows;
  const todayClosing = activeList.find(c => c.business_date === today) || null;
  const isTodayReconciled = Boolean(todayClosing && todayClosing.status === 'RECONCILED');

  const todaySalesRes = isTodayReconciled
    ? await query(
        `SELECT COUNT(*)::int AS cnt,
                COALESCE(SUM(total), 0)::numeric AS billed_total,
                COALESCE(SUM(paid), 0)::numeric AS paid_at_billing
         FROM sales_invoices WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND date = $1 AND created_at > $2`,
        [today, todayClosing.updated_at]
      )
    : await query(
        `SELECT COUNT(*)::int AS cnt,
                COALESCE(SUM(total), 0)::numeric AS billed_total,
                COALESCE(SUM(paid), 0)::numeric AS paid_at_billing
         FROM sales_invoices WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND date = $1`,
        [today]
      );

  let sysCash = 0;
  let sysUpi = 0;
  const ledgerRes = isTodayReconciled
    ? await query(
        `SELECT mode, COALESCE(SUM(credit - debit), 0)::numeric AS net
         FROM party_ledger WHERE shop_id = 'SHOP-1' AND date = $1 AND mode IN ('Cash', 'UPI') AND created_at > $2 GROUP BY mode`,
        [today, todayClosing.updated_at]
      )
    : await query(
        `SELECT mode, COALESCE(SUM(credit - debit), 0)::numeric AS net
         FROM party_ledger WHERE shop_id = 'SHOP-1' AND date = $1 AND mode IN ('Cash', 'UPI') GROUP BY mode`,
        [today]
      );
  for (const r of ledgerRes.rows) {
    if (r.mode === 'Cash') sysCash = Math.max(0, round2(Number(r.net)));
    if (r.mode === 'UPI') sysUpi = Math.max(0, round2(Number(r.net)));
  }

  const ts = todaySalesRes.rows[0] || {};
  const billed = round2(Number(ts.billed_total || 0));
  const paidAtBill = round2(Number(ts.paid_at_billing || 0));

  const mapDc = dc => ({
    ...dc,
    expected_cash: Number(dc.expected_cash),
    expected_upi: Number(dc.expected_upi),
    actual_cash: dc.actual_cash === null ? null : Number(dc.actual_cash),
    actual_upi: dc.actual_upi === null ? null : Number(dc.actual_upi),
    expense_amount: Number(dc.expense_amount || 0),
    expense_note: dc.expense_note || ''
  });

  const pendingCountsRes = await query(
    `SELECT
       (SELECT COUNT(*)::int FROM cancel_requests WHERE shop_id = 'SHOP-1' AND status = 'PENDING') AS cancel_p,
       (SELECT COUNT(*)::int FROM quarantine_items WHERE shop_id = 'SHOP-1' AND status = 'QUARANTINE') AS qrn_p,
       (SELECT COUNT(*)::int FROM day_closings WHERE shop_id = 'SHOP-1' AND status IN ('PENDING', 'MISMATCHED')) AS dc_p`
  );

  const os = overallSalesRes.rows[0] || {};
  const oc = overallColRes.rows[0] || {};
  const op = overallPurRes.rows[0] || {};
  const nd = nextDaySalesRes.rows[0] || {};

  return {
    closingSummary: {
      todaySalesCount: Number(ts.cnt || 0),
      todayBilledTotal: billed,
      todayPaidAtBilling: paidAtBill,
      todayCreditSales: round2(Math.max(0, billed - paidAtBill)),
      expectedCash: sysCash,
      expectedUpi: sysUpi,
      nextDayDate: tomorrow,
      nextDayBillsCount: Number(nd.cnt || 0),
      nextDayBillsTotal: round2(Number(nd.total_val || 0)),
      overall: {
        totalBills: Number(os.total_bills || 0),
        totalRevenue: round2(Number(os.total_revenue || 0)),
        todayRevenue: round2(Number(os.today_revenue || 0)),
        totalCollected: round2(Number(oc.total_collected || 0)),
        todayCollected: round2(Number(oc.today_collected || 0)),
        purBillsCount: Number(op.pur_bills || 0),
        todayPurBillsCount: Number(op.today_pur_bills || 0),
        totalStockInward: canViewCost ? round2(Number(op.total_stock_inward || 0)) : null,
        todayStockInward: canViewCost ? round2(Number(op.today_stock_inward || 0)) : null
      },
      targetClosing: todayClosing ? mapDc(todayClosing) : null,
      priorActionClosings: activeList.filter(c => c.business_date < today && ['PENDING', 'MISMATCHED', 'REJECTED'].includes(c.status)).map(mapDc),
      reviewClosings: activeList.filter(c => c.status === 'PENDING' || c.status === 'MISMATCHED').map(mapDc),
      pendingApprovalsTotal:
        Number(pendingCountsRes.rows[0]?.cancel_p || 0) +
        Number(pendingCountsRes.rows[0]?.qrn_p || 0) +
        Number(pendingCountsRes.rows[0]?.dc_p || 0),
      pendingCancelsCount: Number(pendingCountsRes.rows[0]?.cancel_p || 0),
      pendingQuarantineCount: Number(pendingCountsRes.rows[0]?.qrn_p || 0)
    },
    day_closings: dcRes.rows.map(mapDc),
    cancel_requests: crRes.rows,
    quarantine_items: qrnRes.rows.map(q => ({ ...q, credit_amount: Number(q.credit_amount) })),
    medicines: medRes.rows.map(mapMedRow),
    pagination: {
      closings: buildPagination(page, limit, dcCntRes.rows[0]?.c || 0),
      cancels: buildPagination(page, limit, crCntRes.rows[0]?.c || 0),
      quarantine: buildPagination(page, limit, qrnCntRes.rows[0]?.c || 0)
    }
  };
}

export async function loadUsersSlice(user, qParams) {
  if (user.role !== 'SUPERADMIN') {
    return { users: [], pagination: { users: buildPagination(1, 25, 0) } };
  }
  const { page, limit, offset } = parsePageParams(qParams, 25);
  const [cntRes, uRes] = await Promise.all([
    query('SELECT COUNT(*)::int AS c FROM users'),
    query('SELECT id, username, role, panel_scope, name, title, is_active, permissions, password_enc, created_at FROM users ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2', [limit, offset])
  ]);
  return {
    users: uRes.rows.map(u => {
      const { password_enc, ...rest } = u;
      return { ...rest, visible_password: decryptPassword(password_enc), permissions: resolvePermissions(u) };
    }),
    pagination: { users: buildPagination(page, limit, cntRes.rows[0]?.c || 0) }
  };
}

export async function loadOverviewCardDetail(user, key) {
  const today = getTodayStr();
  const nearLimitDate = addDays(today, 60);
  const isSuper = user.role === 'SUPERADMIN';
  const canViewCost = isSuper || hasPerm(user, 'view_purchase_cost');
  const canSeePurchases = isSuper || user.role === 'ADMIN' || hasPerm(user, 'create_purchase') || canViewCost;
  const channel = user.panel_scope === 'RETAIL' ? 'RETAIL' : 'WHOLESALE';

  if (key === 'stock') {
    const r = await query(
      `SELECT m.id, m.name, m.brand, m.rack_id, m.ptr_per_strip, m.tabs_per_strip, m.min_base_qty,
              COUNT(b.id) FILTER (WHERE (b.sealed_cartons > 0 OR b.open_base_qty > 0))::int AS batch_count,
              COALESCE(SUM(CASE WHEN b.expiry_date >= $1 THEN ((b.sealed_cartons * m.strips_per_box * m.tabs_per_strip + b.open_base_qty)::numeric / GREATEST(1, m.tabs_per_strip)) ELSE 0 END), 0)::numeric AS valid_strips,
              COALESCE(SUM(CASE WHEN b.expiry_date >= $1 THEN ((b.sealed_cartons * m.strips_per_box * m.tabs_per_strip + b.open_base_qty) * b.cost_per_base) ELSE 0 END), 0)::numeric AS cost_value
       FROM medicines m
       LEFT JOIN batches b ON b.medicine_id = m.id AND b.shop_id = 'SHOP-1'
       WHERE m.is_active = TRUE
       GROUP BY m.id
       ORDER BY valid_strips DESC, m.name ASC
       LIMIT 60`,
      [today]
    );
    return {
      key,
      items: r.rows.map(x => ({
        id: x.id,
        name: x.name,
        brand: x.brand,
        rack_id: x.rack_id,
        batch_count: Number(x.batch_count || 0),
        valid_strips: round2(Number(x.valid_strips || 0)),
        ptr_per_strip: Number(x.ptr_per_strip || 0),
        cost_value: canViewCost ? round2(Number(x.cost_value || 0)) : null
      }))
    };
  }

  if (key === 'today_sales') {
    const r = await query(
      `SELECT * FROM sales_invoices
       WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND date = $1 ${isSuper ? '' : 'AND channel = $2'}
       ORDER BY created_at DESC, id DESC LIMIT 50`,
      isSuper ? [today] : [today, channel]
    );
    return { key, items: await attachInvoiceItems(r.rows) };
  }

  if (key === 'parties_due') {
    const custRes = await query(
      `SELECT id, name, mobile, state, current_balance, dl_no, dl_expiry
       FROM parties
       WHERE shop_id = 'SHOP-1' AND type = 'Customer' ${isSuper ? '' : 'AND panel_scope = $1'} AND current_balance <> 0
       ORDER BY current_balance DESC LIMIT 50`,
      isSuper ? [] : [channel]
    );
    let suppliers = [];
    if (canSeePurchases) {
      const supRes = await query(
        `SELECT id, name, mobile, state, current_balance, dl_no, dl_expiry
         FROM parties
         WHERE shop_id = 'SHOP-1' AND type = 'Supplier' AND current_balance <> 0
         ORDER BY current_balance DESC LIMIT 50`
      );
      suppliers = supRes.rows.map(s => ({ ...s, current_balance: Number(s.current_balance) }));
    }
    return {
      key,
      customers: custRes.rows.map(c => ({ ...c, current_balance: Number(c.current_balance) })),
      suppliers
    };
  }

  if (key === 'alerts') {
    const [expRes, lowRes, dlRes] = await Promise.all([
      query(
        `SELECT b.*, m.name AS medicine_name, m.rack_id, m.tabs_per_strip, m.strips_per_box
         FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.shop_id = 'SHOP-1' AND m.is_active = TRUE AND (b.sealed_cartons > 0 OR b.open_base_qty > 0) AND b.expiry_date <= $1
         ORDER BY b.expiry_date ASC LIMIT 50`,
        [nearLimitDate]
      ),
      query(
        `WITH med_stock AS (
           SELECT m.id, m.name, m.rack_id, m.min_base_qty, m.tabs_per_strip,
                  COALESCE(SUM(CASE WHEN b.expiry_date >= $1 THEN (b.sealed_cartons * m.strips_per_box * m.tabs_per_strip + b.open_base_qty) ELSE 0 END), 0) AS valid_base
           FROM medicines m
           LEFT JOIN batches b ON b.medicine_id = m.id AND b.shop_id = 'SHOP-1'
           WHERE m.is_active = TRUE
           GROUP BY m.id
         )
         SELECT *, ROUND((valid_base::numeric / GREATEST(1, tabs_per_strip)), 2) AS valid_strips,
                ROUND((min_base_qty::numeric / GREATEST(1, tabs_per_strip)), 2) AS min_strips
         FROM med_stock WHERE valid_base < min_base_qty ORDER BY valid_base ASC LIMIT 50`,
        [today]
      ),
      query(
        `SELECT id, name, mobile, dl_no, dl_expiry
         FROM parties
         WHERE shop_id = 'SHOP-1' AND type = 'Customer' AND dl_expiry < $1 ${isSuper ? '' : 'AND panel_scope = $2'}
         ORDER BY dl_expiry ASC LIMIT 30`,
        isSuper ? [today] : [today, channel]
      )
    ]);
    return {
      key,
      expiryBatches: expRes.rows.map(b => ({ ...sanitizeBatchForUser(b, user), medicine_name: b.medicine_name, rack_id: b.rack_id, tabs_per_strip: Number(b.tabs_per_strip), strips_per_box: Number(b.strips_per_box) })),
      lowStockMeds: lowRes.rows.map(m => ({ ...m, valid_strips: Number(m.valid_strips), min_strips: Number(m.min_strips) })),
      expiredDls: dlRes.rows
    };
  }

  return { key, items: [] };
}

export async function loadClosingsCardDetail(user, key) {
  const today = getTodayStr();
  const canViewCost = user.role === 'SUPERADMIN' || user.role === 'ADMIN' || hasPerm(user, 'view_purchase_cost');
  const dcRes = await query("SELECT * FROM day_closings WHERE shop_id = 'SHOP-1' AND business_date = $1 LIMIT 1", [today]);
  const todayDc = dcRes.rows[0] || null;
  const reconciledAt = todayDc && todayDc.status === 'RECONCILED' ? todayDc.updated_at : null;

  if (key === 'cash' || key === 'upi') {
    const mode = key === 'cash' ? 'Cash' : 'UPI';
    const r = reconciledAt
      ? await query(
          `SELECT pl.*, p.name AS party_name, p.type AS party_type
           FROM party_ledger pl JOIN parties p ON p.id = pl.party_id
           WHERE pl.shop_id = 'SHOP-1' AND pl.date = $1 AND pl.mode = $2 AND pl.created_at > $3
           ORDER BY pl.created_at DESC LIMIT 50`,
          [today, mode, reconciledAt]
        )
      : await query(
          `SELECT pl.*, p.name AS party_name, p.type AS party_type
           FROM party_ledger pl JOIN parties p ON p.id = pl.party_id
           WHERE pl.shop_id = 'SHOP-1' AND pl.date = $1 AND pl.mode = $2
           ORDER BY pl.created_at DESC LIMIT 50`,
          [today, mode]
        );
    return {
      key,
      items: r.rows.map(x => ({ ...x, debit: Number(x.debit), credit: Number(x.credit) }))
    };
  }

  if (key === 'credit_sales') {
    const r = reconciledAt
      ? await query(
          `SELECT id, date, due_date, party_name, total, paid, ROUND((total - paid)::numeric, 2) AS credit_due, created_at
           FROM sales_invoices
           WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND date = $1 AND created_at > $2 AND (total - paid) > 0
           ORDER BY created_at DESC LIMIT 50`,
          [today, reconciledAt]
        )
      : await query(
          `SELECT id, date, due_date, party_name, total, paid, ROUND((total - paid)::numeric, 2) AS credit_due, created_at
           FROM sales_invoices
           WHERE shop_id = 'SHOP-1' AND status = 'POSTED' AND date = $1 AND (total - paid) > 0
           ORDER BY created_at DESC LIMIT 50`,
          [today]
        );
    return {
      key,
      items: r.rows.map(x => ({ ...x, total: Number(x.total), paid: Number(x.paid), credit_due: Number(x.credit_due) }))
    };
  }

  if (key === 'overall_revenue') {
    const r = await query(
      `SELECT id, date, party_name, gst_type, total, paid, status
       FROM sales_invoices
       WHERE shop_id = 'SHOP-1' AND status = 'POSTED'
       ORDER BY created_at DESC, id DESC LIMIT 40`
    );
    return {
      key,
      items: r.rows.map(x => ({ ...x, total: Number(x.total), paid: Number(x.paid) }))
    };
  }

  if (key === 'overall_collection') {
    const r = await query(
      `SELECT pl.id, pl.date, pl.ref_doc, pl.type, pl.credit AS amount, pl.mode, pl.note, p.name AS party_name
       FROM party_ledger pl JOIN parties p ON p.id = pl.party_id
       WHERE pl.shop_id = 'SHOP-1' AND p.type = 'Customer' AND pl.mode IN ('Cash', 'UPI', 'Bank', 'Cheque')
       ORDER BY pl.created_at DESC LIMIT 50`
    );
    return {
      key,
      items: r.rows.map(x => ({ ...x, amount: Number(x.amount) }))
    };
  }

  if (key === 'stock_inward') {
    const r = await query(
      `SELECT id, date, supplier_name, supplier_inv_no, gst_type, total, paid
       FROM purchases
       WHERE shop_id = 'SHOP-1'
       ORDER BY created_at DESC, id DESC LIMIT 40`
    );
    return {
      key,
      items: r.rows.map(x => ({
        id: x.id,
        date: x.date,
        supplier_name: x.supplier_name,
        supplier_inv_no: x.supplier_inv_no,
        gst_type: x.gst_type,
        total: canViewCost ? Number(x.total) : null,
        paid: canViewCost ? Number(x.paid) : null
      }))
    };
  }

  return { key, items: [] };
}
