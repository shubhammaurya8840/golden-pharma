import crypto from 'node:crypto';
import express from 'express';
import { nextCounter, query, withTx } from '../db.js';
import {
  requireAuth,
  requirePanel,
  requirePermission,
  sanitizeBatchForUser,
  writeAuditAndNotify
} from '../security.js';
import { hasPerm } from '../permissions.js';
import { loadInventorySlice } from './stateViews.js';
import {
  deductBatchBaseTablets,
  getBatchTotalBase,
  getExpiryStatus,
  getTodayStr,
  round2
} from '../utils/pharmaMath.js';
import {
  cleanText,
  validateBusinessName,
  validateHsn,
  validateMedicineName
} from '../utils/validation.js';

export const inventoryRouter = express.Router();

// Sequential Batch ID Generator (BT-XXXX, zero-padded, collision-free)
async function getMaxSequentialBatchSeed(runner) {
  const maxRes = await runner.query(
    "SELECT COALESCE(MAX((regexp_match(batch_no, '^BT-([0-9]{1,6})$'))[1]::int), 100) AS max_n FROM batches"
  );
  const cntRes = await runner.query("SELECT val FROM doc_counters WHERE shop_id = 'SHOP-1' AND counter_key = 'batch_seq'");
  const dbMax = Number(maxRes.rows[0]?.max_n || 100);
  const cntVal = cntRes.rows[0] ? Number(cntRes.rows[0].val) : 100;
  return Math.max(100, dbMax, cntVal);
}

async function previewSequentialBatchNos(count = 1) {
  const safeCount = Math.min(50, Math.max(1, parseInt(count, 10) || 1));
  const base = await getMaxSequentialBatchSeed({ query });
  const list = [];
  for (let i = 1; i <= safeCount; i++) {
    list.push(`BT-${String(base + i).padStart(4, '0')}`);
  }
  return list;
}

async function nextSequentialBatchNo(client, shopId = 'SHOP-1') {
  const existingMaxRes = await client.query(
    "SELECT COALESCE(MAX((regexp_match(batch_no, '^BT-([0-9]{1,6})$'))[1]::int), 100) AS max_n FROM batches WHERE shop_id = $1",
    [shopId]
  );
  const minBase = Math.max(100, Number(existingMaxRes.rows[0]?.max_n || 100));
  // Ensure counter sits at least at existingMax before incrementing
  await client.query(
    `INSERT INTO doc_counters (shop_id, counter_key, val)
     VALUES ($1, 'batch_seq', $2)
     ON CONFLICT (shop_id, counter_key)
     DO UPDATE SET val = GREATEST(doc_counters.val, $2)`,
    [shopId, minBase]
  );
  for (let attempt = 0; attempt < 15; attempt++) {
    const seqNum = await nextCounter(client, shopId, 'batch_seq', minBase);
    const candidate = `BT-${String(seqNum).padStart(4, '0')}`;
    const dup = await client.query('SELECT 1 FROM batches WHERE shop_id = $1 AND batch_no = $2 LIMIT 1', [shopId, candidate]);
    if (!dup.rows[0]) return candidate;
  }
  return `BT-${await nextCounter(client, shopId, 'batch_seq', minBase)}`;
}

async function ensureCategoryTx(client, rawName) {
  const name = cleanText(rawName || 'General Medicine') || 'General Medicine';
  if (name.length < 2 || name.length > 60) {
    throw Object.assign(new Error('Category must be 2-60 characters.'), { status: 400 });
  }
  const existing = await client.query('SELECT id, name FROM medicine_categories WHERE LOWER(TRIM(name)) = LOWER($1) LIMIT 1', [name]);
  if (existing.rows[0]) {
    await client.query('UPDATE medicine_categories SET is_active = TRUE WHERE id = $1', [existing.rows[0].id]);
    return existing.rows[0].name;
  }
  const id = `CAT-${Date.now().toString().slice(-5)}-${crypto.randomBytes(1).toString('hex')}`;
  await client.query('INSERT INTO medicine_categories (id, name, is_active) VALUES ($1,$2,TRUE) ON CONFLICT (name) DO NOTHING', [id, name]);
  return name;
}

async function ensurePackUnitTx(client, rawUnit) {
  const name = cleanText(rawUnit || 'Tablet') || 'Tablet';
  if (!/^[A-Za-z][A-Za-z0-9\s/-]{1,29}$/.test(name)) {
    throw Object.assign(new Error('Pack Unit must be 2-30 letters (e.g. Tablet, Capsule, Vial).'), { status: 400 });
  }
  const existing = await client.query('SELECT id, name FROM pack_unit_master WHERE LOWER(TRIM(name)) = LOWER($1) LIMIT 1', [name]);
  if (existing.rows[0]) {
    await client.query('UPDATE pack_unit_master SET is_active = TRUE WHERE id = $1', [existing.rows[0].id]);
    return existing.rows[0].name;
  }
  const id = `PKU-${Date.now().toString().slice(-5)}-${crypto.randomBytes(1).toString('hex')}`;
  await client.query('INSERT INTO pack_unit_master (id, name, is_active) VALUES ($1,$2,TRUE) ON CONFLICT (name) DO NOTHING', [id, name]);
  return name;
}

async function ensureRackTx(client, rawCode) {
  const code = String(rawCode || 'RACK-A01').trim().toUpperCase().replace(/\s+/g, '-');
  if (!/^[A-Z0-9-]{2,24}$/.test(code)) {
    throw Object.assign(new Error('Rack ID must be 2-24 characters (letters, numbers, hyphen).'), { status: 400 });
  }
  const existing = await client.query('SELECT id, code FROM rack_master WHERE LOWER(TRIM(code)) = LOWER($1) LIMIT 1', [code]);
  if (existing.rows[0]) {
    await client.query('UPDATE rack_master SET is_active = TRUE WHERE id = $1', [existing.rows[0].id]);
    return existing.rows[0].code;
  }
  const id = `RCK-${Date.now().toString().slice(-5)}-${crypto.randomBytes(1).toString('hex')}`;
  await client.query('INSERT INTO rack_master (id, code, label, is_active) VALUES ($1,$2,$2,TRUE) ON CONFLICT (code) DO NOTHING', [id, code]);
  return code;
}

async function ensureGstSlabTx(client, rawRate) {
  const num = Number(String(rawRate ?? '').replace(/%/g, '').trim());
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw Object.assign(new Error('GST % must be a valid number between 0 and 100.'), { status: 400 });
  }
  const cleanRate = round2(num);
  const existing = await client.query('SELECT rate FROM gst_slabs WHERE rate = $1 LIMIT 1', [cleanRate]);
  if (existing.rows[0]) {
    await client.query('UPDATE gst_slabs SET is_active = TRUE WHERE rate = $1', [cleanRate]);
    return Number(existing.rows[0].rate);
  }
  await client.query('INSERT INTO gst_slabs (rate, label, is_active) VALUES ($1,$2,TRUE) ON CONFLICT (rate) DO NOTHING', [
    cleanRate,
    `${cleanRate}%`
  ]);
  return cleanRate;
}

// GET /api/v1/inventory — Query-param paginated Inventory view (batches, master, quarantine, ledger)
inventoryRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    res.json(await loadInventorySlice(req.user, req.query));
  } catch (err) {
    next(err);
  }
});

