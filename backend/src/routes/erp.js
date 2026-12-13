import crypto from 'node:crypto';
import express from 'express';
import { nextCounter, query, withTx } from '../db.js';
import {
  decryptPassword,
  encryptPassword,
  hashPassword,
  nowStamp,
  requireAuth,
  requirePanel,
  requirePermission,
  requireRole,
  sanitizeBatchForUser,
  signToken,
  verifyPassword,
  writeAuditAndNotify
} from '../security.js';
import { hasPerm, resolvePermissions } from '../permissions.js';
import { deductStockTx } from './inventory.js';
import {
  buildPagination,
  loadClosingsCardDetail,
  loadClosingsSlice,
  loadCoreContext,
  loadInventorySlice,
  loadOverviewCardDetail,
  loadOverviewSlice,
  loadPartiesSlice,
  loadPurchaseSlice,
  loadReturnsSlice,
  loadSalesSlice,
  loadSessionMeta,
  loadUsersSlice,
  lookupReturnableInvoices,
  parsePageParams
} from './stateViews.js';
import { getTodayStr, addDays, getBatchTotalBase, isDLExpired, round2, tabsPerCarton } from '../utils/pharmaMath.js';
import {
  cleanText,
  validateBusinessName,
  validateDlNo,
  validateGstin,
  validateMobile,
  validatePersonName,
  validateUsername
} from '../utils/validation.js';

export const erpRouter = express.Router();

async function recalcPartySql(client, partyId) {
  const pRes = await client.query('SELECT id, type, opening_balance FROM parties WHERE id = $1 FOR UPDATE', [partyId]);
  const party = pRes.rows[0];
  if (!party) return 0;

  const sumRes = await client.query(
    `SELECT COALESCE(SUM(debit), 0)::numeric AS deb, COALESCE(SUM(credit), 0)::numeric AS cred
     FROM party_ledger WHERE party_id = $1`,
    [partyId]
  );
  const deb = Number(sumRes.rows[0].deb || 0);
  const cred = Number(sumRes.rows[0].cred || 0);
  const bal = party.type === 'Customer'
    ? round2(Number(party.opening_balance) + deb - cred)
    : round2(Number(party.opening_balance) + cred - deb);

  await client.query('UPDATE parties SET current_balance = $1 WHERE id = $2', [bal, partyId]);
  return bal;
}

function formatPayDetailsNote(mode, details = {}, fallbackNote = '') {
  const cleanExtra = String(fallbackNote || '').trim();
  if (!mode || mode === 'Cash') return cleanExtra;
  const d = details && typeof details === 'object' ? details : {};
  const parts = [];
  if (mode === 'UPI') {
    const utr = String(d.utr || d.ref || '').trim();
    if (utr) parts.push(`UTR: ${utr}`);
  } else if (mode === 'Bank') {
    const bank = String(d.bankName || d.bank_name || '').trim();
    const utr = String(d.utr || d.ref || '').trim();
    if (bank) parts.push(`Bank: ${bank}`);
    if (utr) parts.push(`Ref: ${utr}`);
  } else if (mode === 'Cheque') {
    const chq = String(d.chequeNo || d.cheque_no || '').trim();
    const bank = String(d.bankName || d.bank_name || '').trim();
    const chqDate = String(d.chequeDate || d.cheque_date || '').trim();
    if (chq) parts.push(`Cheque #${chq}`);
    if (bank) parts.push(bank);
    if (chqDate) parts.push(`Dt: ${chqDate}`);
  }
  if (cleanExtra) parts.push(cleanExtra);
  return parts.join(' · ');
}

async function resolveBusinessDateForTx(client, shopId, today, userRole) {
  if (userRole !== 'ADMIN') {
    const priorLockRes = await client.query(
      `SELECT business_date, status FROM day_closings
       WHERE shop_id = $1 AND business_date <= $2 AND status = 'MISMATCHED'
       LIMIT 1`,
      [shopId, today]
    );
    if (priorLockRes.rows[0]) {
      throw Object.assign(
        new Error(`Day-End Cash/UPI lock active (${priorLockRes.rows[0].business_date}: ${priorLockRes.rows[0].status}). Billing blocked until Admin reconciles.`),
        { status: 423 }
      );
    }
  }

  const todayDcRes = await client.query(
    `SELECT status FROM day_closings WHERE shop_id = $1 AND business_date = $2 LIMIT 1`,
    [shopId, today]
  );
  const st = todayDcRes.rows[0]?.status;
  if (st && ['PENDING', 'RECONCILED', 'MISMATCHED'].includes(st)) {
    return { activeDate: addDays(today, 1), isPostEodNextDay: true };
  }
  return { activeDate: today, isPostEodNextDay: false };
}