// Reusable ACID stock deduction helper shared by Wholesale Sales & future Retail POS Panel
export async function deductStockTx(client, { shopId = 'SHOP-1', channel = 'WHOLESALE', refDoc, user, items }) {
  const results = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const qtyBase = Math.max(0, Math.floor(Number(it.qty_base) || 0));
    if (qtyBase <= 0) {
      throw Object.assign(new Error('Quantity in base units must be greater than zero.'), { status: 400 });
    }

    const rowRes = await client.query(
      `SELECT b.*, m.name AS med_name, m.strips_per_box, m.tabs_per_strip, m.base_unit, m.hsn, m.gst_rate
       FROM batches b
       JOIN medicines m ON m.id = b.medicine_id
       WHERE b.id = $1 AND b.shop_id = $2
       FOR UPDATE OF b`,
      [it.batch_id, shopId]
    );
    const batch = rowRes.rows[0];
    if (!batch) {
      throw Object.assign(new Error(`Batch ${it.batch_id} not found in centralized inventory.`), { status: 404 });
    }
    if (getExpiryStatus(batch.expiry_date).code === 'EXPIRED') {
      throw Object.assign(new Error(`Batch ${batch.batch_no} is EXPIRED and blocked by FEFO lock.`), { status: 400 });
    }

    const medObj = {
      strips_per_box: Number(batch.strips_per_box),
      tabs_per_strip: Number(batch.tabs_per_strip)
    };
    const nextState = deductBatchBaseTablets(batch, medObj, qtyBase);

    await client.query(
      `UPDATE batches
       SET sealed_cartons = $1, open_base_qty = $2, updated_at = NOW()
       WHERE id = $3`,
      [nextState.sealed_cartons, nextState.open_base_qty, batch.id]
    );

    const newBalance = getBatchTotalBase(
      { sealed_cartons: nextState.sealed_cartons, open_base_qty: nextState.open_base_qty },
      medObj
    );
    const slId = `SL-${Date.now()}-${i}-${crypto.randomBytes(2).toString('hex')}`;
    await client.query(
      `INSERT INTO stock_ledger
        (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
       VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10,$11)`,
      [slId, shopId, channel, batch.id, batch.med_name, batch.batch_no, qtyBase, newBalance, refDoc, user.id, getTodayStr()]
    );

    results.push({
      batch,
      medObj,
      qtyBase,
      newBalance,
      nextState
    });
  }
  return results;
}

// Shared helper: creates/updates batch & optionally records real Supplier Purchase + Khata
async function addStockAndOptionalSupplierPurchaseTx(client, {
  user,
  med,
  batchNo,
  expiryDate,
  cartons,
  strips,
  purchaseRatePerStrip,
  ptsPerBase,
  supplierId,
  defaultRefDoc = 'DIRECT-STOCK'
}) {
  const openBase = strips * Number(med.tabs_per_strip);
  const totalAddBase = cartons * Number(med.strips_per_box) * Number(med.tabs_per_strip) + openBase;
  if (totalAddBase <= 0) return null;

  const today = getTodayStr();
  if (!expiryDate) {
    throw Object.assign(new Error('Expiry date is required when adding stock.'), { status: 400 });
  }
  if (expiryDate < today) {
    throw Object.assign(new Error(`Cannot add already-expired stock (${expiryDate}).`), { status: 400 });
  }

  const finalBatchNo =
    batchNo && String(batchNo).trim().toUpperCase() !== 'AUTO'
      ? String(batchNo).trim().toUpperCase()
      : await nextSequentialBatchNo(client, 'SHOP-1');
  const purStrip = round2(Number(purchaseRatePerStrip) || Number(med.ptr_per_strip) * 0.85);
  const costBase = round2(purStrip / Number(med.tabs_per_strip));
  const ptsBase = round2(Number(ptsPerBase) || Number(med.ptr_per_strip) / Number(med.tabs_per_strip));

  const existingRes = await client.query(
    'SELECT * FROM batches WHERE shop_id = $1 AND medicine_id = $2 AND batch_no = $3 FOR UPDATE',
    ['SHOP-1', med.id, finalBatchNo]
  );
  let target = existingRes.rows[0];
  let balanceBase = totalAddBase;

  if (target) {
    const nextCartons = Number(target.sealed_cartons) + cartons;
    const nextOpen = Number(target.open_base_qty) + openBase;
    const upd = await client.query(
      `UPDATE batches
       SET sealed_cartons = $1, open_base_qty = $2, expiry_date = $3,
           purchase_rate_per_strip = $4, cost_per_base = $5, pts_per_base = $6, updated_at = NOW()
       WHERE id = $7
       RETURNING *`,
      [nextCartons, nextOpen, expiryDate, purStrip, costBase, ptsBase, target.id]
    );
    target = upd.rows[0];
    balanceBase = getBatchTotalBase(target, med);
  } else {
    const batId = `BAT-${Date.now().toString().slice(-5)}-${crypto.randomBytes(2).toString('hex')}`;
    const ins = await client.query(
      `INSERT INTO batches (id, shop_id, medicine_id, batch_no, expiry_date, purchase_rate_per_strip, cost_per_base, pts_per_base, sealed_cartons, open_base_qty, carton_barcode)
       VALUES ($1,'SHOP-1',$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [batId, med.id, finalBatchNo, expiryDate, purStrip, costBase, ptsBase, cartons, openBase, `CTN-${finalBatchNo}`]
    );
    target = ins.rows[0];
  }

  let refDoc = defaultRefDoc;
  let supplierName = '';

  if (supplierId) {
    const supRes = await client.query("SELECT * FROM parties WHERE id = $1 AND type = 'Supplier' FOR UPDATE", [supplierId]);
    const sup = supRes.rows[0];
    if (!sup) throw Object.assign(new Error('Selected supplier not found.'), { status: 404 });
    supplierName = sup.name;

    const shopRes = await client.query("SELECT state_code FROM shops WHERE shop_id = 'SHOP-1'");
    const shopStateCode = shopRes.rows[0]?.state_code || '09';
    const isIGST = sup.state_code !== shopStateCode;
    const gstType = isIGST ? 'IGST' : 'CGST+SGST';

    const purNum = await nextCounter(client, 'SHOP-1', 'pur', 52);
    const purId = `PUR-0${purNum}`;
    const totalStrips = cartons * Number(med.strips_per_box) + strips;
    const taxable = round2(totalStrips * purStrip);
    const gstAmt = round2(taxable * (Number(med.gst_rate) / 100));
    const totalAmt = round2(taxable + gstAmt);

    await client.query(
      `INSERT INTO purchases (id, shop_id, date, supplier_id, supplier_name, supplier_inv_no, gst_type, subtotal, total_gst, total, paid, created_by)
       VALUES ($1,'SHOP-1',$2,$3,$4,$5,$6,$7,$8,$9,0,$10)`,
      [purId, today, sup.id, sup.name, `STK-${purId}`, gstType, taxable, gstAmt, totalAmt, user.id]
    );
    await client.query(
      `INSERT INTO purchase_items (purchase_id, medicine_id, medicine_name, batch_no, expiry_date, ordered_strips, received_strips, free_strips, rate_per_strip, gst_rate, taxable, gst_amt, amount)
       VALUES ($1,$2,$3,$4,$5,$6,$6,0,$7,$8,$9,$10,$11)`,
      [purId, med.id, med.name, finalBatchNo, expiryDate, totalStrips, purStrip, med.gst_rate, taxable, gstAmt, totalAmt]
    );
    await client.query(
      `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
       VALUES ($1,'SHOP-1','WHOLESALE',$2,$3,$4,'Purchase Credit Bill',0,$5,'',$6,$7)`,
      [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, sup.id, today, purId, totalAmt, `Added via ${med.name} (${finalBatchNo})`, user.id]
    );
    const sumRes = await client.query(
      'SELECT COALESCE(SUM(debit), 0)::numeric AS deb, COALESCE(SUM(credit), 0)::numeric AS cred FROM party_ledger WHERE party_id = $1',
      [sup.id]
    );
    const newBal = round2(Number(sup.opening_balance) + Number(sumRes.rows[0].cred || 0) - Number(sumRes.rows[0].deb || 0));
    await client.query('UPDATE parties SET current_balance = $1 WHERE id = $2', [newBal, sup.id]);
    refDoc = purId;
  }

  await client.query(
    `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
     VALUES ($1,'SHOP-1','WHOLESALE',$2,$3,$4,$5,0,$6,$7,$8,$9)`,
    [`SL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, target.id, med.name, finalBatchNo, totalAddBase, balanceBase, refDoc, user.id, today]
  );

  return { target, totalAddBase, finalBatchNo, refDoc, supplierName };
}

// GET /api/v1/inventory/masters — All dropdown masters + Suppliers + Next Batch + Medicine Names
inventoryRouter.get('/masters', requireAuth, async (req, res, next) => {
  try {
    const channel = req.user.panel_scope === 'RETAIL' ? 'RETAIL' : 'WHOLESALE';
    const isSuper = req.user.role === 'SUPERADMIN';
    const [cats, packUnits, racks, gsts, hsns, sups, meds, nextBatches] = await Promise.all([
      query('SELECT id, name FROM medicine_categories WHERE is_active = TRUE ORDER BY name ASC'),
      query('SELECT id, name FROM pack_unit_master WHERE is_active = TRUE ORDER BY name ASC'),
      query('SELECT id, code, label FROM rack_master WHERE is_active = TRUE ORDER BY code ASC'),
      query('SELECT rate, label FROM gst_slabs WHERE is_active = TRUE ORDER BY rate ASC'),
      query('SELECT hsn_code, description, gst_rate FROM hsn_master WHERE is_active = TRUE ORDER BY hsn_code ASC'),
      query(
        `SELECT id, name, mobile, state, state_code, gstin, current_balance
         FROM parties
         WHERE shop_id = 'SHOP-1' AND type = 'Supplier' ${isSuper ? '' : 'AND panel_scope = $1'}
         ORDER BY name ASC`,
        isSuper ? [] : [channel]
      ),
      query('SELECT id, name FROM medicines WHERE is_active = TRUE ORDER BY name ASC'),
      previewSequentialBatchNos(1)
    ]);
    res.json({
      categories: cats.rows,
      packUnits: packUnits.rows,
      racks: racks.rows,
      gstSlabs: gsts.rows.map(g => ({ rate: Number(g.rate), label: g.label })),
      hsnCodes: hsns.rows.map(h => ({ ...h, gst_rate: Number(h.gst_rate) })),
      suppliers: sups.rows.map(s => ({ ...s, currentBalance: Number(s.current_balance || 0) })),
      existingMedicines: meds.rows,
      nextBatchNo: nextBatches[0] || 'BT-0101'
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/inventory/next-batches?count=N
inventoryRouter.get('/next-batches', requireAuth, async (req, res, next) => {
  try {
    const batches = await previewSequentialBatchNos(req.query.count || 1);
    res.json({ batches });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/inventory/hsn/:code & GET /api/v1/inventory/hsn?code=... — Auto-lookup GST% from HSN Master
async function handleHsnLookup(req, res, next) {
  try {
    const rawCode = String(req.params.code || req.query.code || '').replace(/\D/g, '').slice(0, 8);
    if (rawCode.length < 4) {
      return res.json({ found: false, hsn_code: rawCode, gst_rate: null, description: '' });
    }
    const exact = await query('SELECT hsn_code, description, gst_rate FROM hsn_master WHERE hsn_code = $1 AND is_active = TRUE LIMIT 1', [rawCode]);
    if (exact.rows[0]) {
      return res.json({
        found: true,
        matchType: 'exact',
        hsn_code: exact.rows[0].hsn_code,
        gst_rate: Number(exact.rows[0].gst_rate),
        description: exact.rows[0].description
      });
    }
    const prefix = await query(
      `SELECT hsn_code, description, gst_rate
       FROM hsn_master
       WHERE is_active = TRUE AND ($1 LIKE hsn_code || '%' OR hsn_code LIKE $2 || '%')
       ORDER BY LENGTH(hsn_code) DESC
       LIMIT 1`,
      [rawCode, rawCode.slice(0, 4)]
    );
    if (prefix.rows[0]) {
      return res.json({
        found: true,
        matchType: 'chapter',
        hsn_code: prefix.rows[0].hsn_code,
        gst_rate: Number(prefix.rows[0].gst_rate),
        description: prefix.rows[0].description
      });
    }
    return res.json({ found: false, hsn_code: rawCode, gst_rate: null, description: '' });
  } catch (err) {
    next(err);
  }
}
inventoryRouter.get('/hsn', requireAuth, handleHsnLookup);
inventoryRouter.get('/hsn/:code', requireAuth, handleHsnLookup);

// GET /api/v1/inventory/racks & POST /api/v1/inventory/racks (Master Table with Duplicate Block)
inventoryRouter.get('/racks', requireAuth, async (req, res, next) => {
  try {
    const r = await query('SELECT id, code, label FROM rack_master WHERE is_active = TRUE ORDER BY code ASC');
    res.json({ racks: r.rows });
  } catch (err) {
    next(err);
  }
});

inventoryRouter.post('/racks', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const code = String(req.body?.code || '').trim().toUpperCase().replace(/\s+/g, '-');
    if (!/^[A-Z0-9-]{2,24}$/.test(code)) {
      return res.status(400).json({ error: 'Rack ID must be 2-24 characters (e.g. RACK-A01).' });
    }
    const dup = await query('SELECT id FROM rack_master WHERE LOWER(TRIM(code)) = LOWER($1) LIMIT 1', [code]);
    if (dup.rows[0]) {
      return res.status(409).json({ error: `Rack ${code} already exists in Rack Master.` });
    }
    const label = cleanText(req.body?.label || code) || code;
    const id = `RCK-${Date.now().toString().slice(-5)}`;
    const ins = await query(
      'INSERT INTO rack_master (id, code, label) VALUES ($1,$2,$3) RETURNING id, code, label',
      [id, code, label]
    );
    res.status(201).json({ rack: ins.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/inventory/racks/:id
inventoryRouter.delete('/racks/:id', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const del = await withTx(async client => {
      const resDel = await client.query('DELETE FROM rack_master WHERE id = $1 RETURNING id, code', [req.params.id]);
      if (!resDel.rows[0]) throw Object.assign(new Error('Rack ID not found.'), { status: 404 });
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'RACK_DELETED',
        entity_type: 'Rack',
        entity_id: resDel.rows[0].id,
        severity: 'INFO',
        before_state: resDel.rows[0].code,
        after_state: 'Deleted',
        before_json: resDel.rows[0]
      });
      return resDel.rows[0];
    });
    res.json({ ok: true, deleted: del });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/inventory/categories
inventoryRouter.get('/categories', requireAuth, async (req, res, next) => {
  try {
    const r = await query('SELECT id, name FROM medicine_categories WHERE is_active = TRUE ORDER BY name ASC');
    res.json({ categories: r.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/inventory/categories (Admin / permitted staff only — case-insensitive duplicate guard)
inventoryRouter.post('/categories', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const name = cleanText(req.body?.name);
    if (!name || name.length < 2) return res.status(400).json({ error: 'Category name is required (min 2 chars).' });
    const dup = await query('SELECT id FROM medicine_categories WHERE LOWER(TRIM(name)) = LOWER($1) LIMIT 1', [name]);
    if (dup.rows[0]) {
      return res.status(409).json({ error: 'Category already exists.' });
    }
    const created = await withTx(async client => {
      const id = `CAT-${Date.now().toString().slice(-5)}`;
      const ins = await client.query(
        'INSERT INTO medicine_categories (id, name, is_active) VALUES ($1,$2,TRUE) ON CONFLICT (name) DO NOTHING RETURNING id, name',
        [id, name]
      );
      if (!ins.rows[0]) {
        throw Object.assign(new Error('Category already exists.'), { status: 409 });
      }
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'CATEGORY_ADDED',
        entity_type: 'Category',
        entity_id: id,
        severity: 'INFO',
        before_state: 'None',
        after_state: name,
        after_json: ins.rows[0]
      });
      return ins.rows[0];
    });
    res.status(201).json({ category: created });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/v1/inventory/categories/:id
inventoryRouter.delete('/categories/:id', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const del = await withTx(async client => {
      const resDel = await client.query('DELETE FROM medicine_categories WHERE id = $1 RETURNING id, name', [req.params.id]);
      if (!resDel.rows[0]) throw Object.assign(new Error('Category not found.'), { status: 404 });
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'CATEGORY_DELETED',
        entity_type: 'Category',
        entity_id: resDel.rows[0].id,
        severity: 'INFO',
        before_state: resDel.rows[0].name,
        after_state: 'Deleted',
        before_json: resDel.rows[0]
      });
      return resDel.rows[0];
    });
    res.json({ ok: true, deleted: del });
  } catch (err) {
    next(err);
  }
});

// GET / POST / DELETE /api/v1/inventory/pack-units
inventoryRouter.get('/pack-units', requireAuth, async (req, res, next) => {
  try {
    const r = await query('SELECT id, name FROM pack_unit_master WHERE is_active = TRUE ORDER BY name ASC');
    res.json({ packUnits: r.rows });
  } catch (err) {
    next(err);
  }
});

inventoryRouter.post('/pack-units', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const name = cleanText(req.body?.name);
    if (!/^[A-Za-z][A-Za-z0-9\s/-]{1,29}$/.test(name)) {
      return res.status(400).json({ error: 'Pack Unit must be 2-30 letters (e.g. Tablet, Capsule, Vial).' });
    }
    const dup = await query('SELECT id FROM pack_unit_master WHERE LOWER(TRIM(name)) = LOWER($1) LIMIT 1', [name]);
    if (dup.rows[0]) {
      return res.status(409).json({ error: `Pack Unit "${name}" already exists.` });
    }
    const created = await withTx(async client => {
      const id = `PKU-${Date.now().toString().slice(-5)}-${crypto.randomBytes(1).toString('hex')}`;
      const ins = await client.query(
        'INSERT INTO pack_unit_master (id, name, is_active) VALUES ($1,$2,TRUE) RETURNING id, name',
        [id, name]
      );
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'PACK_UNIT_ADDED',
        entity_type: 'PackUnit',
        entity_id: id,
        severity: 'INFO',
        before_state: 'None',
        after_state: name,
        after_json: ins.rows[0]
      });
      return ins.rows[0];
    });
    res.status(201).json({ packUnit: created });
  } catch (err) {
    next(err);
  }
});

inventoryRouter.delete('/pack-units/:id', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const del = await withTx(async client => {
      const resDel = await client.query('DELETE FROM pack_unit_master WHERE id = $1 RETURNING id, name', [req.params.id]);
      if (!resDel.rows[0]) throw Object.assign(new Error('Pack Unit not found.'), { status: 404 });
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'PACK_UNIT_DELETED',
        entity_type: 'PackUnit',
        entity_id: resDel.rows[0].id,
        severity: 'INFO',
        before_state: resDel.rows[0].name,
        after_state: 'Deleted',
        before_json: resDel.rows[0]
      });
      return resDel.rows[0];
    });
    res.json({ ok: true, deleted: del });
  } catch (err) {
    next(err);
  }
});

// GET / POST / DELETE /api/v1/inventory/gst-slabs
inventoryRouter.get('/gst-slabs', requireAuth, async (req, res, next) => {
  try {
    const r = await query('SELECT rate, label FROM gst_slabs WHERE is_active = TRUE ORDER BY rate ASC');
    res.json({ gstSlabs: r.rows.map(g => ({ rate: Number(g.rate), label: g.label })) });
  } catch (err) {
    next(err);
  }
});

inventoryRouter.post('/gst-slabs', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const num = Number(String(req.body?.rate ?? '').replace(/%/g, '').trim());
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      return res.status(400).json({ error: 'GST % must be a valid number between 0 and 100.' });
    }
    const cleanRate = round2(num);
    const dup = await query('SELECT rate FROM gst_slabs WHERE rate = $1 LIMIT 1', [cleanRate]);
    if (dup.rows[0]) {
      return res.status(409).json({ error: `GST ${cleanRate}% already exists.` });
    }
    const label = cleanText(req.body?.label || '') || `${cleanRate}%`;
    const created = await withTx(async client => {
      const ins = await client.query(
        'INSERT INTO gst_slabs (rate, label, is_active) VALUES ($1,$2,TRUE) RETURNING rate, label',
        [cleanRate, label]
      );
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'GST_SLAB_ADDED',
        entity_type: 'GstSlab',
        entity_id: String(cleanRate),
        severity: 'INFO',
        before_state: 'None',
        after_state: label,
        after_json: ins.rows[0]
      });
      return { rate: Number(ins.rows[0].rate), label: ins.rows[0].label };
    });
    res.status(201).json({ gstSlab: created });
  } catch (err) {
    next(err);
  }
});