// POST /api/v1/auth/login
erpRouter.post('/auth/login', async (req, res, next) => {
  try {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const r = await query('SELECT * FROM users WHERE username = $1', [username]);
    const u = r.rows[0];
    if (!u || !verifyPassword(password, u.password_hash)) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    if (!u.is_active) {
      return res.status(403).json({ error: 'Account has been disabled by Admin / Super Admin.' });
    }

    const userObj = {
      id: u.id,
      username: u.username,
      role: u.role,
      panel_scope: u.panel_scope,
      name: u.name,
      title: u.title,
      permissions: resolvePermissions(u)
    };
    const token = signToken(userObj);
    const meta = await loadSessionMeta(userObj);

    // Deliberately do NOT log USER_LOGIN/USER_LOGOUT into audit_logs
    res.json({ token, user: userObj, ...meta });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/me
erpRouter.get('/auth/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

// GET /api/v1/states — Indian States & GST State Codes Master Table
erpRouter.get('/states', requireAuth, async (req, res, next) => {
  try {
    const r = await query('SELECT code, name, state_type FROM states WHERE is_active = TRUE ORDER BY name ASC');
    res.json({ states: r.rows });
  } catch (err) {
    next(err);
  }
});

// Dedicated per-page endpoints (clean REST + query params, zero extra user/states clutter)
erpRouter.get('/overview', requireAuth, async (req, res, next) => {
  try {
    res.json(await loadOverviewSlice(req.user));
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/sales', requireAuth, async (req, res, next) => {
  try {
    const [slice, meta] = await Promise.all([loadSalesSlice(req.user, req.query), loadSessionMeta(req.user)]);
    res.json({ ...meta, ...slice });
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/purchase', requireAuth, async (req, res, next) => {
  try {
    res.json(await loadPurchaseSlice(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/returns', requireAuth, async (req, res, next) => {
  try {
    res.json(await loadReturnsSlice(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/returns/lookup', requireAuth, async (req, res, next) => {
  try {
    res.json(await lookupReturnableInvoices(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/parties', requireAuth, async (req, res, next) => {
  try {
    res.json(await loadPartiesSlice(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/closings', requireAuth, async (req, res, next) => {
  try {
    const [slice, meta] = await Promise.all([loadClosingsSlice(req.user, req.query), loadSessionMeta(req.user)]);
    res.json({ ...meta, ...slice });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/state — Strictly user/session context (or optional ?view= compatibility)
erpRouter.get('/state', requireAuth, async (req, res, next) => {
  try {
    const user = req.user;
    const view = String(req.query.view || 'user').trim().toLowerCase();
    const includeMasters = req.query.masters === '1' || req.query.includeMasters === 'true';
    const core = await loadCoreContext(user, includeMasters);

    if (view === 'user' || view === 'pulse') {
      return res.json({ view, ...core, audit_logs: [] });
    }

    let slice = {};
    if (view === 'overview') slice = await loadOverviewSlice(user);
    else if (view === 'sales') slice = await loadSalesSlice(user, req.query);
    else if (view === 'purchase') slice = await loadPurchaseSlice(user, req.query);
    else if (view === 'inventory') slice = await loadInventorySlice(user, req.query);
    else if (view === 'returns') slice = await loadReturnsSlice(user, req.query);
    else if (view === 'parties') slice = await loadPartiesSlice(user, req.query);
    else if (view === 'closings') slice = await loadClosingsSlice(user, req.query);
    else if (view === 'users') slice = await loadUsersSlice(user, req.query);

    return res.json({ view, ...core, ...slice, audit_logs: [] });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/documents/:docType/:docId — On-demand single Invoice or Purchase Voucher lookup for Print/View
erpRouter.get('/documents/:docType/:docId', requireAuth, async (req, res, next) => {
  try {
    const kind = String(req.params.docType || '').toUpperCase();
    const docId = String(req.params.docId || '').trim();
    const isSuper = req.user.role === 'SUPERADMIN';

    if (kind === 'PURCHASE') {
      const canSeePurchases = isSuper || req.user.role === 'ADMIN' || hasPerm(req.user, 'create_purchase') || hasPerm(req.user, 'view_purchase_cost');
      if (!canSeePurchases) return res.status(403).json({ error: 'Access denied to purchase vouchers.' });
      const purRes = await query('SELECT * FROM purchases WHERE id = $1', [docId]);
      const p = purRes.rows[0];
      if (!p) return res.status(404).json({ error: 'Purchase voucher not found.' });
      const itemsRes = await query('SELECT * FROM purchase_items WHERE purchase_id = $1 ORDER BY id ASC', [docId]);
      return res.json({
        doc: {
          ...p,
          docType: 'PURCHASE',
          subtotal: Number(p.subtotal),
          total_gst: Number(p.total_gst),
          total: Number(p.total),
          paid: Number(p.paid),
          items: itemsRes.rows.map(it => ({
            ...it,
            rate_per_strip: Number(it.rate_per_strip),
            gst_rate: Number(it.gst_rate),
            taxable: Number(it.taxable),
            gst_amt: Number(it.gst_amt),
            amount: Number(it.amount)
          }))
        }
      });
    }

    const invRes = await query('SELECT * FROM sales_invoices WHERE id = $1', [docId]);
    const inv = invRes.rows[0];
    if (!inv) return res.status(404).json({ error: 'Sales invoice not found.' });
    const itemsRes = await query('SELECT * FROM sales_invoice_items WHERE invoice_id = $1 ORDER BY id ASC', [docId]);
    return res.json({
      doc: {
        ...inv,
        docType: 'SALE',
        subtotal: Number(inv.subtotal),
        total_gst: Number(inv.total_gst),
        total: Number(inv.total),
        paid: Number(inv.paid),
        items: itemsRes.rows.map(it => ({
          ...it,
          rate_per_base: Number(it.rate_per_base),
          gst_rate: Number(it.gst_rate),
          taxable: Number(it.taxable),
          gst_amt: Number(it.gst_amt),
          amount: Number(it.amount)
        }))
      }
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/sales — Create Wholesale (or Retail) Sales Bill with ACID Inventory Deduction
erpRouter.post('/sales', requireAuth, requirePermission('create_sales'), async (req, res, next) => {
  try {
    const p = req.body || {};
    const shopId = p.shop_id || 'SHOP-1';
    const channel = req.user.panel_scope === 'RETAIL' ? 'RETAIL' : 'WHOLESALE';
    if (!p.party_id || !Array.isArray(p.items) || p.items.length === 0) {
      return res.status(400).json({ error: 'Customer and at least one medicine line are required.' });
    }

    const invoice = await withTx(async client => {
      const today = getTodayStr();
      const { activeDate, isPostEodNextDay } = await resolveBusinessDateForTx(client, shopId, today, req.user.role);

      const shopRes = await client.query('SELECT * FROM shops WHERE shop_id = $1', [shopId]);
      const shop = shopRes.rows[0];
      if (!shop) throw Object.assign(new Error('Shop not found.'), { status: 404 });

      const custRes = await client.query('SELECT * FROM parties WHERE id = $1 AND type = $2 FOR UPDATE', [p.party_id, 'Customer']);
      const cust = custRes.rows[0];
      if (!cust) throw Object.assign(new Error('Customer not found.'), { status: 404 });
      if (req.user.role !== 'SUPERADMIN' && cust.panel_scope !== channel) {
        throw Object.assign(new Error('Customer belongs to another isolated panel.'), { status: 403 });
      }
      if (isDLExpired(cust.dl_expiry)) {
        throw Object.assign(new Error(`Customer Drug Licence expired on ${cust.dl_expiry}. Renew DL before billing.`), { status: 400 });
      }

      const invNum = await nextCounter(client, shopId, 'inv', 102);
      const invId = `INV-${invNum}`;
      const isIGST = cust.state_code !== shop.state_code;
      const gstType = isIGST ? 'IGST' : 'CGST+SGST';

      // Recompute items server-side and deduct via shared centralized stock service
      const deductPayload = [];
      const computedLines = [];
      let subtotal = 0;
      let totalGst = 0;

      for (const it of p.items) {
        const bRes = await client.query(
          `SELECT b.*, m.name AS med_name, m.hsn, m.gst_rate, m.tabs_per_strip, m.strips_per_box
           FROM batches b JOIN medicines m ON m.id = b.medicine_id
           WHERE b.id = $1 AND b.medicine_id = $2`,
          [it.batch_id, it.medicine_id]
        );
        const row = bRes.rows[0];
        if (!row) throw Object.assign(new Error('Invalid medicine/batch selection.'), { status: 400 });

        const c = Math.max(0, Math.floor(Number(it.cartons) || 0));
        const s = Math.max(0, Math.floor(Number(it.strips) || 0));
        const t = Math.max(0, Math.floor(Number(it.tabs) || 0));
        const baseQty = (c * Number(row.strips_per_box) * Number(row.tabs_per_strip)) + (s * Number(row.tabs_per_strip)) + t;
        if (baseQty <= 0) throw Object.assign(new Error(`Invalid quantity for ${row.med_name}.`), { status: 400 });

        const ratePerBase = Math.max(0, Number(it.rate_per_base ?? row.pts_per_base));
        const gstRate = Number(row.gst_rate || 0);
        const taxable = round2(baseQty * ratePerBase);
        const gstAmt = round2(taxable * (gstRate / 100));
        const amount = round2(taxable + gstAmt);

        subtotal = round2(subtotal + taxable);
        totalGst = round2(totalGst + gstAmt);

        deductPayload.push({ batch_id: row.id, qty_base: baseQty });
        computedLines.push({
          medicine_id: row.medicine_id,
          medicine_name: row.med_name,
          hsn: row.hsn || '30049099',
          batch_id: row.id,
          batch_no: row.batch_no,
          expiry_date: row.expiry_date,
          cartons: c,
          strips: s,
          tabs: t,
          base_qty: baseQty,
          rate_per_base: ratePerBase,
          gst_rate: gstRate,
          taxable,
          gst_amt: gstAmt,
          amount
        });
      }

      const grandTotal = round2(subtotal + totalGst);
      const paidAmt = round2(Math.min(grandTotal, Math.max(0, Number(p.paid) || 0)));
      const payMode = p.payMode || 'UPI';
      const payNote = formatPayDetailsNote(payMode, p.payDetails, p.note || 'Paid at billing');
      const dueDate = addDays(activeDate, 15);

      await deductStockTx(client, { shopId, channel, refDoc: invId, user: req.user, items: deductPayload });

      await client.query(
        `INSERT INTO sales_invoices (id, shop_id, channel, date, due_date, party_id, party_name, gst_type, subtotal, total_gst, total, paid, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'POSTED',$13)`,
        [invId, shopId, channel, activeDate, dueDate, cust.id, cust.name, gstType, subtotal, totalGst, grandTotal, paidAmt, req.user.id]
      );

      for (const l of computedLines) {
        await client.query(
          `INSERT INTO sales_invoice_items (invoice_id, medicine_id, medicine_name, hsn, batch_id, batch_no, expiry_date, cartons, strips, tabs, base_qty, rate_per_base, gst_rate, taxable, gst_amt, amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [invId, l.medicine_id, l.medicine_name, l.hsn, l.batch_id, l.batch_no, l.expiry_date, l.cartons, l.strips, l.tabs, l.base_qty, l.rate_per_base, l.gst_rate, l.taxable, l.gst_amt, l.amount]
        );
      }

      await client.query(
        `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,'','',$9)`,
        [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}-D`, shopId, channel, cust.id, activeDate, invId, `Wholesale Bill (${gstType})`, grandTotal, req.user.id]
      );

      if (paidAmt > 0) {
        await client.query(
          `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,$11)`,
          [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}-C`, shopId, channel, cust.id, activeDate, `${invId}/RCPT`, `Received on Bill (${payMode})`, paidAmt, payMode, payNote, req.user.id]
        );
      }

      await recalcPartySql(client, cust.id);

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: shopId,
        channel,
        action_type: 'SALE_INVOICE_POSTED',
        entity_type: 'SalesInvoice',
        entity_id: invId,
        severity: 'INFO',
        before_state: 'New Sale Bill',
        after_state: `Billed ${cust.name} for ₹${grandTotal.toFixed(2)} (${paidAmt > 0 ? `Paid ₹${paidAmt.toFixed(2)} via ${payMode}` : 'Credit'})${isPostEodNextDay ? ` · Next Business Day ${activeDate}` : ''}`,
        after_json: { id: invId, party: cust.name, total: grandTotal, paid: paidAmt, lines: computedLines.length, business_date: activeDate, postEodNextDay: isPostEodNextDay }
      });

      return {
        id: invId,
        shop_id: shopId,
        channel,
        date: activeDate,
        due_date: dueDate,
        party_id: cust.id,
        party_name: cust.name,
        gst_type: gstType,
        subtotal,
        total_gst: totalGst,
        total: grandTotal,
        paid: paidAmt,
        status: 'POSTED',
        postEodNextDay: isPostEodNextDay,
        items: computedLines
      };
    });

    res.status(201).json({ invoice });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/sales/:id/reminder — Operator / Authorized Staff sends overdue reminder; Admin & SuperAdmin see it
erpRouter.post('/sales/:id/reminder', requireAuth, async (req, res, next) => {
  try {
    if (req.user.role === 'SUPERADMIN' || (!hasPerm(req.user, 'create_sales') && !hasPerm(req.user, 'manage_parties'))) {
      return res.status(403).json({ error: 'Access denied: reminder permission required.' });
    }
    await withTx(async client => {
      const invRes = await client.query('SELECT * FROM sales_invoices WHERE id = $1 FOR UPDATE', [req.params.id]);
      const inv = invRes.rows[0];
      if (!inv) throw Object.assign(new Error('Invoice not found.'), { status: 404 });
      if (inv.status !== 'POSTED') throw Object.assign(new Error('Cannot send reminder for a reversed invoice.'), { status: 400 });
      if (inv.reminder_sent_at) {
        throw Object.assign(
          new Error(`Payment reminder for ${inv.id} was already sent on ${inv.reminder_sent_at}. Duplicate blocked.`),
          { status: 409 }
        );
      }

      const dueAmt = round2(Number(inv.total) - Number(inv.paid || 0));
      if (dueAmt <= 0) {
        throw Object.assign(new Error(`Invoice ${inv.id} has already been paid in full.`), { status: 409 });
      }

      const today = getTodayStr();
      await client.query('UPDATE sales_invoices SET reminder_sent_at = $1 WHERE id = $2', [today, inv.id]);

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: inv.shop_id,
        channel: inv.channel,
        action_type: 'OVERDUE_REMINDER_SENT',
        entity_type: 'SalesInvoice',
        entity_id: inv.id,
        severity: 'INFO',
        before_state: `${inv.party_name} (${inv.id})`,
        after_state: `Sent overdue payment reminder for ₹${dueAmt.toFixed(2)}`,
        after_json: { invoice_id: inv.id, party_name: inv.party_name, due_amount: dueAmt, sent_date: today },
        notify: {
          target_roles: ['ADMIN', 'SUPERADMIN'],
          title: `15-Day Payment Reminder (${inv.id})`,
          message: `${req.user.name} (${req.user.title}) sent overdue payment reminder to ${inv.party_name} for ${inv.id} — Due ₹${dueAmt.toFixed(2)}.`,
          type: 'REMINDER',
          ref_doc: inv.id
        }
      });
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/purchases — Supplier Purchase Inward
erpRouter.post(
  '/purchases',
  requireAuth,
  requirePermission('create_purchase'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const p = req.body || {};
      const shopId = p.shop_id || 'SHOP-1';
      if (!p.supplier_id || !p.supplier_inv_no || !Array.isArray(p.items) || p.items.length === 0) {
        return res.status(400).json({ error: 'Supplier, invoice number, and items are required.' });
      }

      const purDoc = await withTx(async client => {
        const shopRes = await client.query('SELECT * FROM shops WHERE shop_id = $1', [shopId]);
        const shop = shopRes.rows[0];
        const supRes = await client.query('SELECT * FROM parties WHERE id = $1 AND type = $2 FOR UPDATE', [p.supplier_id, 'Supplier']);
        const sup = supRes.rows[0];
        if (!sup) throw Object.assign(new Error('Supplier not found.'), { status: 404 });

        const purNum = await nextCounter(client, shopId, 'pur', 52);
        const purId = `PUR-0${purNum}`;
        const isIGST = sup.state_code !== shop.state_code;
        const gstType = isIGST ? 'IGST' : 'CGST+SGST';
        const invDate = p.date || getTodayStr();

        let subtotal = 0;
        let totalGst = 0;
        const computedItems = [];
        let pendingCount = 0;

        for (let i = 0; i < p.items.length; i++) {
          const it = p.items[i];
          const mRes = await client.query('SELECT * FROM medicines WHERE id = $1', [it.medicine_id]);
          const med = mRes.rows[0];
          if (!med) throw Object.assign(new Error(`Medicine ${it.medicine_id} not found.`), { status: 404 });

          const batchNo = String(it.batch_no || '').trim().toUpperCase();
          if (!batchNo) throw Object.assign(new Error(`Batch number required for ${med.name}.`), { status: 400 });

          const rec = Math.max(0, Math.floor(Number(it.received_strips) || 0));
          const ord = Math.max(rec, Math.floor(Number(it.ordered_strips) || rec));
          const free = Math.max(0, Math.floor(Number(it.free_strips) || 0));
          const rate = Math.max(0, Number(it.rate_per_strip) || 0);
          const gst = Number(it.gst_rate ?? med.gst_rate);
          const taxable = round2(rec * rate);
          const gstAmt = round2(taxable * (gst / 100));
          const amount = round2(taxable + gstAmt);
          subtotal = round2(subtotal + taxable);
          totalGst = round2(totalGst + gstAmt);

          const totalStripsIn = rec + free;
          const addCartons = Math.floor(totalStripsIn / Number(med.strips_per_box));
          const addOpenBase = (totalStripsIn % Number(med.strips_per_box)) * Number(med.tabs_per_strip);
          const costPerBase = round2(rate / Number(med.tabs_per_strip));
          const ptsPerBase = round2(Number(med.ptr_per_strip) / Number(med.tabs_per_strip));

          const existingBatch = await client.query(
            'SELECT * FROM batches WHERE shop_id = $1 AND medicine_id = $2 AND batch_no = $3 FOR UPDATE',
            [shopId, med.id, batchNo]
          );
          let batchId;
          let balanceAfter;
          if (existingBatch.rows[0]) {
            const eb = existingBatch.rows[0];
            const newSealed = Number(eb.sealed_cartons) + addCartons;
            const newOpen = Number(eb.open_base_qty) + addOpenBase;
            await client.query(
              `UPDATE batches
               SET sealed_cartons = $1, open_base_qty = $2, purchase_rate_per_strip = $3, cost_per_base = $4, expiry_date = $5, updated_at = NOW()
               WHERE id = $6`,
              [newSealed, newOpen, rate, costPerBase, it.expiry_date, eb.id]
            );
            batchId = eb.id;
            balanceAfter = getBatchTotalBase({ sealed_cartons: newSealed, open_base_qty: newOpen }, med);
          } else {
            const batNum = await nextCounter(client, shopId, 'bat', 9);
            batchId = `BAT-${batNum}`;
            await client.query(
              `INSERT INTO batches (id, shop_id, medicine_id, batch_no, expiry_date, purchase_rate_per_strip, cost_per_base, pts_per_base, sealed_cartons, open_base_qty, carton_barcode)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [batchId, shopId, med.id, batchNo, it.expiry_date, rate, costPerBase, ptsPerBase, addCartons, addOpenBase, `CTN-${batchNo}`]
            );
            balanceAfter = getBatchTotalBase({ sealed_cartons: addCartons, open_base_qty: addOpenBase }, med);
          }

          const totalInBase = totalStripsIn * Number(med.tabs_per_strip);
          if (totalInBase > 0) {
            await client.query(
              `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
               VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,0,$7,$8,$9,$10)`,
              [`SL-${Date.now()}-${i}-${crypto.randomBytes(2).toString('hex')}`, shopId, batchId, med.name, batchNo, totalInBase, balanceAfter, purId, req.user.id, invDate]
            );
          }

          const shortQty = Math.max(0, ord - rec);
          if (shortQty > 0) {
            const poNum = await nextCounter(client, shopId, 'po', 12);
            await client.query(
              `INSERT INTO pending_pos (id, shop_id, purchase_id, supplier_id, supplier_name, medicine_id, medicine_name, batch_no, expiry_date, ordered_strips, received_strips, pending_strips, rate_per_strip, gst_rate, status)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'PENDING')`,
              [`PO-0${poNum}`, shopId, purId, sup.id, sup.name, med.id, med.name, batchNo, it.expiry_date, ord, rec, shortQty, rate, gst]
            );
            pendingCount++;
          }

          computedItems.push({
            medicine_id: med.id,
            medicine_name: med.name,
            batch_no: batchNo,
            expiry_date: it.expiry_date,
            ordered_strips: ord,
            received_strips: rec,
            free_strips: free,
            rate_per_strip: rate,
            gst_rate: gst,
            taxable,
            gst_amt: gstAmt,
            amount
          });
        }

        const total = round2(subtotal + totalGst);
        const paid = round2(Math.min(total, Math.max(0, Number(p.paid) || 0)));
        const payMode = p.payMode || 'Bank';
        const purPayNote = formatPayDetailsNote(payMode, p.payDetails, p.note || '');

        await client.query(
          `INSERT INTO purchases (id, shop_id, date, supplier_id, supplier_name, supplier_inv_no, gst_type, subtotal, total_gst, total, paid, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [purId, shopId, invDate, sup.id, sup.name, String(p.supplier_inv_no).trim(), gstType, subtotal, totalGst, total, paid, req.user.id]
        );

        for (const it of computedItems) {
          await client.query(
            `INSERT INTO purchase_items (purchase_id, medicine_id, medicine_name, batch_no, expiry_date, ordered_strips, received_strips, free_strips, rate_per_strip, gst_rate, taxable, gst_amt, amount)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [purId, it.medicine_id, it.medicine_name, it.batch_no, it.expiry_date, it.ordered_strips, it.received_strips, it.free_strips, it.rate_per_strip, it.gst_rate, it.taxable, it.gst_amt, it.amount]
          );
        }

        await client.query(
          `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
           VALUES ($1,$2,'WHOLESALE',$3,$4,$5,'Purchase Inward',0,$6,'','',$7)`,
          [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}-P`, shopId, sup.id, invDate, `${purId} (${p.supplier_inv_no})`, total, req.user.id]
        );

        if (paid > 0) {
          await client.query(
            `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
             VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,$7,0,$8,$9,$10)`,
            [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}-PP`, shopId, sup.id, invDate, `${purId}/PAY`, `Paid on Purchase (${payMode})`, paid, payMode, purPayNote, req.user.id]
          );
        }

        await recalcPartySql(client, sup.id);

        await writeAuditAndNotify(client, {
          user: req.user,
          shop_id: shopId,
          action_type: 'PURCHASE_INWARD',
          entity_type: 'Purchase',
          entity_id: purId,
          severity: 'INFO',
          before_state: `Supplier Bill ${p.supplier_inv_no}`,
          after_state: `Recorded purchase from ${sup.name} for ₹${total.toFixed(2)}`,
          after_json: { id: purId, supplier: sup.name, total, paid, pendingCount }
        });

        return { id: purId, total };
      });

      res.status(201).json({ purchase: purDoc });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/pending-pos/:id/receive
erpRouter.post(
  '/pending-pos/:id/receive',
  requireAuth,
  requirePermission('create_purchase'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const result = await withTx(async client => {
        const poRes = await client.query('SELECT * FROM pending_pos WHERE id = $1 FOR UPDATE', [req.params.id]);
        const po = poRes.rows[0];
        if (!po) throw Object.assign(new Error('Pending PO not found.'), { status: 404 });
        if (po.status !== 'PENDING') throw Object.assign(new Error('Pending PO already completed.'), { status: 409 });

        const medRes = await client.query('SELECT * FROM medicines WHERE id = $1', [po.medicine_id]);
        const med = medRes.rows[0];
        const supRes = await client.query('SELECT * FROM parties WHERE id = $1', [po.supplier_id]);
        const sup = supRes.rows[0];
        const shopRes = await client.query('SELECT * FROM shops WHERE shop_id = $1', [po.shop_id]);
        const shop = shopRes.rows[0];

        const purNum = await nextCounter(client, po.shop_id, 'pur', 52);
        const purId = `PUR-0${purNum}`;
        const addCartons = Math.floor(Number(po.pending_strips) / Number(med.strips_per_box));
        const addOpenBase = (Number(po.pending_strips) % Number(med.strips_per_box)) * Number(med.tabs_per_strip);
        const totalBase = Number(po.pending_strips) * Number(med.tabs_per_strip);
        const taxable = round2(Number(po.pending_strips) * Number(po.rate_per_strip));
        const gstAmt = round2(taxable * (Number(po.gst_rate) / 100));
        const amount = round2(taxable + gstAmt);
        const isIGST = sup && shop && sup.state_code !== shop.state_code;

        const bRes = await client.query(
          'SELECT * FROM batches WHERE shop_id = $1 AND medicine_id = $2 AND batch_no = $3 FOR UPDATE',
          [po.shop_id, po.medicine_id, po.batch_no]
        );
        let batchId;
        let bal;
        if (bRes.rows[0]) {
          const eb = bRes.rows[0];
          const ns = Number(eb.sealed_cartons) + addCartons;
          const no = Number(eb.open_base_qty) + addOpenBase;
          await client.query('UPDATE batches SET sealed_cartons=$1, open_base_qty=$2, updated_at=NOW() WHERE id=$3', [ns, no, eb.id]);
          batchId = eb.id;
          bal = getBatchTotalBase({ sealed_cartons: ns, open_base_qty: no }, med);
        } else {
          const batNum = await nextCounter(client, po.shop_id, 'bat', 9);
          batchId = `BAT-${batNum}`;
          await client.query(
            `INSERT INTO batches (id, shop_id, medicine_id, batch_no, expiry_date, purchase_rate_per_strip, cost_per_base, pts_per_base, sealed_cartons, open_base_qty, carton_barcode)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [batchId, po.shop_id, po.medicine_id, po.batch_no, po.expiry_date, po.rate_per_strip, round2(Number(po.rate_per_strip) / Number(med.tabs_per_strip)), round2(Number(med.ptr_per_strip) / Number(med.tabs_per_strip)), addCartons, addOpenBase, `CTN-${po.batch_no}`]
          );
          bal = totalBase;
        }

        const today = getTodayStr();
        await client.query("UPDATE pending_pos SET pending_strips = 0, status = 'COMPLETED' WHERE id = $1", [po.id]);
        await client.query(
          `INSERT INTO purchases (id, shop_id, date, supplier_id, supplier_name, supplier_inv_no, gst_type, subtotal, total_gst, total, paid, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$11)`,
          [purId, po.shop_id, today, po.supplier_id, sup?.name || po.supplier_name, `${po.id}-REC`, isIGST ? 'IGST' : 'CGST+SGST', taxable, gstAmt, amount, req.user.id]
        );
        await client.query(
          `INSERT INTO purchase_items (purchase_id, medicine_id, medicine_name, batch_no, expiry_date, ordered_strips, received_strips, free_strips, rate_per_strip, gst_rate, taxable, gst_amt, amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,$11,$12)`,
          [purId, po.medicine_id, med.name, po.batch_no, po.expiry_date, po.pending_strips, po.pending_strips, po.rate_per_strip, po.gst_rate, taxable, gstAmt, amount]
        );
        await client.query(
          `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
           VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,0,$7,$8,$9,$10)`,
          [`SL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, po.shop_id, batchId, med.name, po.batch_no, totalBase, bal, `${purId}/${po.id}`, req.user.id, today]
        );
        await client.query(
          `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
           VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,0,$7,'','',$8)`,
          [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, po.shop_id, po.supplier_id, today, `${purId} (${po.id})`, `Pending PO Supply Received (${po.pending_strips} Str)`, amount, req.user.id]
        );
        await recalcPartySql(client, po.supplier_id);

        await writeAuditAndNotify(client, {
          user: req.user,
          shop_id: po.shop_id,
          action_type: 'PENDING_PO_RECEIVED',
          entity_type: 'PendingPO',
          entity_id: po.id,
          severity: 'WARN',
          before_state: `${po.id} (${po.pending_strips} strips pending)`,
          after_state: `Received ${po.pending_strips} strips on ${purId} from ${sup?.name || po.supplier_name}`,
          after_json: { po_id: po.id, purchase_id: purId, received_strips: po.pending_strips, amount }
        });
        return { purId, poId: po.id };
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/returns — Direct Return & Restock/Scrap for Admin; Pending Approval Request for Operator
erpRouter.post('/returns', requireAuth, requirePermission('edit_delete_sales'), async (req, res, next) => {
  try {
    const p = req.body || {};
    const qtyBase = Math.max(0, Math.floor(Number(p.qty_base) || 0));
    if (!p.sales_invoice_id || !p.batch_id || qtyBase <= 0 || !String(p.reason || '').trim()) {
      return res.status(400).json({ error: 'Valid invoice, batch, quantity, and reason are required.' });
    }
    const isDirectApprover = req.user.role !== 'SUPERADMIN' && hasPerm(req.user, 'approve_requests');
    const disposition = String(p.disposition || 'RESTOCK').toUpperCase(); // 'RESTOCK' | 'SCRAP'
    const shouldRestockDirect = isDirectApprover && disposition !== 'SCRAP';
    const shouldScrapDirect = isDirectApprover && disposition === 'SCRAP';

    const ret = await withTx(async client => {
      const invRes = await client.query('SELECT * FROM sales_invoices WHERE id = $1', [p.sales_invoice_id]);
      const inv = invRes.rows[0];
      if (!inv || inv.status !== 'POSTED') {
        throw Object.assign(new Error('Only POSTED invoices can be returned.'), { status: 400 });
      }

      const lineRes = await client.query(
        'SELECT * FROM sales_invoice_items WHERE invoice_id = $1 AND batch_id = $2 LIMIT 1',
        [inv.id, p.batch_id]
      );
      const line = lineRes.rows[0];
      if (!line) throw Object.assign(new Error('Line item not found on original invoice.'), { status: 404 });

      const today = getTodayStr();
      const prevRet = await client.query(
        `SELECT COALESCE(SUM(sr.qty_base), 0)::int AS q
         FROM sales_returns sr
         LEFT JOIN quarantine_items qi ON qi.return_id = sr.id
         WHERE sr.sales_invoice_id = $1 AND sr.batch_id = $2
           AND COALESCE(qi.status, 'QUARANTINE') <> 'REJECTED_SCRAP'`,
        [inv.id, p.batch_id]
      );
      const maxRemaining = Number(line.base_qty) - Number(prevRet.rows[0].q || 0);
      if (qtyBase > maxRemaining) {
        throw Object.assign(new Error(`Cannot return more than remaining billed quantity (${maxRemaining} base units).`), { status: 400 });
      }

      const origRate = Number(line.rate_per_base);
      const gstRate = Number(line.gst_rate);
      const taxable = round2(qtyBase * origRate);
      const creditAmount = round2(taxable + round2(taxable * (gstRate / 100)));

      const retNum = await nextCounter(client, inv.shop_id, 'ret', 1);
      const qrnNum = await nextCounter(client, inv.shop_id, 'qrn', 1);
      const retId = `RTN-${retNum}`;
      const qrnId = `QRN-${qrnNum}`;
      const reasonClean = String(p.reason).trim();

      await client.query(
        `INSERT INTO sales_returns (id, shop_id, sales_invoice_id, party_id, party_name, medicine_id, medicine_name, batch_id, batch_no, expiry_date, qty_base, original_rate_per_base, gst_rate, credit_amount, reason, date, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
        [retId, inv.shop_id, inv.id, inv.party_id, inv.party_name, line.medicine_id, line.medicine_name, line.batch_id, line.batch_no, line.expiry_date, qtyBase, origRate, gstRate, creditAmount, reasonClean, today, req.user.id]
      );

      const finalQStatus = shouldRestockDirect
        ? 'APPROVED_RESTOCK'
        : shouldScrapDirect
          ? 'REJECTED_SCRAP'
          : 'QUARANTINE';

      await client.query(
        `INSERT INTO quarantine_items (id, shop_id, return_id, sales_invoice_id, party_name, medicine_id, medicine_name, batch_id, batch_no, expiry_date, qty_base, credit_amount, reason, status, reviewed_by, reviewed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          qrnId,
          inv.shop_id,
          retId,
          inv.id,
          inv.party_name,
          line.medicine_id,
          line.medicine_name,
          line.batch_id,
          line.batch_no,
          line.expiry_date,
          qtyBase,
          creditAmount,
          reasonClean,
          finalQStatus,
          isDirectApprover ? req.user.id : null,
          isDirectApprover ? nowStamp() : null
        ]
      );

      if (shouldRestockDirect) {
        const bRes = await client.query(
          `SELECT b.*, m.strips_per_box, m.tabs_per_strip
           FROM batches b JOIN medicines m ON m.id = b.medicine_id
           WHERE b.id = $1 FOR UPDATE OF b`,
          [line.batch_id]
        );
        const b = bRes.rows[0];
        if (b) {
          const newOpen = Number(b.open_base_qty) + Number(qtyBase);
          await client.query('UPDATE batches SET open_base_qty = $1, updated_at = NOW() WHERE id = $2', [newOpen, b.id]);
          const bal = getBatchTotalBase({ sealed_cartons: b.sealed_cartons, open_base_qty: newOpen }, b);
          await client.query(
            `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
             VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,$11)`,
            [`SL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, inv.shop_id, inv.channel, line.batch_id, line.medicine_name, line.batch_no, qtyBase, bal, retId, req.user.id, today]
          );
        }
        if (inv.party_id) {
          await client.query(
            `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,'',$9,$10)`,
            [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, inv.shop_id, inv.channel, inv.party_id, today, retId, `Sales Return (${inv.id})`, creditAmount, reasonClean, req.user.id]
          );
          await recalcPartySql(client, inv.party_id);
        }
      }

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: inv.shop_id,
        channel: inv.channel,
        action_type: shouldRestockDirect
          ? 'QUARANTINE_APPROVED'
          : shouldScrapDirect
            ? 'QUARANTINE_SCRAPPED'
            : 'SALES_RETURN_QUARANTINE',
        entity_type: 'SalesReturn',
        entity_id: retId,
        severity: 'WARN',
        before_state: `Bill ${inv.id} (${inv.party_name})`,
        after_state: shouldRestockDirect
          ? `Direct Return: +${qtyBase} tabs of ${line.medicine_name} restocked & ₹${creditAmount.toFixed(2)} credited`
          : shouldScrapDirect
            ? `Direct Return (Damaged/Scrap): ${qtyBase} tabs of ${line.medicine_name} discarded`
            : `Submitted ${qtyBase} tabs of ${line.medicine_name} for Admin return approval (₹${creditAmount.toFixed(2)} pending credit)`,
        after_json: { retId, qrnId, qtyBase, creditAmount, status: finalQStatus },
        notify: isDirectApprover
          ? {
              target_roles: ['ADMIN', 'OPERATOR'],
              title: shouldRestockDirect ? 'Sales Return Completed' : 'Damaged Return Recorded',
              message: `${req.user.name} processed return ${retId} (${line.medicine_name}, ${qtyBase} tabs) — ${shouldRestockDirect ? `restocked & ₹${creditAmount.toFixed(2)} credited to ${inv.party_name}` : 'marked damaged/scrap'}.`,
              type: 'APPROVAL',
              ref_doc: retId
            }
          : {
              target_roles: ['ADMIN'],
              title: 'Sales Return Pending Approval',
              message: `${req.user.name} submitted return ${retId} (${line.medicine_name}, ${qtyBase} tabs, ₹${creditAmount.toFixed(2)}) for Admin confirmation.`,
              type: 'ALERT',
              ref_doc: qrnId
            }
      });

      return { retId, qrnId, creditAmount, status: finalQStatus, directCompleted: isDirectApprover };
    });

    res.status(201).json({ ok: true, ...ret });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/quarantine/:id/inspect (Admin / permitted staff only — restocks & credits Customer ONLY on approval; notifies BOTH Admin & Operator)
erpRouter.post('/quarantine/:id/inspect', requireAuth, requirePermission('approve_requests'), async (req, res, next) => {
  try {
    const approve = Boolean(req.body?.approve);
    await withTx(async client => {
      const today = getTodayStr();
      const qRes = await client.query('SELECT * FROM quarantine_items WHERE id = $1 FOR UPDATE', [req.params.id]);
      const q = qRes.rows[0];
      if (!q) throw Object.assign(new Error('Quarantine record not found.'), { status: 404 });
      if (q.status !== 'QUARANTINE') {
        throw Object.assign(new Error('This quarantine item has already been reviewed.'), { status: 409 });
      }

      if (approve) {
        const bRes = await client.query(
          `SELECT b.*, m.strips_per_box, m.tabs_per_strip
           FROM batches b JOIN medicines m ON m.id = b.medicine_id
           WHERE b.id = $1 FOR UPDATE OF b`,
          [q.batch_id]
        );
        const b = bRes.rows[0];
        if (b) {
          const newOpen = Number(b.open_base_qty) + Number(q.qty_base);
          await client.query('UPDATE batches SET open_base_qty = $1, updated_at = NOW() WHERE id = $2', [newOpen, b.id]);
          const bal = getBatchTotalBase({ sealed_cartons: b.sealed_cartons, open_base_qty: newOpen }, b);
          await client.query(
            `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
             VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,0,$7,$8,$9,$10)`,
            [`SL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, q.shop_id, q.batch_id, q.medicine_name, q.batch_no, q.qty_base, bal, `${q.return_id}/APPR`, req.user.id, today]
          );
        }

        const srRes = await client.query('SELECT * FROM sales_returns WHERE id = $1', [q.return_id]);
        const sr = srRes.rows[0];
        if (sr && sr.party_id) {
          const invChRes = await client.query('SELECT channel FROM sales_invoices WHERE id = $1', [sr.sales_invoice_id]);
          const channel = invChRes.rows[0]?.channel || 'WHOLESALE';
          await client.query(
            `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,'',$9,$10)`,
            [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, q.shop_id, channel, sr.party_id, today, q.return_id, `Sales Return Approved (${q.sales_invoice_id})`, q.credit_amount, sr.reason || q.reason, req.user.id]
          );
          await recalcPartySql(client, sr.party_id);
        }
      }

      const nextStatus = approve ? 'APPROVED_RESTOCK' : 'REJECTED_SCRAP';
      await client.query(
        'UPDATE quarantine_items SET status = $1, reviewed_by = $2, reviewed_at = $3 WHERE id = $4',
        [nextStatus, req.user.id, nowStamp(), q.id]
      );

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: q.shop_id,
        action_type: approve ? 'QUARANTINE_APPROVED' : 'QUARANTINE_SCRAPPED',
        entity_type: 'Quarantine',
        entity_id: q.id,
        severity: 'WARN',
        before_state: `${q.return_id} (${q.medicine_name}) awaiting inspection`,
        after_state: approve
          ? `Approved: +${q.qty_base} tabs restocked & ₹${Number(q.credit_amount).toFixed(2)} credited to ${q.party_name}`
          : `Rejected / Scrapped: ${q.qty_base} tabs discarded (no stock or Khata credit)`,
        before_json: { status: 'QUARANTINE', qty_base: q.qty_base },
        after_json: { status: nextStatus },
        notify: {
          target_roles: ['ADMIN', 'OPERATOR'],
          title: approve ? 'Quarantine Approved & Restocked' : 'Quarantine Return Rejected',
          message: approve
            ? `${q.return_id} (${q.medicine_name}, ${q.qty_base} tabs) approved by ${req.user.name} — stock added back & ₹${Number(q.credit_amount).toFixed(2)} credited to ${q.party_name}.`
            : `${q.return_id} (${q.medicine_name}, ${q.qty_base} tabs) marked as Scrap by ${req.user.name} — no stock or Khata credit applied.`,
          type: 'APPROVAL',
          ref_doc: q.return_id
        }
      });
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Shared helper to reverse a Sales Invoice cleanly (used by Admin direct cancel & approval flow)
async function reverseInvoiceTx(client, { inv, crId, reason, reviewer }) {
  const today = getTodayStr();
  await client.query("UPDATE sales_invoices SET status = 'REVERSED' WHERE id = $1", [inv.id]);
  const itemsRes = await client.query('SELECT * FROM sales_invoice_items WHERE invoice_id = $1', [inv.id]);
  for (let i = 0; i < itemsRes.rows.length; i++) {
    const it = itemsRes.rows[i];
    const bRes = await client.query(
      `SELECT b.*, m.strips_per_box, m.tabs_per_strip
       FROM batches b JOIN medicines m ON m.id = b.medicine_id
       WHERE b.id = $1 FOR UPDATE OF b`,
      [it.batch_id]
    );
    const b = bRes.rows[0];
    if (b) {
      const newOpen = Number(b.open_base_qty) + Number(it.base_qty);
      await client.query('UPDATE batches SET open_base_qty = $1, updated_at = NOW() WHERE id = $2', [newOpen, b.id]);
      const bal = getBatchTotalBase({ sealed_cartons: b.sealed_cartons, open_base_qty: newOpen }, b);
      await client.query(
        `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,$11)`,
        [`SL-${Date.now()}-${i}-${crypto.randomBytes(2).toString('hex')}`, inv.shop_id, inv.channel, it.batch_id, it.medicine_name, it.batch_no, it.base_qty, bal, `${inv.id}/REV`, reviewer.id, today]
      );
    }
  }
  const creditRev = round2(Number(inv.total) - Number(inv.paid || 0));
  await client.query(
    `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,'',$9,$10)`,
    [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, inv.shop_id, inv.channel, inv.party_id, today, `${inv.id}/REV`, `Invoice Cancelled (${crId})`, creditRev, reason, reviewer.id]
  );
  await recalcPartySql(client, inv.party_id);
}

// POST /api/v1/cancel-requests — Direct Cancel for Admin; Pending Request for Operator
erpRouter.post('/cancel-requests', requireAuth, requirePermission('edit_delete_sales'), async (req, res, next) => {
  try {
    const docId = String(req.body?.doc_id || '').trim();
    const reason = String(req.body?.reason || '').trim();
    if (!docId || !reason) {
      return res.status(400).json({ error: 'Invoice ID and mandatory reason are required.' });
    }
    const isDirectApprover = req.user.role !== 'SUPERADMIN' && hasPerm(req.user, 'approve_requests');

    const result = await withTx(async client => {
      const invRes = await client.query('SELECT * FROM sales_invoices WHERE id = $1 FOR UPDATE', [docId]);
      const inv = invRes.rows[0];
      if (!inv) throw Object.assign(new Error('Sales invoice not found.'), { status: 404 });
      if (inv.status === 'REVERSED') {
        throw Object.assign(new Error(`Invoice ${docId} is already REVERSED. Duplicate request not allowed.`), { status: 409 });
      }

      const dupRes = await client.query(
        "SELECT id, status FROM cancel_requests WHERE doc_type = 'Sales Invoice' AND doc_id = $1 AND status IN ('PENDING', 'APPROVED') LIMIT 1",
        [docId]
      );
      if (dupRes.rows[0]) {
        throw Object.assign(
          new Error(`Reversal request ${dupRes.rows[0].id} (${dupRes.rows[0].status}) already exists for ${docId}.`),
          { status: 409 }
        );
      }

      const today = getTodayStr();
      const crNum = await nextCounter(client, inv.shop_id, 'cr', 2);
      const id = `CR-${crNum}`;
      const status = isDirectApprover ? 'APPROVED' : 'PENDING';

      await client.query(
        `INSERT INTO cancel_requests (id, shop_id, doc_type, doc_id, requested_by, requested_by_name, reason, status, reviewed_by, reviewed_by_name, reviewed_at, created_at)
         VALUES ($1,$2,'Sales Invoice',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          id,
          inv.shop_id,
          docId,
          req.user.id,
          req.user.name,
          reason,
          status,
          isDirectApprover ? req.user.id : null,
          isDirectApprover ? req.user.name : null,
          isDirectApprover ? nowStamp() : null,
          today
        ]
      );

      if (isDirectApprover) {
        await reverseInvoiceTx(client, { inv, crId: id, reason, reviewer: req.user });
      }

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: inv.shop_id,
        channel: inv.channel,
        action_type: isDirectApprover ? 'REVERSAL_APPROVED' : 'CANCEL_REQUEST_SUBMITTED',
        entity_type: 'CancelRequest',
        entity_id: id,
        severity: 'WARN',
        before_state: docId,
        after_state: isDirectApprover ? `${docId} Cancelled & Stock Restored (${id})` : `${id} (Pending Admin)`,
        after_json: { id, doc_id: docId, reason, status },
        notify: isDirectApprover
          ? {
              target_roles: ['ADMIN', 'OPERATOR'],
              title: 'Invoice Cancelled',
              message: `${req.user.name} cancelled invoice ${docId} (${reason}) — stock restored & balance updated.`,
              type: 'APPROVAL',
              ref_doc: docId
            }
          : {
              target_roles: ['ADMIN'],
              title: 'New Invoice Cancel Request',
              message: `${req.user.name} requested cancellation of ${docId} (${reason}).`,
              type: 'ALERT',
              ref_doc: id
            }
      });

      return { id, status, directCompleted: isDirectApprover };
    });

    res.status(201).json({ ok: true, ...result });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ error: 'A reversal request for this invoice already exists (duplicate blocked).' });
    }
    next(err);
  }
});

// POST /api/v1/cancel-requests/:id/review — Admin Approve or Reject (Notifies BOTH!)
erpRouter.post('/cancel-requests/:id/review', requireAuth, requirePermission('approve_requests'), async (req, res, next) => {
  try {
    const approve = Boolean(req.body?.approve);
    await withTx(async client => {
      const crRes = await client.query('SELECT * FROM cancel_requests WHERE id = $1 FOR UPDATE', [req.params.id]);
      const cr = crRes.rows[0];
      if (!cr) throw Object.assign(new Error('Reversal request not found.'), { status: 404 });
      if (cr.status !== 'PENDING') {
        throw Object.assign(new Error('This reversal request has already been processed.'), { status: 409 });
      }

      if (approve) {
        const invRes = await client.query('SELECT * FROM sales_invoices WHERE id = $1 FOR UPDATE', [cr.doc_id]);
        const inv = invRes.rows[0];
        if (inv && inv.status === 'POSTED') {
          await reverseInvoiceTx(client, { inv, crId: cr.id, reason: cr.reason, reviewer: req.user });
        }
      }

      const nextStatus = approve ? 'APPROVED' : 'REJECTED';
      await client.query(
        'UPDATE cancel_requests SET status = $1, reviewed_by = $2, reviewed_by_name = $3, reviewed_at = $4 WHERE id = $5',
        [nextStatus, req.user.id, req.user.name, nowStamp(), cr.id]
      );

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: cr.shop_id,
        action_type: approve ? 'REVERSAL_APPROVED' : 'REVERSAL_REJECTED',
        entity_type: 'CancelRequest',
        entity_id: cr.id,
        severity: 'WARN',
        before_state: `${cr.doc_id} (PENDING)`,
        after_state: approve ? `${cr.doc_id} REVERSED & Stock Restored` : `${cr.id} REJECTED`,
        before_json: { cr_id: cr.id, doc_id: cr.doc_id, status: 'PENDING' },
        after_json: { cr_id: cr.id, doc_id: cr.doc_id, status: nextStatus },
        notify: {
          target_roles: ['ADMIN', 'OPERATOR'],
          title: approve ? 'Invoice Reversal Approved' : 'Invoice Reversal Rejected',
          message: `Request ${cr.id} for ${cr.doc_id} was ${approve ? 'APPROVED & stock restored' : 'REJECTED'} by ${req.user.name} (${req.user.title}).`,
          type: 'APPROVAL',
          ref_doc: cr.doc_id
        }
      });
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/audits — Trigger Surprise Blind Audit
erpRouter.post('/audits', requireAuth, requirePermission('approve_requests'), async (req, res, next) => {
  try {
    const rackId = String(req.body?.rack_id || '').trim().toUpperCase();
    const shopId = req.body?.shop_id || 'SHOP-1';
    if (!rackId) return res.status(400).json({ error: 'Rack ID is required.' });

    const audId = await withTx(async client => {
      const bRes = await client.query(
        `SELECT b.*, m.name AS med_name, m.strips_per_box, m.tabs_per_strip
         FROM batches b JOIN medicines m ON m.id = b.medicine_id
         WHERE b.shop_id = $1 AND m.rack_id = $2`,
        [shopId, rackId]
      );
      const active = bRes.rows.filter(b => getBatchTotalBase(b, b) > 0);
      if (active.length === 0) {
        throw Object.assign(new Error(`No active stock batches found on ${rackId}.`), { status: 400 });
      }

      const num = await nextCounter(client, shopId, 'aud', 2);
      const id = `AUD-${num}`;
      await client.query(
        `INSERT INTO blind_audits (id, shop_id, rack_id, triggered_by, triggered_at, status, total_loss_value)
         VALUES ($1,$2,$3,$4,$5,'OPEN',0)`,
        [id, shopId, rackId, req.user.id, getTodayStr()]
      );

      for (const b of active) {
        await client.query(
          `INSERT INTO blind_audit_lines (audit_id, batch_id, medicine_id, medicine_name, batch_no, rack_id, system_base)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, b.id, b.medicine_id, b.med_name, b.batch_no, rackId, getBatchTotalBase(b, b)]
        );
      }

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: shopId,
        action_type: 'BLIND_AUDIT_TRIGGERED',
        entity_type: 'BlindAudit',
        entity_id: id,
        severity: 'INFO',
        before_state: rackId,
        after_state: `${id} Opened (${active.length} batch lines)`,
        notify: {
          target_roles: ['ADMIN', 'OPERATOR'],
          title: 'Rack Stock Audit Opened',
          message: `Blind Stock Audit ${id} opened on ${rackId} by ${req.user.name}. Please submit physical count.`,
          type: 'ALERT',
          ref_doc: id
        }
      });

      return id;
    });

    res.status(201).json({ ok: true, id: audId });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/audits/:id/submit — Submit Physical Blind Count
erpRouter.post('/audits/:id/submit', requireAuth, requirePermission('view_inventory'), async (req, res, next) => {
  try {
    const countedRows = Array.isArray(req.body?.counted_rows) ? req.body.counted_rows : [];
    const totalLoss = await withTx(async client => {
      const audRes = await client.query('SELECT * FROM blind_audits WHERE id = $1 FOR UPDATE', [req.params.id]);
      const aud = audRes.rows[0];
      if (!aud) throw Object.assign(new Error('Audit not found.'), { status: 404 });
      if (aud.status !== 'OPEN') throw Object.assign(new Error('Audit already completed.'), { status: 409 });

      const linesRes = await client.query(
        `SELECT l.*, b.pts_per_base FROM blind_audit_lines l
         LEFT JOIN batches b ON b.id = l.batch_id
         WHERE l.audit_id = $1`,
        [aud.id]
      );

      let lossSum = 0;
      for (const line of linesRes.rows) {
        const match = countedRows.find(c => c.batch_id === line.batch_id);
        const counted = Math.max(0, Math.floor(Number(match?.counted_base) || 0));
        const diff = counted - Number(line.system_base);
        const loss = diff < 0 ? round2(Math.abs(diff) * Number(line.pts_per_base || 0)) : 0;
        lossSum = round2(lossSum + loss);

        await client.query(
          'UPDATE blind_audit_lines SET counted_base = $1, diff_base = $2, loss_value = $3 WHERE id = $4',
          [counted, diff, loss, line.id]
        );
      }

      await client.query(
        "UPDATE blind_audits SET status = 'COMPLETED', total_loss_value = $1, submitted_by = $2, submitted_at = $3 WHERE id = $4",
        [lossSum, req.user.id, nowStamp(), aud.id]
      );

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: aud.shop_id,
        action_type: lossSum > 0 ? 'AUDIT_SHORTAGE_ALERT' : 'AUDIT_VERIFIED',
        entity_type: 'BlindAudit',
        entity_id: aud.id,
        severity: lossSum > 0 ? 'CRITICAL' : 'INFO',
        before_state: `${aud.id} (${aud.rack_id})`,
        after_state: lossSum > 0 ? `Shortage Loss ₹${lossSum.toFixed(2)}` : '100% Matched',
        after_json: { audit_id: aud.id, rack_id: aud.rack_id, total_loss_value: lossSum },
        notify: {
          target_roles: ['ADMIN', 'OPERATOR'],
          title: lossSum > 0 ? 'Audit Shortage Detected' : 'Stock Audit Completed',
          message: lossSum > 0
            ? `Audit ${aud.id} (${aud.rack_id}) reported shortage loss of ₹${lossSum.toFixed(2)} (Submitted by ${req.user.name}).`
            : `Audit ${aud.id} (${aud.rack_id}) verified with zero variance.`,
          type: lossSum > 0 ? 'SECURITY' : 'APPROVAL',
          ref_doc: aud.id
        }
      });

      return lossSum;
    });

    res.json({ ok: true, total_loss_value: totalLoss });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/audits/:id/ack — Acknowledge/dismiss completed audit alert once reviewed
erpRouter.post('/audits/:id/ack', requireAuth, requirePermission('approve_requests'), async (req, res, next) => {
  try {
    const r = await query('UPDATE blind_audits SET alert_ack = TRUE WHERE id = $1 RETURNING id', [req.params.id]);
    if (!r.rows[0]) return res.status(404).json({ error: 'Audit record not found.' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/day-closings — Day-End Cash/UPI Tally (Never auto-approves; ALWAYS waits for Admin approval)
erpRouter.post('/day-closings', requireAuth, requirePermission('submit_eod'), async (req, res, next) => {
  try {
    const shopId = req.body?.shop_id || 'SHOP-1';
    const targetDate = String(req.body?.business_date || getTodayStr());
    const actualCashRaw = Number(req.body?.actual_cash ?? 0);
    const actualUpiRaw = Number(req.body?.actual_upi ?? 0);
    const expAmtRaw = Number(req.body?.expense_amount ?? 0);
    if (!Number.isFinite(actualCashRaw) || actualCashRaw < 0 || !Number.isFinite(actualUpiRaw) || actualUpiRaw < 0 || !Number.isFinite(expAmtRaw) || expAmtRaw < 0) {
      return res.status(400).json({ error: 'Closing Cash, UPI, and Expense amounts must be non-negative numbers.' });
    }
    const actualCash = round2(actualCashRaw);
    const actualUpi = round2(actualUpiRaw);
    const expenseAmount = round2(expAmtRaw);
    const expenseNote = String(req.body?.expense_note || req.body?.remark || '').trim();
    const note = String(req.body?.note || '').trim();
    if (expenseAmount > 0 && !expenseNote && !note) {
      return res.status(400).json({ error: 'Please write a short remark explaining the petty cash / expense amount.' });
    }

    const closing = await withTx(async client => {
      const existingRes = await client.query(
        'SELECT * FROM day_closings WHERE shop_id = $1 AND business_date = $2 FOR UPDATE',
        [shopId, targetDate]
      );
      const existing = existingRes.rows[0];
      if (existing && existing.status === 'PENDING') {
        throw Object.assign(
          new Error(`Day-End Tally for ${targetDate} is already submitted and waiting for Admin approval. Duplicate request blocked.`),
          { status: 409 }
        );
      }
      if (existing && existing.status === 'MISMATCHED') {
        throw Object.assign(
          new Error(`Day-End Tally for ${targetDate} has a mismatch lock awaiting Admin approval.`),
          { status: 409 }
        );
      }

      const isReconciled = Boolean(existing && existing.status === 'RECONCILED');
      const ledgerRes = isReconciled
        ? await client.query(
            `SELECT mode, COALESCE(SUM(credit - debit), 0)::numeric AS net
             FROM party_ledger
             WHERE shop_id = $1 AND date = $2 AND mode IN ('Cash', 'UPI') AND created_at > $3
             GROUP BY mode`,
            [shopId, targetDate, existing.updated_at]
          )
        : await client.query(
            `SELECT mode, COALESCE(SUM(credit - debit), 0)::numeric AS net
             FROM party_ledger
             WHERE shop_id = $1 AND date = $2 AND mode IN ('Cash', 'UPI')
             GROUP BY mode`,
            [shopId, targetDate]
          );
      let sysCash = 0;
      let sysUpi = 0;
      for (const r of ledgerRes.rows) {
        if (r.mode === 'Cash') sysCash = Math.max(0, round2(Number(r.net)));
        if (r.mode === 'UPI') sysUpi = Math.max(0, round2(Number(r.net)));
      }

      // Block duplicate re-entry after Admin approval unless new unclosed Cash/UPI collections arrived
      if (isReconciled && sysCash === 0 && sysUpi === 0) {
        throw Object.assign(
          new Error(`Day-End Tally for ${targetDate} is already approved by Admin and drawer balance is cleared.`),
          { status: 409 }
        );
      }

      const cashBalanced = Math.abs(sysCash - (actualCash + expenseAmount)) < 0.01;
      const upiBalanced = Math.abs(sysUpi - actualUpi) < 0.01;
      const match = cashBalanced && upiBalanced;
      // Even when 100% matched, Admin MUST approve Day-End Tally (never auto-reconcile)
      const status = match ? 'PENDING' : 'MISMATCHED';
      const combinedNote = [expenseAmount > 0 ? `Petty Expense ₹${expenseAmount.toFixed(2)}: ${expenseNote || note}` : '', note]
        .filter(Boolean)
        .join(' · ');
      const finalNote = combinedNote || (match ? 'Matched 100% — Awaiting Admin Approval' : 'Cash/UPI variance detected');
      const isResubmit = Boolean(existing && existing.status === 'REJECTED');

      let savedId;
      if (existing) {
        await client.query(
          `UPDATE day_closings
           SET expected_cash = $1, expected_upi = $2, actual_cash = $3, actual_upi = $4,
               expense_amount = $5, expense_note = $6,
               status = $7, closed_by = $8, reviewed_by = NULL, note = $9, updated_at = NOW()
           WHERE id = $10`,
          [sysCash, sysUpi, actualCash, actualUpi, expenseAmount, expenseNote || note, status, req.user.id, finalNote, existing.id]
        );
        savedId = existing.id;
      } else {
        savedId = `DC-${Date.now()}`;
        await client.query(
          `INSERT INTO day_closings (id, shop_id, business_date, expected_cash, expected_upi, actual_cash, actual_upi, expense_amount, expense_note, status, closed_by, reviewed_by, note)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,$12)`,
          [savedId, shopId, targetDate, sysCash, sysUpi, actualCash, actualUpi, expenseAmount, expenseNote || note, status, req.user.id, finalNote]
        );
      }

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: shopId,
        action_type: match ? 'DAY_END_SUBMITTED' : 'DAY_END_MISMATCH_LOCK',
        entity_type: 'DayClosing',
        entity_id: targetDate,
        severity: match ? 'INFO' : 'CRITICAL',
        before_state: `Expected Cash ₹${sysCash.toFixed(2)}, UPI ₹${sysUpi.toFixed(2)}`,
        after_state: match
          ? `${isResubmit ? 'Resubmitted' : 'Submitted'} Cash ₹${actualCash.toFixed(2)}${expenseAmount > 0 ? ` + Expense ₹${expenseAmount.toFixed(2)}` : ''}, UPI ₹${actualUpi.toFixed(2)} for Admin Approval`
          : `Mismatch lock triggered — Counted Cash ₹${actualCash.toFixed(2)}${expenseAmount > 0 ? ` + Expense ₹${expenseAmount.toFixed(2)}` : ''}, UPI ₹${actualUpi.toFixed(2)}`,
        after_json: { business_date: targetDate, status, sysCash, sysUpi, actualCash, actualUpi, expenseAmount, expenseNote: expenseNote || note },
        notify: {
          target_roles: ['ADMIN'],
          title: match ? (isResubmit ? 'EOD Resubmitted for Approval' : 'EOD Pending Admin Approval') : 'EOD Mismatch — Review Needed',
          message: match
            ? `${req.user.name} ${isResubmit ? 'resubmitted' : 'submitted'} Day-End Tally for ${targetDate} (Cash ₹${actualCash}, UPI ₹${actualUpi}${expenseAmount > 0 ? `, Petty Exp ₹${expenseAmount}: ${expenseNote || note}` : ''}). Please review & approve.`
            : `Cash/UPI mismatch on ${targetDate} by ${req.user.name}: Expected ₹${sysCash}/${sysUpi}, Declared ₹${actualCash}/${actualUpi}${expenseAmount > 0 ? ` + Exp ₹${expenseAmount}` : ''}${finalNote ? ` (${finalNote})` : ''}.`,
          type: match ? 'ALERT' : 'SECURITY',
          ref_doc: savedId
        }
      });

      return { id: savedId, status, expected_cash: sysCash, expected_upi: sysUpi, expense_amount: expenseAmount };
    });

    res.json({ ok: true, closing });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/day-closings/:id/review (and /unlock alias) — Admin Approve or Send Back for Re-entry (Notifies BOTH!)
async function handleClosingReview(req, res, next) {
  try {
    const decision = String(req.body?.decision || 'APPROVE').toUpperCase();
    const isReject = decision === 'REJECT' || decision === 'SEND_BACK' || decision === 'UNLOCK';
    const adminRemark = String(req.body?.reason || req.body?.admin_note || '').trim();
    await withTx(async client => {
      const dcRes = await client.query('SELECT * FROM day_closings WHERE id = $1 FOR UPDATE', [req.params.id]);
      const dc = dcRes.rows[0];
      if (!dc) throw Object.assign(new Error('Day closing record not found.'), { status: 404 });
      if (!isReject && dc.status === 'RECONCILED') {
        throw Object.assign(new Error('This Day-End closing is already approved.'), { status: 409 });
      }
      if (isReject && dc.status === 'REJECTED') {
        throw Object.assign(new Error('Already returned to Operator for re-entry.'), { status: 409 });
      }

      const nextStatus = isReject ? 'REJECTED' : 'RECONCILED';
      const nextNote = isReject
        ? `Returned by Admin (${req.user.name})${adminRemark ? `: ${adminRemark}` : ' for Operator re-entry'}`
        : `${dc.note || 'Tally'} — Approved by ${req.user.name}${adminRemark ? ` (${adminRemark})` : ''}`;

      await client.query(
        'UPDATE day_closings SET status = $1, reviewed_by = $2, note = $3, updated_at = NOW() WHERE id = $4',
        [nextStatus, req.user.id, nextNote, dc.id]
      );

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: dc.shop_id,
        action_type: isReject ? 'DAY_END_RETURNED_FOR_REENTRY' : 'DAY_END_ADMIN_APPROVED',
        entity_type: 'DayClosing',
        entity_id: dc.business_date,
        severity: dc.status === 'MISMATCHED' || isReject ? 'CRITICAL' : 'WARN',
        before_state: `Closing ${dc.business_date} awaiting review`,
        after_state: isReject ? `Returned to Operator for re-entry` : `Approved Day-End Cash & UPI Tally`,
        before_json: { status: dc.status, expected_cash: dc.expected_cash, actual_cash: dc.actual_cash, expense_amount: dc.expense_amount || 0 },
        after_json: { status: nextStatus, reviewed_by: req.user.id, admin_remark: adminRemark },
        notify: {
          target_roles: ['ADMIN', 'OPERATOR'],
          title: isReject ? 'EOD Returned for Re-Entry' : 'EOD Approved by Admin',
          message: isReject
            ? `Admin (${req.user.name}) returned Day-End Closing (${dc.business_date})${adminRemark ? ` — "${adminRemark}"` : ''} so Operator can re-submit the physical count.`
            : `Day-End Closing (${dc.business_date}) for Cash ₹${dc.actual_cash ?? 0} & UPI ₹${dc.actual_upi ?? 0} was approved by ${req.user.name}.`,
          type: 'EOD',
          ref_doc: dc.id
        }
      });
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
}

erpRouter.post('/day-closings/:id/review', requireAuth, requirePermission('approve_requests'), handleClosingReview);
erpRouter.post('/day-closings/:id/unlock', requireAuth, requirePermission('approve_requests'), handleClosingReview);

// GET /api/v1/parties/:id/detail — On-demand 360° Party Khata, Medicine Breakdown & Payments
erpRouter.get('/parties/:id/detail', requireAuth, async (req, res, next) => {
  try {
    const user = req.user;
    const isSuper = user.role === 'SUPERADMIN';
    const canSeeSuppliers = isSuper || user.role === 'ADMIN' || hasPerm(user, 'manage_parties') || hasPerm(user, 'create_purchase');

    const pRes = await query('SELECT * FROM parties WHERE id = $1', [req.params.id]);
    const p = pRes.rows[0];
    if (!p) return res.status(404).json({ error: 'Party not found.' });
    if (p.type === 'Supplier' && !canSeeSuppliers) {
      return res.status(403).json({ error: 'Access denied to supplier records.' });
    }

    const party = {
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
    const isCust = party.type === 'Customer';

    const [docsRes, ledgerRes, medsRes] = await Promise.all([
      isCust
        ? query("SELECT * FROM sales_invoices WHERE party_id = $1 AND status <> 'REVERSED' ORDER BY created_at DESC, id DESC LIMIT 100", [party.id])
        : query('SELECT * FROM purchases WHERE supplier_id = $1 ORDER BY created_at DESC, id DESC LIMIT 100', [party.id]),
      query('SELECT * FROM party_ledger WHERE party_id = $1 ORDER BY created_at ASC, id ASC', [party.id]),
      query('SELECT id, tabs_per_strip FROM medicines')
    ]);

    const medTpsMap = new Map(medsRes.rows.map(m => [m.id, Math.max(1, Number(m.tabs_per_strip) || 1)]));
    const docIds = docsRes.rows.map(d => d.id);
    const itemsRes = docIds.length
      ? (isCust
          ? await query('SELECT * FROM sales_invoice_items WHERE invoice_id = ANY($1::text[]) ORDER BY id ASC', [docIds])
          : await query('SELECT * FROM purchase_items WHERE purchase_id = ANY($1::text[]) ORDER BY id ASC', [docIds]))
      : { rows: [] };

    const itemsByDoc = new Map();
    const medAggMap = new Map();
    let totalStrips = 0;
    let totalFreeStrips = 0;

    for (const it of itemsRes.rows) {
      const parentId = isCust ? it.invoice_id : it.purchase_id;
      const list = itemsByDoc.get(parentId) || [];
      list.push({
        ...it,
        ...(isCust ? { rate_per_base: Number(it.rate_per_base) } : { rate_per_strip: Number(it.rate_per_strip) }),
        gst_rate: Number(it.gst_rate),
        taxable: Number(it.taxable),
        gst_amt: Number(it.gst_amt),
        amount: Number(it.amount)
      });
      itemsByDoc.set(parentId, list);

      const tps = medTpsMap.get(it.medicine_id) || 10;
      const qtyStr = isCust ? round2((Number(it.base_qty) || 0) / tps) : Number(it.received_strips || 0);
      const freeStr = isCust ? 0 : Number(it.free_strips || 0);
      totalStrips = round2(totalStrips + qtyStr);
      totalFreeStrips = round2(totalFreeStrips + freeStr);

      const prev = medAggMap.get(it.medicine_name) || { name: it.medicine_name, strips: 0, freeStrips: 0, amount: 0, batches: new Set() };
      prev.strips = round2(prev.strips + qtyStr);
      prev.freeStrips = round2(prev.freeStrips + freeStr);
      prev.amount = round2(prev.amount + Number(it.amount || 0));
      if (it.batch_no) prev.batches.add(it.batch_no);
      medAggMap.set(it.medicine_name, prev);
    }

    const docs = docsRes.rows.map(d => ({
      ...d,
      subtotal: Number(d.subtotal),
      total_gst: Number(d.total_gst),
      total: Number(d.total),
      paid: Number(d.paid),
      items: itemsByDoc.get(d.id) || []
    }));

    const ledgerEntries = ledgerRes.rows.map(pl => ({
      ...pl,
      debit: Number(pl.debit),
      credit: Number(pl.credit)
    }));

    const totalBilled = round2(docs.reduce((s, d) => s + d.total, 0));
    const totalPaidOrRec = round2(
      ledgerEntries.reduce((s, l) => s + (isCust ? l.credit : l.debit), 0)
    );

    res.json({
      party,
      stats: {
        isCust,
        docs,
        ledgerEntries,
        medicineBreakdown: [...medAggMap.values()].map(m => ({ ...m, batches: [...m.batches] })),
        totalBilled,
        totalPaidOrRec,
        totalStrips,
        totalFreeStrips
      }
    });
  } catch (err) {
    next(err);
  }
});

// Helper to resolve state & GST code from States Master Table
async function resolveMasterState(client, rawState, rawCode, gstin, fallbackName = 'Uttar Pradesh', fallbackCode = '09') {
  const codeHint = String(rawCode || gstin?.slice(0, 2) || '').trim();
  const nameHint = String(rawState || '').trim();
  const stRes = await client.query(
    'SELECT code, name FROM states WHERE code = $1 OR LOWER(name) = LOWER($2) LIMIT 1',
    [codeHint, nameHint]
  );
  if (stRes.rows[0]) {
    return { state: stRes.rows[0].name, stateCode: stRes.rows[0].code };
  }
  return { state: nameHint || fallbackName, stateCode: codeHint || fallbackCode };
}

// POST /api/v1/parties & PUT /api/v1/parties/:id (Permitted non-SuperAdmin staff)
erpRouter.post('/parties', requireAuth, requirePermission('manage_parties'), async (req, res, next) => {
  try {
    const p = req.body || {};
    const name = cleanText(p.name);
    const mobile = String(p.mobile || '').trim();
    const gstin = String(p.gstin || '').trim().toUpperCase();
    const dlNo = cleanText(p.dlNo);
    if (!['Customer', 'Supplier'].includes(p.type)) {
      return res.status(400).json({ error: 'Party type must be Customer or Supplier.' });
    }
    const err =
      validateBusinessName(name, 'Party name') ||
      validateMobile(mobile) ||
      validateGstin(gstin) ||
      validateDlNo(dlNo);
    if (err) return res.status(400).json({ error: err });
    const openingNum = Number(p.openingBalance ?? 0);
    if (!Number.isFinite(openingNum)) {
      return res.status(400).json({ error: 'Opening balance must be a valid number.' });
    }

    const party = await withTx(async client => {
      const id = `P-${Date.now().toString().slice(-5)}-${crypto.randomBytes(1).toString('hex')}`;
      const opening = round2(openingNum);
      const scope = req.user.panel_scope === 'RETAIL' ? 'RETAIL' : (p.panel_scope || 'WHOLESALE');
      const stInfo = await resolveMasterState(client, p.state, p.stateCode || p.state_code, gstin);
      const dlExp = String(p.dlExpiry || addDays(getTodayStr(), 365));
      await client.query(
        `INSERT INTO parties (id, shop_id, panel_scope, name, type, mobile, state, state_code, gstin, dl_no, dl_expiry, opening_balance, current_balance)
         VALUES ($1,'SHOP-1',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)`,
        [id, scope, name, p.type, mobile, stInfo.state, stInfo.stateCode, gstin, dlNo, dlExp, opening]
      );
      await writeAuditAndNotify(client, {
        user: req.user,
        channel: scope,
        action_type: 'PARTY_ADDED',
        entity_type: 'Party',
        entity_id: id,
        severity: 'WARN',
        before_state: 'New Party',
        after_state: `Added ${p.type}: ${name} (${stInfo.state})`,
        after_json: { id, name, type: p.type, mobile, state: stInfo.state, state_code: stInfo.stateCode, gstin, dlNo }
      });
      return {
        id,
        shop_id: 'SHOP-1',
        panel_scope: scope,
        name,
        type: p.type,
        mobile,
        state: stInfo.state,
        stateCode: stInfo.stateCode,
        gstin,
        dlNo,
        dlExpiry: dlExp,
        openingBalance: opening,
        currentBalance: opening
      };
    });
    res.status(201).json({ party });
  } catch (err) {
    next(err);
  }
});

erpRouter.put('/parties/:id', requireAuth, requirePermission('manage_parties'), async (req, res, next) => {
  try {
    const p = req.body || {};
    const updatedParty = await withTx(async client => {
      const curRes = await client.query('SELECT * FROM parties WHERE id = $1 FOR UPDATE', [req.params.id]);
      const cur = curRes.rows[0];
      if (!cur) throw Object.assign(new Error('Party not found.'), { status: 404 });

      const nextName = cleanText(p.name ?? cur.name);
      const nextMobile = String(p.mobile ?? cur.mobile).trim();
      const gstin = String(p.gstin ?? cur.gstin).trim().toUpperCase();
      const nextDlNo = cleanText(p.dlNo ?? cur.dl_no);
      const nextDlExpiry = String(p.dlExpiry ?? cur.dl_expiry);
      const valErr =
        validateBusinessName(nextName, 'Party name') ||
        validateMobile(nextMobile) ||
        validateGstin(gstin) ||
        validateDlNo(nextDlNo);
      if (valErr) throw Object.assign(new Error(valErr), { status: 400 });

      const openingNum = Number(p.openingBalance ?? cur.opening_balance);
      if (!Number.isFinite(openingNum)) {
        throw Object.assign(new Error('Opening balance must be a valid number.'), { status: 400 });
      }
      const opening = round2(openingNum);
      const stInfo = await resolveMasterState(client, p.state ?? cur.state, p.stateCode ?? p.state_code, gstin, cur.state, cur.state_code);
      await client.query(
        `UPDATE parties
         SET name=$1, mobile=$2, state=$3, state_code=$4, gstin=$5, dl_no=$6, dl_expiry=$7, opening_balance=$8
         WHERE id=$9`,
        [nextName, nextMobile, stInfo.state, stInfo.stateCode, gstin, nextDlNo, nextDlExpiry, opening, cur.id]
      );
      const newBal = await recalcPartySql(client, cur.id);

      await writeAuditAndNotify(client, {
        user: req.user,
        channel: cur.panel_scope,
        action_type: 'PARTY_UPDATED',
        entity_type: 'Party',
        entity_id: cur.id,
        severity: 'WARN',
        before_state: `${cur.name} · DL ${cur.dl_no || 'N/A'}`,
        after_state: `Updated ${nextName} (Opening Bal ₹${opening.toFixed(2)})`,
        before_json: cur,
        after_json: { ...p, name: nextName, mobile: nextMobile, dlNo: nextDlNo, current_balance: newBal }
      });
      return {
        id: cur.id,
        shop_id: cur.shop_id,
        panel_scope: cur.panel_scope,
        name: nextName,
        type: cur.type,
        mobile: nextMobile,
        state: stInfo.state,
        stateCode: stInfo.stateCode,
        gstin,
        dlNo: nextDlNo,
        dlExpiry: nextDlExpiry,
        openingBalance: opening,
        currentBalance: newBal
      };
    });
    res.json({ ok: true, party: updatedParty });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/payments (Permitted non-SuperAdmin staff)
erpRouter.post('/payments', requireAuth, requirePermission('manage_parties'), async (req, res, next) => {
  try {
    const p = req.body || {};
    const amt = round2(Number(p.amount) || 0);
    if (!p.partyId || amt <= 0) return res.status(400).json({ error: 'Valid party and positive amount are required.' });

    const ref = await withTx(async client => {
      const partyRes = await client.query('SELECT * FROM parties WHERE id = $1 FOR UPDATE', [p.partyId]);
      const party = partyRes.rows[0];
      if (!party) throw Object.assign(new Error('Party not found.'), { status: 404 });

      const today = getTodayStr();
      const { activeDate } = await resolveBusinessDateForTx(client, party.shop_id, today, req.user.role);

      const payNum = await nextCounter(client, party.shop_id, 'pay', 301);
      const payRef = `PAY-${payNum}`;
      const dir = p.direction === 'pay' ? 'pay' : 'receive';
      const mode = p.mode || 'UPI';
      const payNote = formatPayDetailsNote(mode, p.payDetails, p.note || '');

      await client.query(
        `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, party.shop_id, party.panel_scope, party.id, activeDate, payRef, `${dir === 'receive' ? 'Payment Received' : 'Payment Paid'} (${mode})`, dir === 'pay' ? amt : 0, dir === 'receive' ? amt : 0, mode, payNote, req.user.id]
      );
      await recalcPartySql(client, party.id);

      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id: party.shop_id,
        channel: party.panel_scope,
        action_type: dir === 'receive' ? 'PAYMENT_RECEIVED' : 'PAYMENT_PAID',
        entity_type: 'Payment',
        entity_id: payRef,
        severity: 'WARN',
        before_state: party.name,
        after_state: `${dir === 'receive' ? 'Received' : 'Paid'} ₹${amt.toFixed(2)} via ${mode} (${payRef})${payNote ? ` · ${payNote}` : ''}`,
        after_json: { ref: payRef, party: party.name, direction: dir, amount: amt, mode, payDetails: p.payDetails || null, business_date: activeDate }
      });

      return payRef;
    });
    res.status(201).json({ ok: true, ref });
  } catch (err) {
    next(err);
  }
});

// User, Profile & Granular Permissions Management (SUPERADMIN ONLY)
erpRouter.get('/users', requireAuth, requireRole('SUPERADMIN'), async (req, res, next) => {
  try {
    res.json(await loadUsersSlice(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

erpRouter.post('/users', requireAuth, requireRole('SUPERADMIN'), async (req, res, next) => {
  try {
    const p = req.body || {};
    const username = String(p.username || '').trim().toLowerCase();
    const password = String(p.password || '').trim();
    const name = cleanText(p.name);
    const role = String(p.role || 'OPERATOR').toUpperCase();
    const scope = String(p.panel_scope || 'WHOLESALE').toUpperCase();
    const defaultTitle = role === 'ADMIN' ? 'Admin' : scope === 'RETAIL' ? 'Retail Staff' : 'Sales Manager';
    const title = cleanText(p.title || defaultTitle);

    const err =
      validatePersonName(name, 'Full name') ||
      validateBusinessName(title, 'Display title') ||
      validateUsername(username);
    if (err) return res.status(400).json({ error: err });
    if (password.length < 5) {
      return res.status(400).json({ error: 'Password must be at least 5 characters.' });
    }
    if (!['ADMIN', 'OPERATOR'].includes(role)) {
      return res.status(400).json({ error: 'Role must be ADMIN or OPERATOR.' });
    }

    const perms = p.permissions && typeof p.permissions === 'object'
      ? resolvePermissions({ role, permissions: p.permissions })
      : resolvePermissions({ role });

    const user = await withTx(async client => {
      const id = `USR-${Date.now().toString().slice(-5)}`;
      const pwEnc = encryptPassword(password);
      const ins = await client.query(
        `INSERT INTO users (id, username, password_hash, password_enc, role, panel_scope, name, title, is_active, permissions)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,TRUE,$9::jsonb)
         RETURNING id, username, role, panel_scope, name, title, is_active, permissions, created_at`,
        [id, username, hashPassword(password), pwEnc, role, scope, name, title, JSON.stringify(perms)]
      );
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'USER_CREATED',
        entity_type: 'User',
        entity_id: id,
        severity: 'CRITICAL',
        before_state: 'New Staff Account',
        after_state: `Created ${role} account for ${name} (${username})`,
        after_json: ins.rows[0]
      });
      return { ...ins.rows[0], visible_password: password };
    });
    res.status(201).json({ user });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists.' });
    next(err);
  }
});

erpRouter.put('/users/:id', requireAuth, requireRole('SUPERADMIN'), async (req, res, next) => {
  try {
    const p = req.body || {};
    const updated = await withTx(async client => {
      const curRes = await client.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [req.params.id]);
      const cur = curRes.rows[0];
      if (!cur) throw Object.assign(new Error('User not found.'), { status: 404 });

      const nextName = p.name !== undefined ? cleanText(p.name) : cur.name;
      const nextTitle = p.title !== undefined ? cleanText(p.title) : cur.title;
      const nextUsername = p.username !== undefined ? String(p.username).trim().toLowerCase() : cur.username;
      const newPwPlain = String(p.password || '').trim();

      const valErr =
        (p.name !== undefined ? validatePersonName(nextName, 'Full name') : '') ||
        (p.title !== undefined ? validateBusinessName(nextTitle, 'Display title') : '') ||
        (p.username !== undefined ? validateUsername(nextUsername) : '') ||
        (newPwPlain && newPwPlain.length < 5 ? 'Password must be at least 5 characters.' : '');
      if (valErr) throw Object.assign(new Error(valErr), { status: 400 });

      const nextScope = p.panel_scope ? String(p.panel_scope).toUpperCase() : cur.panel_scope;
      const nextActive = typeof p.is_active === 'boolean'
        ? (cur.id === req.user.id ? true : p.is_active)
        : cur.is_active;
      const nextPwHash = newPwPlain ? hashPassword(newPwPlain) : cur.password_hash;
      const nextPwEnc = newPwPlain ? encryptPassword(newPwPlain) : (cur.password_enc || '');
      const nextPerms = p.permissions && typeof p.permissions === 'object'
        ? resolvePermissions({ role: cur.role, permissions: p.permissions })
        : resolvePermissions(cur);

      const upd = await client.query(
        `UPDATE users
         SET is_active = $1, password_hash = $2, password_enc = $3, name = $4, title = $5, username = $6, panel_scope = $7, permissions = $8::jsonb
         WHERE id = $9
         RETURNING id, username, role, panel_scope, name, title, is_active, permissions, created_at`,
        [nextActive, nextPwHash, nextPwEnc, nextName, nextTitle, nextUsername, nextScope, JSON.stringify(nextPerms), cur.id]
      );

      const oldPerms = resolvePermissions(cur);
      const changedPerms = Object.keys(nextPerms).filter(k => Boolean(nextPerms[k]) !== Boolean(oldPerms[k]));
      const summary = [];
      if (nextName !== cur.name) summary.push(`Name changed to ${nextName}`);
      if (nextTitle !== cur.title) summary.push(`Role title updated to ${nextTitle}`);
      if (nextUsername !== cur.username) summary.push(`Username changed to ${nextUsername}`);
      if (nextScope !== cur.panel_scope) summary.push(`Panel changed to ${nextScope}`);
      if (nextActive !== cur.is_active) summary.push(nextActive ? 'Account Enabled' : 'Account Disabled');
      if (newPwPlain) summary.push('Password changed');
      if (changedPerms.length) summary.push(`${changedPerms.length} permission setting(s) updated`);

      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'USER_UPDATED',
        entity_type: 'User',
        entity_id: cur.id,
        severity: 'CRITICAL',
        before_state: `${cur.name} (${cur.username}) · ${cur.is_active ? 'Active' : 'Disabled'}`,
        after_state: summary.join(' · ') || 'Account settings saved',
        before_json: { id: cur.id, name: cur.name, username: cur.username, title: cur.title, is_active: cur.is_active, permissions: oldPerms },
        after_json: { id: cur.id, name: nextName, username: nextUsername, title: nextTitle, is_active: nextActive, permissions: nextPerms }
      });
      return {
        ...upd.rows[0],
        visible_password: newPwPlain || decryptPassword(cur.password_enc)
      };
    });
    res.json({ user: updated });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists.' });
    next(err);
  }
});

// Notifications API (Both Admin, Operator & SuperAdmin)
erpRouter.get('/notifications', requireAuth, async (req, res, next) => {
  try {
    const r = await query(
      `SELECT * FROM notifications
       WHERE target_roles @> $1::jsonb
       ORDER BY created_at DESC LIMIT 80`,
      [JSON.stringify([req.user.role])]
    );
    res.json({ notifications: r.rows });
  } catch (err) {
    next(err);
  }
});

erpRouter.post('/notifications/:id/read', requireAuth, async (req, res, next) => {
  try {
    await query(
      `UPDATE notifications
       SET read_by = CASE WHEN read_by @> $1::jsonb THEN read_by ELSE read_by || $1::jsonb END
       WHERE id = $2`,
      [JSON.stringify([req.user.id]), req.params.id]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

erpRouter.post('/notifications/read-all', requireAuth, async (req, res, next) => {
  try {
    await query(
      `UPDATE notifications
       SET read_by = CASE WHEN read_by @> $1::jsonb THEN read_by ELSE read_by || $1::jsonb END
       WHERE target_roles @> $2::jsonb`,
      [JSON.stringify([req.user.id]), JSON.stringify([req.user.role])]
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/reports — SQL KPI Aggregates + Query-Param Paginated GST Registers
erpRouter.get('/reports', requireAuth, async (req, res, next) => {
  try {
    if (req.user.role !== 'SUPERADMIN' && req.user.role !== 'ADMIN' && !hasPerm(req.user, 'view_reports')) {
      return res.status(403).json({ error: 'Access denied: reports permission is disabled.' });
    }
    const from = String(req.query.from || '2000-01-01');
    const to = String(req.query.to || '2099-12-31');
    const { page, limit, offset } = parsePageParams(req.query, 12);
    const isAll = req.query.export === 'all' || !req.query.page;
    const rowLimit = isAll ? 250 : limit;
    const rowOffset = isAll ? 0 : offset;

    const [salesSumRes, purSumRes, salesCntRes, purCntRes, hsnCntRes, salesRes, purRes, hsnRes] = await Promise.all([
      query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(subtotal), 0)::numeric AS taxable,
                COALESCE(SUM(total_gst), 0)::numeric AS gst, COALESCE(SUM(total), 0)::numeric AS total
         FROM sales_invoices WHERE status <> 'REVERSED' AND date >= $1 AND date <= $2`,
        [from, to]
      ),
      query(
        `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(subtotal), 0)::numeric AS taxable,
                COALESCE(SUM(total_gst), 0)::numeric AS gst, COALESCE(SUM(total), 0)::numeric AS total
         FROM purchases WHERE date >= $1 AND date <= $2`,
        [from, to]
      ),
      query('SELECT COUNT(*)::int AS c FROM sales_invoices WHERE date >= $1 AND date <= $2', [from, to]),
      query('SELECT COUNT(*)::int AS c FROM purchases WHERE date >= $1 AND date <= $2', [from, to]),
      query(
        `SELECT COUNT(*)::int AS c FROM (
           SELECT s.hsn, s.gst_rate FROM sales_invoice_items s
           JOIN sales_invoices i ON i.id = s.invoice_id
           WHERE i.status = 'POSTED' AND i.date >= $1 AND i.date <= $2
           GROUP BY s.hsn, s.gst_rate
         ) t`,
        [from, to]
      ),
      query(
        `SELECT id, date, party_name, gst_type, subtotal, total_gst, total, paid, status
         FROM sales_invoices
         WHERE date >= $1 AND date <= $2
         ORDER BY date DESC, id DESC LIMIT $3 OFFSET $4`,
        [from, to, rowLimit, rowOffset]
      ),
      query(
        `SELECT id, date, supplier_name, supplier_inv_no, gst_type, subtotal, total_gst, total, paid
         FROM purchases
         WHERE date >= $1 AND date <= $2
         ORDER BY date DESC, id DESC LIMIT $3 OFFSET $4`,
        [from, to, rowLimit, rowOffset]
      ),
      query(
        `SELECT s.hsn, s.gst_rate::numeric AS gst_rate,
                SUM(s.base_qty)::int AS qty_base,
                SUM(s.taxable)::numeric AS taxable,
                SUM(CASE WHEN i.gst_type = 'IGST' THEN 0 ELSE s.gst_amt / 2 END)::numeric AS cgst,
                SUM(CASE WHEN i.gst_type = 'IGST' THEN 0 ELSE s.gst_amt / 2 END)::numeric AS sgst,
                SUM(CASE WHEN i.gst_type = 'IGST' THEN s.gst_amt ELSE 0 END)::numeric AS igst,
                SUM(s.amount)::numeric AS total
         FROM sales_invoice_items s
         JOIN sales_invoices i ON i.id = s.invoice_id
         WHERE i.status = 'POSTED' AND i.date >= $1 AND i.date <= $2
         GROUP BY s.hsn, s.gst_rate
         ORDER BY s.gst_rate ASC, s.hsn ASC
         LIMIT $3 OFFSET $4`,
        [from, to, rowLimit, rowOffset]
      )
    ]);

    const sSum = salesSumRes.rows[0] || {};
    const pSum = purSumRes.rows[0] || {};
    const salesTotalCount = Number(salesCntRes.rows[0]?.c || 0);
    const purTotalCount = Number(purCntRes.rows[0]?.c || 0);
    const hsnTotalCount = Number(hsnCntRes.rows[0]?.c || 0);

    res.json({
      from,
      to,
      summary: {
        salesCount: Number(sSum.cnt || 0),
        salesTaxable: round2(Number(sSum.taxable || 0)),
        salesGst: round2(Number(sSum.gst || 0)),
        salesTotal: round2(Number(sSum.total || 0)),
        salesTotalRows: salesTotalCount,
        purCount: Number(pSum.cnt || 0),
        purTaxable: round2(Number(pSum.taxable || 0)),
        purGst: round2(Number(pSum.gst || 0)),
        purTotal: round2(Number(pSum.total || 0)),
        hsnTotalRows: hsnTotalCount
      },
      pagination: {
        sales: buildPagination(page, rowLimit, salesTotalCount),
        purchase: buildPagination(page, rowLimit, purTotalCount),
        gst: buildPagination(page, rowLimit, hsnTotalCount)
      },
      salesRows: salesRes.rows.map(r => ({
        ...r,
        subtotal: Number(r.subtotal),
        total_gst: Number(r.total_gst),
        total: Number(r.total),
        paid: Number(r.paid)
      })),
      purchaseRows: purRes.rows.map(r => ({
        ...r,
        subtotal: Number(r.subtotal),
        total_gst: Number(r.total_gst),
        total: Number(r.total),
        paid: Number(r.paid)
      })),
      hsnSummary: hsnRes.rows.map(r => ({
        hsn: r.hsn,
        gst_rate: Number(r.gst_rate),
        qty_base: Number(r.qty_base),
        taxable: round2(Number(r.taxable)),
        cgst: round2(Number(r.cgst)),
        sgst: round2(Number(r.sgst)),
        igst: round2(Number(r.igst)),
        total: round2(Number(r.total))
      }))
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/superadmin/oversight — Server-Filtered & Paginated Stealth Activity Logs (SuperAdmin ONLY)
erpRouter.get('/superadmin/oversight', requireAuth, requireRole('SUPERADMIN'), async (req, res, next) => {
  try {
    const { page, limit, offset, search } = parsePageParams(req.query, 15);
    const roleFilter = String(req.query.role || 'ALL').toUpperCase();
    const sevFilter = String(req.query.severity || 'ALL').toUpperCase();

    const where = ["action_type NOT IN ('USER_LOGIN', 'USER_LOGOUT')"];
    const params = [];
    if (roleFilter !== 'ALL') {
      params.push(roleFilter);
      where.push(`actor_role = $${params.length}`);
    }
    if (sevFilter === 'SENSITIVE') {
      where.push("severity IN ('WARN', 'CRITICAL')");
    } else if (sevFilter !== 'ALL') {
      params.push(sevFilter);
      where.push(`severity = $${params.length}`);
    }
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      const pIdx = params.length;
      where.push(`(LOWER(actor_name) LIKE $${pIdx} OR LOWER(action_type) LIKE $${pIdx} OR LOWER(before_state) LIKE $${pIdx} OR LOWER(after_state) LIKE $${pIdx})`);
    }
    const sqlWhere = where.join(' AND ');

    const [cntRes, logsRes, summaryRes] = await Promise.all([
      query(`SELECT COUNT(*)::int AS c FROM audit_logs WHERE ${sqlWhere}`, params),
      query(
        `SELECT * FROM audit_logs WHERE ${sqlWhere} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      query(
        `SELECT actor_id, actor_name, actor_role, COUNT(*)::int AS total_actions,
                COUNT(*) FILTER (WHERE severity IN ('WARN', 'CRITICAL'))::int AS sensitive_edits
         FROM audit_logs
         WHERE action_type NOT IN ('USER_LOGIN', 'USER_LOGOUT')
         GROUP BY actor_id, actor_name, actor_role
         ORDER BY sensitive_edits DESC, total_actions DESC`
      )
    ]);
    res.json({
      logs: logsRes.rows,
      actorSummary: summaryRes.rows,
      pagination: buildPagination(page, limit, cntRes.rows[0]?.c || 0)
    });
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/overview/card/:key', requireAuth, async (req, res, next) => {
  try {
    res.json(await loadOverviewCardDetail(req.user, String(req.params.key || '')));
  } catch (err) {
    next(err);
  }
});

erpRouter.get('/closings/card/:key', requireAuth, async (req, res, next) => {
  try {
    res.json(await loadClosingsCardDetail(req.user, String(req.params.key || '')));
  } catch (err) {
    next(err);
  }
});