inventoryRouter.delete('/gst-slabs/:rate', requireAuth, requirePermission('edit_inventory'), async (req, res, next) => {
  try {
    const num = Number(String(req.params.rate || '').replace(/%/g, '').trim());
    if (!Number.isFinite(num)) return res.status(400).json({ error: 'Invalid GST rate.' });
    const cleanRate = round2(num);
    const del = await withTx(async client => {
      const resDel = await client.query('DELETE FROM gst_slabs WHERE rate = $1 RETURNING rate, label', [cleanRate]);
      if (!resDel.rows[0]) throw Object.assign(new Error(`GST ${cleanRate}% not found.`), { status: 404 });
      await writeAuditAndNotify(client, {
        user: req.user,
        action_type: 'GST_SLAB_DELETED',
        entity_type: 'GstSlab',
        entity_id: String(cleanRate),
        severity: 'INFO',
        before_state: resDel.rows[0].label,
        after_state: 'Deleted',
        before_json: resDel.rows[0]
      });
      return { rate: Number(resDel.rows[0].rate), label: resDel.rows[0].label };
    });
    res.json({ ok: true, deleted: del });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/inventory/catalog — Centralized catalog for both Wholesale & Retail panels (isolated cost fields)
inventoryRouter.get('/catalog', requireAuth, async (req, res, next) => {
  try {
    const [cats, meds, batches] = await Promise.all([
      query('SELECT id, name FROM medicine_categories WHERE is_active = TRUE ORDER BY name ASC'),
      query('SELECT * FROM medicines WHERE is_active = TRUE ORDER BY name ASC'),
      query('SELECT b.* FROM batches b JOIN medicines m ON m.id = b.medicine_id WHERE m.is_active = TRUE ORDER BY b.expiry_date ASC')
    ]);
    res.json({
      categories: cats.rows,
      medicines: meds.rows.map(m => ({
        ...m,
        gst_rate: Number(m.gst_rate),
        mrp_per_strip: Number(m.mrp_per_strip),
        ptr_per_strip: Number(m.ptr_per_strip)
      })),
      batches: batches.rows.map(b => sanitizeBatchForUser(b, req.user))
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/inventory/batches — Centralized batch stock endpoint with optional filters
inventoryRouter.get('/batches', requireAuth, async (req, res, next) => {
  try {
    const { shop_id = 'SHOP-1', medicine_id, only_valid } = req.query;
    const params = [shop_id];
    let sql = 'SELECT b.* FROM batches b JOIN medicines m ON m.id = b.medicine_id WHERE b.shop_id = $1 AND m.is_active = TRUE';
    if (medicine_id) {
      params.push(medicine_id);
      sql += ` AND b.medicine_id = $${params.length}`;
    }
    sql += ' ORDER BY b.expiry_date ASC';
    const r = await query(sql, params);
    let rows = r.rows.map(b => sanitizeBatchForUser(b, req.user));
    if (only_valid === 'true') {
      rows = rows.filter(b => getExpiryStatus(b.expiry_date).code !== 'EXPIRED' && (b.sealed_cartons > 0 || b.open_base_qty > 0));
    }
    res.json({ batches: rows });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/inventory/medicines/:id/detail — On-demand 360° medicine history (no bulk upfront load)
inventoryRouter.get('/medicines/:id/detail', requireAuth, async (req, res, next) => {
  try {
    const user = req.user;
    const medRes = await query('SELECT * FROM medicines WHERE id = $1', [req.params.id]);
    const med = medRes.rows[0];
    if (!med) return res.status(404).json({ error: 'Medicine not found.' });

    const isSuper = user.role === 'SUPERADMIN';
    const isAdminOrSuper = user.role === 'ADMIN' || isSuper;
    const canSeePurchases = isSuper || isAdminOrSuper || hasPerm(user, 'create_purchase') || hasPerm(user, 'view_purchase_cost');

    const [batchRes, purRes, saleRes, ledgerRes] = await Promise.all([
      query("SELECT * FROM batches WHERE shop_id = 'SHOP-1' AND medicine_id = $1 ORDER BY created_at DESC, expiry_date ASC", [med.id]),
      canSeePurchases
        ? query(
            `SELECT p.date, p.id, p.supplier_name AS supplier, pi.batch_no,
                    pi.received_strips AS rec, pi.free_strips AS free, pi.rate_per_strip AS rate, pi.amount
             FROM purchase_items pi
             JOIN purchases p ON p.id = pi.purchase_id
             WHERE p.shop_id = 'SHOP-1' AND (pi.medicine_id = $1 OR pi.medicine_name = $2)
             ORDER BY p.date DESC, p.created_at DESC LIMIT 50`,
            [med.id, med.name]
          )
        : Promise.resolve({ rows: [] }),
      query(
        `SELECT i.date, i.id, i.party_name AS customer, si.batch_no,
                si.base_qty, si.rate_per_base, si.amount
         FROM sales_invoice_items si
         JOIN sales_invoices i ON i.id = si.invoice_id
         WHERE i.shop_id = 'SHOP-1' AND i.status <> 'REVERSED' AND (si.medicine_id = $1 OR si.medicine_name = $2)
         ORDER BY i.date DESC, i.created_at DESC LIMIT 50`,
        [med.id, med.name]
      ),
      query(
        `SELECT sl.* FROM stock_ledger sl
         WHERE sl.shop_id = 'SHOP-1'
           AND (sl.medicine_name = $1 OR sl.batch_id IN (SELECT id FROM batches WHERE medicine_id = $2))
         ORDER BY sl.created_at DESC LIMIT 25`,
        [med.name, med.id]
      )
    ]);

    const directSumRes = await query(
      `SELECT COALESCE(SUM(sl.qty_in_base), 0)::int AS direct_base
       FROM stock_ledger sl
       WHERE sl.shop_id = 'SHOP-1'
         AND (sl.medicine_name = $1 OR sl.batch_id IN (SELECT id FROM batches WHERE medicine_id = $2))
         AND (sl.ref_doc IN ('DIRECT-STOCK', 'BATCH-STOCK') OR sl.ref_doc LIKE 'OPENING%')
         AND sl.qty_in_base > 0`,
      [med.name, med.id]
    );

    res.json({
      medicine: {
        ...med,
        gst_rate: Number(med.gst_rate),
        mrp_per_strip: Number(med.mrp_per_strip),
        ptr_per_strip: Number(med.ptr_per_strip)
      },
      batches: batchRes.rows.map(b => sanitizeBatchForUser(b, user)),
      purchaseHistory: purRes.rows.map(r => ({ ...r, rate: Number(r.rate), amount: Number(r.amount) })),
      salesHistory: saleRes.rows.map(r => ({ ...r, rate_per_base: Number(r.rate_per_base), amount: Number(r.amount) })),
      recentLedger: ledgerRes.rows,
      directInBase: Number(directSumRes.rows[0]?.direct_base || 0)
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/inventory/medicines (Admin / permitted Wholesale staff only)
inventoryRouter.post(
  '/medicines',
  requireAuth,
  requirePermission('edit_inventory'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const p = req.body || {};
      const name = cleanText(p.name);
      const brand = cleanText(p.brand);
      const hsn = String(p.hsn || '30049099').trim();
      const valErr =
        validateMedicineName(name) ||
        validateBusinessName(brand, 'Brand / Manufacturer') ||
        validateHsn(hsn);
      if (valErr) return res.status(400).json({ error: valErr });
      const mrp = Number(p.mrp_per_strip ?? 0);
      const ptr = Number(p.ptr_per_strip ?? 0);
      if (!Number.isFinite(mrp) || mrp < 0 || !Number.isFinite(ptr) || ptr < 0) {
        return res.status(400).json({ error: 'MRP and PTR must be valid non-negative numbers.' });
      }

      const med = await withTx(async client => {
        const dupMed = await client.query('SELECT id, name FROM medicines WHERE LOWER(TRIM(name)) = LOWER($1) AND is_active = TRUE LIMIT 1', [name]);
        if (dupMed.rows[0]) {
          throw Object.assign(new Error(`Medicine "${dupMed.rows[0].name}" already exists in Inventory Master.`), { status: 409 });
        }
        const cat = await ensureCategoryTx(client, p.category);
        const unit = await ensurePackUnitTx(client, p.base_unit);
        const rack = await ensureRackTx(client, p.rack_id);
        const gstRate = await ensureGstSlabTx(client, p.gst_rate ?? 12);
        const id = `MED-${Date.now().toString().slice(-5)}-${crypto.randomBytes(1).toString('hex')}`;
        const ins = await client.query(
          `INSERT INTO medicines (id, name, brand, category, base_unit, tabs_per_strip, strips_per_box, rack_id, hsn, gst_rate, barcode, mrp_per_strip, ptr_per_strip, min_base_qty)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
           RETURNING *`,
          [
            id,
            name,
            brand,
            cat,
            unit,
            Math.max(1, Number(p.tabs_per_strip) || 10),
            Math.max(1, Number(p.strips_per_box) || 10),
            rack,
            hsn,
            gstRate,
            String(p.barcode || `GP-${Math.floor(1000 + Math.random() * 9000)}`).trim(),
            round2(mrp),
            round2(ptr),
            Math.max(0, Number(p.min_base_qty) || 0)
          ]
        );
        const row = ins.rows[0];

        const addCartons = Math.max(0, Math.floor(Number(p.cartons ?? p.opening_cartons) || 0));
        const addStrips = Math.max(0, Math.floor(Number(p.strips ?? p.opening_strips) || 0));
        const stockInfo = await addStockAndOptionalSupplierPurchaseTx(client, {
          user: req.user,
          med: row,
          batchNo: p.batch_no || p.opening_batch_no,
          expiryDate: String(p.expiry_date || '').trim(),
          cartons: addCartons,
          strips: addStrips,
          purchaseRatePerStrip: p.purchase_rate_per_strip,
          ptsPerBase: p.pts_per_base,
          supplierId: String(p.supplier_id || '').trim(),
          defaultRefDoc: 'BATCH-STOCK'
        });
        const totalAddedBase = stockInfo?.totalAddBase || 0;
        const totalAddedStrips = round2(totalAddedBase / Math.max(1, Number(row.tabs_per_strip) || 1));

        await writeAuditAndNotify(client, {
          user: req.user,
          action_type: 'MEDICINE_ADDED',
          entity_type: 'Medicine',
          entity_id: row.id,
          severity: 'WARN',
          before_state: 'New Medicine',
          after_state: `${row.name} (PTR ₹${row.ptr_per_strip}${totalAddedStrips > 0 ? `, +${totalAddedStrips} Strips${stockInfo.supplierName ? ` · ${stockInfo.supplierName}` : ''}` : ''})`,
          after_json: { ...row, added_strips: totalAddedStrips, ref_doc: stockInfo?.refDoc || '' }
        });
        return row;
      });
      res.status(201).json({ medicine: med });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/inventory/intake — Single Atomic Supplier + Multiple Medicines + Sequential Auto-Batch Intake
inventoryRouter.post(
  '/intake',
  requireAuth,
  requirePermission('edit_inventory'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const p = req.body || {};
      const supplierId = String(p.supplier_id || '').trim();
      const rawItems = Array.isArray(p.items) ? p.items : [];
      if (!supplierId) {
        return res.status(400).json({ error: 'Supplier selection is mandatory.' });
      }
      if (rawItems.length === 0) {
        return res.status(400).json({ error: 'Add at least one medicine entry.' });
      }

      const today = getTodayStr();
      const invDate = String(p.date || today).trim() || today;
      const seenNames = new Set();

      for (let i = 0; i < rawItems.length; i++) {
        const it = rawItems[i];
        const rowLabel = `Medicine #${i + 1}`;
        const name = cleanText(it.name);
        const brand = cleanText(it.brand);
        const hsn = String(it.hsn || '').trim();
        const err =
          validateMedicineName(name) ||
          validateBusinessName(brand, `${rowLabel} Brand`) ||
          validateHsn(hsn);
        if (err) return res.status(400).json({ error: `${rowLabel}: ${err}` });

        const norm = name.toLowerCase();
        if (seenNames.has(norm)) {
          return res.status(409).json({ error: `Duplicate medicine "${name}" in form. Each row must be unique.` });
        }
        seenNames.add(norm);

        const mrp = Number(it.mrp_per_strip ?? 0);
        const ptr = Number(it.ptr_per_strip ?? 0);
        const purRate = Number(it.purchase_rate_per_strip ?? round2(ptr * 0.85));
        if (!Number.isFinite(mrp) || mrp < 0 || !Number.isFinite(ptr) || ptr < 0 || !Number.isFinite(purRate) || purRate < 0) {
          return res.status(400).json({ error: `${rowLabel}: MRP, PTR, and Purchase Rate must be valid non-negative numbers.` });
        }
        const cartons = Math.max(0, Math.floor(Number(it.cartons) || 0));
        const strips = Math.max(0, Math.floor(Number(it.strips) || 0));
        if (cartons === 0 && strips === 0) {
          return res.status(400).json({ error: `${rowLabel}: Enter Cartons or Strips greater than 0.` });
        }
        const expDate = String(it.expiry_date || '').trim();
        if (!expDate || expDate < today) {
          return res.status(400).json({ error: `${rowLabel}: Valid future expiry date is required.` });
        }
      }

      const out = await withTx(async client => {
        const supRes = await client.query("SELECT * FROM parties WHERE id = $1 AND type = 'Supplier' FOR UPDATE", [supplierId]);
        const sup = supRes.rows[0];
        if (!sup) throw Object.assign(new Error('Selected supplier not found.'), { status: 404 });

        const shopRes = await client.query("SELECT state_code FROM shops WHERE shop_id = 'SHOP-1'");
        const shopStateCode = shopRes.rows[0]?.state_code || '09';
        const gstType = sup.state_code !== shopStateCode ? 'IGST' : 'CGST+SGST';

        const purNum = await nextCounter(client, 'SHOP-1', 'pur', 52);
        const purId = `PUR-0${purNum}`;
        const supInvNo = String(p.supplier_inv_no || '').trim() || `STK-${purId}`;

        let subtotal = 0;
        let totalGst = 0;
        const createdRows = [];

        for (let i = 0; i < rawItems.length; i++) {
          const it = rawItems[i];
          const name = cleanText(it.name);
          const existingMed = await client.query(
            'SELECT id, name FROM medicines WHERE LOWER(TRIM(name)) = LOWER($1) AND is_active = TRUE LIMIT 1',
            [name]
          );
          if (existingMed.rows[0]) {
            throw Object.assign(
              new Error(`Medicine "${existingMed.rows[0].name}" already exists in Inventory Master. Duplicate cannot be added.`),
              { status: 409 }
            );
          }

          const category = await ensureCategoryTx(client, it.category);
          const baseUnit = await ensurePackUnitTx(client, it.base_unit);
          const rackId = await ensureRackTx(client, it.rack_id);
          const gstRate = await ensureGstSlabTx(client, it.gst_rate ?? 12);
          const tps = Math.max(1, Math.floor(Number(it.tabs_per_strip) || 10));
          const spb = Math.max(1, Math.floor(Number(it.strips_per_box) || 10));
          const mrp = round2(Number(it.mrp_per_strip) || 0);
          const ptr = round2(Number(it.ptr_per_strip) || 0);
          const purRate = round2(Number(it.purchase_rate_per_strip ?? ptr * 0.85));
          const minStrips = Math.max(0, Math.floor(Number(it.min_strips) || 30));
          const cartons = Math.max(0, Math.floor(Number(it.cartons) || 0));
          const strips = Math.max(0, Math.floor(Number(it.strips) || 0));
          const expiryDate = String(it.expiry_date).trim();

          const medId = `MED-${Date.now().toString().slice(-5)}-${i}-${crypto.randomBytes(1).toString('hex')}`;
          const barcode = String(it.barcode || `GP-${Date.now().toString().slice(-4)}${i}`).trim();

          const medIns = await client.query(
            `INSERT INTO medicines (id, name, brand, category, base_unit, tabs_per_strip, strips_per_box, rack_id, hsn, gst_rate, barcode, mrp_per_strip, ptr_per_strip, min_base_qty)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             RETURNING *`,
            [medId, name, cleanText(it.brand), category, baseUnit, tps, spb, rackId, String(it.hsn).trim(), gstRate, barcode, mrp, ptr, minStrips * tps]
          );
          const med = medIns.rows[0];

          const batchNo = await nextSequentialBatchNo(client, 'SHOP-1');
          const openBase = strips * tps;
          const totalAddBase = (cartons * spb * tps) + openBase;
          const totalStrips = (cartons * spb) + strips;
          const costBase = round2(purRate / tps);
          const ptsBase = round2(ptr / tps);
          const batId = `BAT-${Date.now().toString().slice(-5)}-${i}-${crypto.randomBytes(1).toString('hex')}`;

          const batIns = await client.query(
            `INSERT INTO batches (id, shop_id, medicine_id, batch_no, expiry_date, purchase_rate_per_strip, cost_per_base, pts_per_base, sealed_cartons, open_base_qty, carton_barcode)
             VALUES ($1,'SHOP-1',$2,$3,$4,$5,$6,$7,$8,$9,$10)
             RETURNING *`,
            [batId, med.id, batchNo, expiryDate, purRate, costBase, ptsBase, cartons, openBase, `CTN-${batchNo}`]
          );

          const taxable = round2(totalStrips * purRate);
          const gstAmt = round2(taxable * (gstRate / 100));
          const lineAmt = round2(taxable + gstAmt);
          subtotal = round2(subtotal + taxable);
          totalGst = round2(totalGst + gstAmt);

          createdRows.push({
            medicine_id: med.id,
            name: med.name,
            rack_id: rackId,
            category,
            hsn: med.hsn,
            gst_rate: gstRate,
            batch_id: batIns.rows[0].id,
            batch_no: batchNo,
            expiry_date: expiryDate,
            cartons,
            strips,
            total_strips: totalStrips,
            purchase_rate_per_strip: purRate,
            taxable,
            gst_amt: gstAmt,
            amount: lineAmt
          });
        }

        const totalBill = round2(subtotal + totalGst);
        await client.query(
          `INSERT INTO purchases (id, shop_id, date, supplier_id, supplier_name, supplier_inv_no, gst_type, subtotal, total_gst, total, paid, created_by)
           VALUES ($1,'SHOP-1',$2,$3,$4,$5,$6,$7,$8,$9,0,$10)`,
          [purId, invDate, sup.id, sup.name, supInvNo, gstType, subtotal, totalGst, totalBill, req.user.id]
        );

        for (let i = 0; i < createdRows.length; i++) {
          const cr = createdRows[i];
          await client.query(
            `INSERT INTO purchase_items (purchase_id, medicine_id, medicine_name, batch_no, expiry_date, ordered_strips, received_strips, free_strips, rate_per_strip, gst_rate, taxable, gst_amt, amount)
             VALUES ($1,$2,$3,$4,$5,$6,$6,0,$7,$8,$9,$10,$11)`,
            [purId, cr.medicine_id, cr.name, cr.batch_no, cr.expiry_date, cr.total_strips, cr.purchase_rate_per_strip, cr.gst_rate, cr.taxable, cr.gst_amt, cr.amount]
          );
          const medRef = rawItems[i];
          const tps = Math.max(1, Math.floor(Number(medRef.tabs_per_strip) || 10));
          const totalBase = cr.total_strips * tps;
          await client.query(
            `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
             VALUES ($1,'SHOP-1','WHOLESALE',$2,$3,$4,$5,0,$5,$6,$7,$8)`,
            [`SL-${Date.now()}-${i}-${crypto.randomBytes(2).toString('hex')}`, cr.batch_id, cr.name, cr.batch_no, totalBase, purId, req.user.id, invDate]
          );
        }

        await client.query(
          `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
           VALUES ($1,'SHOP-1','WHOLESALE',$2,$3,$4,'Purchase Credit Bill',0,$5,'',$6,$7)`,
          [`PL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, sup.id, invDate, purId, totalBill, `Added ${createdRows.length} medicine(s)`, req.user.id]
        );
        const sumRes = await client.query(
          'SELECT COALESCE(SUM(debit), 0)::numeric AS deb, COALESCE(SUM(credit), 0)::numeric AS cred FROM party_ledger WHERE party_id = $1',
          [sup.id]
        );
        const newBal = round2(Number(sup.opening_balance) + Number(sumRes.rows[0].cred || 0) - Number(sumRes.rows[0].deb || 0));
        await client.query('UPDATE parties SET current_balance = $1 WHERE id = $2', [newBal, sup.id]);

        await writeAuditAndNotify(client, {
          user: req.user,
          action_type: 'MEDICINE_ADDED',
          entity_type: 'Purchase',
          entity_id: purId,
          severity: 'WARN',
          before_state: 'Supplier Medicine Intake',
          after_state: `${sup.name} · ${createdRows.length} medicine(s) (${createdRows.map(c => `${c.name} [${c.batch_no}]`).join(', ')})`,
          after_json: { purchase_id: purId, supplier_id: sup.id, supplier_name: sup.name, total: totalBill, items: createdRows }
        });

        return { purchaseId: purId, supplierName: sup.name, total: totalBill, items: createdRows };
      });

      res.status(201).json({ ok: true, ...out });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/inventory/batches — Auto-Sequential Batch & Expiry Stock Entry on Existing Medicine
inventoryRouter.post(
  '/batches',
  requireAuth,
  requirePermission('edit_inventory'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const p = req.body || {};
      const medId = String(p.medicine_id || '').trim();
      const rawBatchNo = String(p.batch_no || '').trim().toUpperCase();
      const expiryDate = String(p.expiry_date || '').trim();
      const addCartons = Math.max(0, Math.floor(Number(p.cartons ?? p.sealed_cartons) || 0));
      const addStrips = Math.max(0, Math.floor(Number(p.strips ?? p.open_strips) || 0));

      if (!medId || !expiryDate || (addCartons === 0 && addStrips === 0)) {
        return res.status(400).json({ error: 'Medicine, expiry date, and positive cartons/strips are required.' });
      }

      const batch = await withTx(async client => {
        const medRes = await client.query('SELECT * FROM medicines WHERE id = $1 AND is_active = TRUE', [medId]);
        const med = medRes.rows[0];
        if (!med) throw Object.assign(new Error('Medicine not found.'), { status: 404 });

        const stockInfo = await addStockAndOptionalSupplierPurchaseTx(client, {
          user: req.user,
          med,
          batchNo: rawBatchNo || 'AUTO',
          expiryDate,
          cartons: addCartons,
          strips: addStrips,
          purchaseRatePerStrip: p.purchase_rate_per_strip,
          ptsPerBase: p.pts_per_base,
          supplierId: String(p.supplier_id || '').trim(),
          defaultRefDoc: 'BATCH-STOCK'
        });
        const addedStrips = round2(stockInfo.totalAddBase / Math.max(1, Number(med.tabs_per_strip) || 1));

        await writeAuditAndNotify(client, {
          user: req.user,
          action_type: 'BATCH_STOCK_ADDED',
          entity_type: 'Batch',
          entity_id: stockInfo.target.id,
          severity: 'WARN',
          before_state: `${med.name} (${stockInfo.finalBatchNo})`,
          after_state: `+${addedStrips} Strips added (Exp ${expiryDate}${stockInfo.supplierName ? ` · ${stockInfo.supplierName}` : ''})`,
          after_json: {
            batch_id: stockInfo.target.id,
            medicine: med.name,
            batch_no: stockInfo.finalBatchNo,
            expiry_date: expiryDate,
            added_strips: addedStrips,
            ref_doc: stockInfo.refDoc
          }
        });

        return sanitizeBatchForUser(stockInfo.target, req.user);
      });

      res.status(201).json({ batch });
    } catch (err) {
      next(err);
    }
  }
);

// PUT /api/v1/inventory/medicines/:id (tracks Before/After diff silently for SuperAdmin)
inventoryRouter.put(
  '/medicines/:id',
  requireAuth,
  requirePermission('edit_inventory'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const p = req.body || {};
      const med = await withTx(async client => {
        const curRes = await client.query('SELECT * FROM medicines WHERE id = $1 AND is_active = TRUE FOR UPDATE', [req.params.id]);
        const cur = curRes.rows[0];
        if (!cur) throw Object.assign(new Error('Medicine not found.'), { status: 404 });

        const nextName = p.name !== undefined ? cleanText(p.name) : cur.name;
        const nextBrand = p.brand !== undefined ? cleanText(p.brand) : cur.brand;
        const nextHsn = p.hsn !== undefined ? String(p.hsn).trim() : cur.hsn;
        const valErr =
          validateMedicineName(nextName) ||
          validateBusinessName(nextBrand, 'Brand / Manufacturer') ||
          validateHsn(nextHsn);
        if (valErr) throw Object.assign(new Error(valErr), { status: 400 });

        const dupMed = await client.query(
          'SELECT id, name FROM medicines WHERE LOWER(TRIM(name)) = LOWER($1) AND id <> $2 AND is_active = TRUE LIMIT 1',
          [nextName, cur.id]
        );
        if (dupMed.rows[0]) {
          throw Object.assign(new Error(`Medicine "${dupMed.rows[0].name}" already exists in Master.`), { status: 409 });
        }
        const cat = await ensureCategoryTx(client, p.category || cur.category);
        const unit = await ensurePackUnitTx(client, p.base_unit || cur.base_unit);
        const rack = await ensureRackTx(client, p.rack_id || cur.rack_id);
        const gstRate = await ensureGstSlabTx(client, p.gst_rate ?? cur.gst_rate);

        const upd = await client.query(
          `UPDATE medicines
           SET name=$1, brand=$2, category=$3, base_unit=$4, tabs_per_strip=$5, strips_per_box=$6,
               rack_id=$7, hsn=$8, gst_rate=$9, barcode=$10, mrp_per_strip=$11, ptr_per_strip=$12,
               min_base_qty=$13, updated_at=NOW()
           WHERE id=$14
           RETURNING *`,
          [
            nextName,
            nextBrand,
            cat,
            unit,
            Math.max(1, Number(p.tabs_per_strip) || cur.tabs_per_strip),
            Math.max(1, Number(p.strips_per_box) || cur.strips_per_box),
            rack,
            nextHsn,
            gstRate,
            String(p.barcode ?? cur.barcode).trim(),
            round2(Number(p.mrp_per_strip ?? cur.mrp_per_strip)),
            round2(Number(p.ptr_per_strip ?? cur.ptr_per_strip)),
            Math.max(0, Number(p.min_base_qty ?? cur.min_base_qty)),
            cur.id
          ]
        );
        const after = upd.rows[0];
        await writeAuditAndNotify(client, {
          user: req.user,
          action_type: 'MEDICINE_UPDATED',
          entity_type: 'Medicine',
          entity_id: after.id,
          severity: 'WARN',
          before_state: `${cur.name} (PTR ₹${cur.ptr_per_strip}, Rack ${cur.rack_id})`,
          after_state: `${after.name} (PTR ₹${after.ptr_per_strip}, Rack ${after.rack_id})`,
          before_json: cur,
          after_json: after
        });
        return after;
      });
      res.json({ medicine: med });
    } catch (err) {
      next(err);
    }
  }
);

// DELETE /api/v1/inventory/medicines/:id — Delete medicine (hard if unreferenced, archive safely if referenced by bills)
inventoryRouter.delete(
  '/medicines/:id',
  requireAuth,
  requirePermission('edit_inventory'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const result = await withTx(async client => {
        const curRes = await client.query('SELECT * FROM medicines WHERE id = $1 AND is_active = TRUE FOR UPDATE', [req.params.id]);
        const cur = curRes.rows[0];
        if (!cur) throw Object.assign(new Error('Medicine not found.'), { status: 404 });

        const refCheck = await client.query(
          `SELECT
             (SELECT COUNT(*)::int FROM sales_invoice_items WHERE medicine_id = $1) AS sales_cnt,
             (SELECT COUNT(*)::int FROM purchase_items WHERE medicine_id = $1) AS pur_cnt,
             (SELECT COUNT(*)::int FROM stock_ledger WHERE batch_id IN (SELECT id FROM batches WHERE medicine_id = $1)) AS led_cnt`,
          [cur.id]
        );
        const { sales_cnt, pur_cnt, led_cnt } = refCheck.rows[0];
        const hasRefs = Number(sales_cnt) > 0 || Number(pur_cnt) > 0 || Number(led_cnt) > 0;

        if (!hasRefs) {
          await client.query('DELETE FROM batches WHERE medicine_id = $1', [cur.id]);
          await client.query('DELETE FROM medicines WHERE id = $1', [cur.id]);
        } else {
          await client.query('UPDATE batches SET sealed_cartons = 0, open_base_qty = 0, updated_at = NOW() WHERE medicine_id = $1', [cur.id]);
          await client.query('UPDATE medicines SET is_active = FALSE, updated_at = NOW() WHERE id = $1', [cur.id]);
        }

        await writeAuditAndNotify(client, {
          user: req.user,
          action_type: 'MEDICINE_DELETED',
          entity_type: 'Medicine',
          entity_id: cur.id,
          severity: 'CRITICAL',
          before_state: `${cur.name} (${cur.brand}, Rack ${cur.rack_id})`,
          after_state: 'Deleted from active Inventory Master',
          before_json: cur,
          after_json: { id: cur.id, deleted: true, mode: hasRefs ? 'archived' : 'removed' }
        });

        return { id: cur.id, name: cur.name, mode: hasRefs ? 'archived' : 'removed' };
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/inventory/medicines/batch (CSV Auto-Add)
inventoryRouter.post(
  '/medicines/batch',
  requireAuth,
  requirePermission('edit_inventory'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      const list = Array.isArray(req.body?.medicines) ? req.body.medicines : [];
      if (list.length === 0) return res.json({ medicines: [] });
      const created = await withTx(async client => {
        const out = [];
        for (const p of list) {
          const id = p.id || `MED-${Date.now().toString().slice(-5)}-${crypto.randomBytes(2).toString('hex')}`;
          const ins = await client.query(
            `INSERT INTO medicines (id, name, brand, category, base_unit, tabs_per_strip, strips_per_box, rack_id, hsn, gst_rate, barcode, mrp_per_strip, ptr_per_strip, min_base_qty)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
             RETURNING *`,
            [
              id,
              String(p.name).trim(),
              String(p.brand || 'Generic').trim(),
              String(p.category || 'General Medicine').trim(),
              p.base_unit || 'Tablet',
              Math.max(1, Number(p.tabs_per_strip) || 10),
              Math.max(1, Number(p.strips_per_box) || 10),
              String(p.rack_id || 'RACK-NEW').trim().toUpperCase(),
              String(p.hsn || '30049099').trim(),
              Number(p.gst_rate) || 12,
              String(p.barcode || '').trim(),
              round2(Number(p.mrp_per_strip) || 0),
              round2(Number(p.ptr_per_strip) || 0),
              Math.max(0, Number(p.min_base_qty) || 100)
            ]
          );
          out.push(ins.rows[0]);
        }
        await writeAuditAndNotify(client, {
          user: req.user,
          action_type: 'MEDICINE_CSV_BATCH_ADDED',
          entity_type: 'Medicine',
          entity_id: `${out.length} items`,
          severity: 'WARN',
          before_state: 'CSV Import',
          after_state: `Added ${out.map(x => x.name).join(', ')}`,
          after_json: out.map(x => ({ id: x.id, name: x.name, ptr_per_strip: x.ptr_per_strip }))
        });
        return out;
      });
      res.status(201).json({ medicines: created });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/inventory/deduct — Centralized atomic deduction API for Wholesale & Retail POS panels
inventoryRouter.post('/deduct', requireAuth, requirePermission('create_sales'), async (req, res, next) => {
  try {
    const { shop_id = 'SHOP-1', ref_doc, items } = req.body || {};
    if (!ref_doc || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: 'ref_doc and non-empty items array are required.' });
    }
    const channel = req.user.panel_scope === 'RETAIL' ? 'RETAIL' : (req.body.channel === 'RETAIL' && req.user.role === 'SUPERADMIN' ? 'RETAIL' : 'WHOLESALE');
    const result = await withTx(async client => {
      const deducted = await deductStockTx(client, { shopId: shop_id, channel, refDoc: String(ref_doc), user: req.user, items });
      await writeAuditAndNotify(client, {
        user: req.user,
        shop_id,
        channel,
        action_type: 'CENTRAL_INVENTORY_DEDUCT',
        entity_type: 'Batch',
        entity_id: String(ref_doc),
        severity: 'INFO',
        before_state: ref_doc,
        after_state: `${channel} deducted ${items.length} line(s)`,
        after_json: deducted.map(d => ({ batch_id: d.batch.id, qty_out: d.qtyBase, balance: d.newBalance }))
      });
      return deducted.map(d => ({
        batch_id: d.batch.id,
        batch_no: d.batch.batch_no,
        qty_out_base: d.qtyBase,
        balance_base: d.newBalance
      }));
    });
    res.json({ ok: true, channel, deductions: result });
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/inventory/batches/:id/dispose — Dispose expired batch
inventoryRouter.post(
  '/batches/:id/dispose',
  requireAuth,
  requirePermission('edit_inventory'),
  requirePanel('WHOLESALE', 'ALL'),
  async (req, res, next) => {
    try {
      await withTx(async client => {
        const bRes = await client.query(
          `SELECT b.*, m.name AS med_name, m.strips_per_box, m.tabs_per_strip
           FROM batches b JOIN medicines m ON m.id = b.medicine_id
           WHERE b.id = $1 FOR UPDATE OF b`,
          [req.params.id]
        );
        const b = bRes.rows[0];
        if (!b) throw Object.assign(new Error('Batch not found.'), { status: 404 });
        if (getExpiryStatus(b.expiry_date).code !== 'EXPIRED') {
          throw Object.assign(new Error('Only expired batches can be disposed.'), { status: 400 });
        }
        const removed = getBatchTotalBase(b, { strips_per_box: b.strips_per_box, tabs_per_strip: b.tabs_per_strip });
        if (removed <= 0) throw Object.assign(new Error('Batch is already empty.'), { status: 400 });

        await client.query('UPDATE batches SET sealed_cartons = 0, open_base_qty = 0, updated_at = NOW() WHERE id = $1', [b.id]);
        await client.query(
          `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
           VALUES ($1,$2,'WHOLESALE',$3,$4,$5,0,$6,0,'EXP-DISPOSE',$7,$8)`,
          [`SL-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`, b.shop_id, b.id, b.med_name, b.batch_no, removed, req.user.id, getTodayStr()]
        );

        await writeAuditAndNotify(client, {
          user: req.user,
          shop_id: b.shop_id,
          action_type: 'EXPIRED_STOCK_DISPOSED',
          entity_type: 'Batch',
          entity_id: b.batch_no,
          severity: 'WARN',
          before_state: `${b.med_name} (${b.batch_no}): ${removed} base`,
          after_state: 'Disposed (0 remaining)',
          before_json: { batch_id: b.id, removed_base: removed },
          after_json: { batch_id: b.id, balance_base: 0 }
        });
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);
