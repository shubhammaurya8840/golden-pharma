import { withTx, query } from './db.js';
import { encryptPassword, hashPassword } from './security.js';
import { defaultPermissionsForRole } from './permissions.js';
import { createInitialDb, SHOPS } from './data/seedData.js';
import { TODAY, addDays } from './utils/pharmaMath.js';

const INDIAN_STATES = [
  ['01', 'Jammu & Kashmir', 'Union Territory'],
  ['02', 'Himachal Pradesh', 'State'],
  ['03', 'Punjab', 'State'],
  ['04', 'Chandigarh', 'Union Territory'],
  ['05', 'Uttarakhand', 'State'],
  ['06', 'Haryana', 'State'],
  ['07', 'Delhi', 'Union Territory'],
  ['08', 'Rajasthan', 'State'],
  ['09', 'Uttar Pradesh', 'State'],
  ['10', 'Bihar', 'State'],
  ['11', 'Sikkim', 'State'],
  ['12', 'Arunachal Pradesh', 'State'],
  ['13', 'Nagaland', 'State'],
  ['14', 'Manipur', 'State'],
  ['15', 'Mizoram', 'State'],
  ['16', 'Tripura', 'State'],
  ['17', 'Meghalaya', 'State'],
  ['18', 'Assam', 'State'],
  ['19', 'West Bengal', 'State'],
  ['20', 'Jharkhand', 'State'],
  ['21', 'Odisha', 'State'],
  ['22', 'Chhattisgarh', 'State'],
  ['23', 'Madhya Pradesh', 'State'],
  ['24', 'Gujarat', 'State'],
  ['26', 'Dadra & Nagar Haveli and Daman & Diu', 'Union Territory'],
  ['27', 'Maharashtra', 'State'],
  ['29', 'Karnataka', 'State'],
  ['30', 'Goa', 'State'],
  ['31', 'Lakshadweep', 'Union Territory'],
  ['32', 'Kerala', 'State'],
  ['33', 'Tamil Nadu', 'State'],
  ['34', 'Puducherry', 'Union Territory'],
  ['35', 'Andaman & Nicobar Islands', 'Union Territory'],
  ['36', 'Telangana', 'State'],
  ['37', 'Andhra Pradesh', 'State'],
  ['38', 'Ladakh', 'Union Territory']
];

const PHARMA_CATEGORIES = [
  ['CAT-1', 'Analgesics & Fever'],
  ['CAT-2', 'Antibiotic'],
  ['CAT-3', 'Gastro & Antacids'],
  ['CAT-4', 'Vitamins & Supplements'],
  ['CAT-5', 'General Medicine'],
  ['CAT-6', 'Cardiac & Diabetic'],
  ['CAT-7', 'Syrup & Drops'],
  ['CAT-8', 'Surgical & First Aid']
];

const PACK_UNITS = [
  ['PKU-1', 'Tablet'],
  ['PKU-2', 'Capsule'],
  ['PKU-3', 'Vial'],
  ['PKU-4', 'Syrup'],
  ['PKU-5', 'Drop'],
  ['PKU-6', 'Ointment'],
  ['PKU-7', 'Injection']
];

const PHARMA_RACKS = [
  ['RCK-A01', 'RACK-A01', 'Rack A-01 (Main Shelf)'],
  ['RCK-A08', 'RACK-A08', 'Rack A-08 (Capsules / PPI)'],
  ['RCK-A12', 'RACK-A12', 'Rack A-12 (Analgesics)'],
  ['RCK-B01', 'RACK-B01', 'Rack B-01 (General)'],
  ['RCK-B04', 'RACK-B04', 'Rack B-04 (Antibiotics)'],
  ['RCK-C02', 'RACK-C02', 'Rack C-02 (Macrolides)'],
  ['RCK-D01', 'RACK-D01', 'Rack D-01 (Supplements)']
];

const GST_SLABS = [
  [0, '0% (Exempt)'],
  [5, '5% (Essential Medicine)'],
  [12, '12% (Standard Pharma)'],
  [18, '18% (Supplements / Topical)'],
  [28, '28% (Special Category)']
];

const PHARMA_HSN_MASTER = [
  ['30049099', 'Allopathic Medicaments (Other)', 12],
  ['30041030', 'Penicillins & Beta-Lactam Antibiotics', 12],
  ['30042019', 'Macrolide Antibiotics (Azithromycin)', 12],
  ['30045090', 'Vitamins & Mineral Preparations', 12],
  ['30044990', 'Alkaloid Medicaments', 12],
  ['30043110', 'Insulin & Hormone Formulations', 5],
  ['30039090', 'Unmeasured Bulk Medicaments', 12],
  ['30022019', 'Vaccines for Human Medicine', 5],
  ['30021500', 'Immunological Products / Biologics', 5],
  ['30059090', 'Wadding, Gauze & Bandages', 12],
  ['30061010', 'Sterile Surgical Sutures & Dressings', 12],
  ['21069099', 'Nutraceuticals & Protein Supplements', 18],
  ['33049990', 'Medicated Skin / Topical Creams', 18],
  ['38089400', 'Medical Disinfectants & Sanitizers', 18],
  ['40141010', 'Contraceptives (Exempt)', 0],
  ['3004', 'Chapter 3004 — Packaged Medicaments (Default)', 12],
  ['3002', 'Chapter 3002 — Vaccines & Sera (Default)', 5],
  ['3003', 'Chapter 3003 — Medicaments (Default)', 12],
  ['3005', 'Chapter 3005 — Surgical Bandages (Default)', 12],
  ['3006', 'Chapter 3006 — Pharmaceutical Goods (Default)', 12],
  ['2106', 'Chapter 2106 — Dietary Supplements (Default)', 18],
  ['3304', 'Chapter 3304 — Medicated Topicals (Default)', 18]
];

let seedPromise = null;

export async function ensureSeeded() {
  if (!seedPromise) {
    seedPromise = (async () => {
      // Always ensure Indian States + HSN Codes exist on existing DBs
      for (const [code, name, stType] of INDIAN_STATES) {
        await query(
          `INSERT INTO states (code, name, state_type) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING`,
          [code, name, stType]
        );
      }
      // Deduplicate "Antibiotics" vs "Antibiotic" across categories & medicines once safely
      await query(
        `UPDATE medicines SET category = 'Antibiotic'
         WHERE LOWER(TRIM(category)) IN ('antibiotic', 'antibiotics') AND category <> 'Antibiotic'`
      );
      const hasSingularCat = await query("SELECT id FROM medicine_categories WHERE LOWER(TRIM(name)) = 'antibiotic' LIMIT 1");
      if (hasSingularCat.rows[0]) {
        await query("DELETE FROM medicine_categories WHERE LOWER(TRIM(name)) = 'antibiotics'");
      } else {
        await query("UPDATE medicine_categories SET name = 'Antibiotic' WHERE LOWER(TRIM(name)) = 'antibiotics'");
      }

      const catCnt = await query('SELECT COUNT(*)::int AS c FROM medicine_categories');
      if (Number(catCnt.rows[0]?.c || 0) === 0) {
        for (const [cid, cname] of PHARMA_CATEGORIES) {
          await query('INSERT INTO medicine_categories (id, name) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [cid, cname]);
        }
      }
      const pkuCnt = await query('SELECT COUNT(*)::int AS c FROM pack_unit_master');
      if (Number(pkuCnt.rows[0]?.c || 0) === 0) {
        for (const [uid, uname] of PACK_UNITS) {
          await query('INSERT INTO pack_unit_master (id, name) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING', [uid, uname]);
        }
        await query(
          `INSERT INTO pack_unit_master (id, name)
           SELECT 'PKU-' || SUBSTRING(MD5(LOWER(TRIM(base_unit))) FOR 6), TRIM(base_unit)
           FROM medicines
           WHERE is_active = TRUE AND TRIM(base_unit) <> ''
           ON CONFLICT (name) DO NOTHING`
        );
      }
      const rackCnt = await query('SELECT COUNT(*)::int AS c FROM rack_master');
      if (Number(rackCnt.rows[0]?.c || 0) === 0) {
        for (const [rid, rcode, rlabel] of PHARMA_RACKS) {
          await query(
            'INSERT INTO rack_master (id, code, label) VALUES ($1, $2, $3) ON CONFLICT (code) DO NOTHING',
            [rid, rcode, rlabel]
          );
        }
        await query(
          `INSERT INTO rack_master (id, code, label)
           SELECT 'RCK-' || SUBSTRING(MD5(UPPER(TRIM(rack_id))) FOR 6), UPPER(TRIM(rack_id)), UPPER(TRIM(rack_id))
           FROM medicines
           WHERE is_active = TRUE AND TRIM(rack_id) <> ''
           ON CONFLICT (code) DO NOTHING`
        );
      }
      const gstCnt = await query('SELECT COUNT(*)::int AS c FROM gst_slabs');
      if (Number(gstCnt.rows[0]?.c || 0) === 0) {
        for (const [rate, lbl] of GST_SLABS) {
          await query(
            'INSERT INTO gst_slabs (rate, label) VALUES ($1, $2) ON CONFLICT (rate) DO NOTHING',
            [rate, lbl]
          );
        }
      }
      for (const [hcode, hdesc, hgst] of PHARMA_HSN_MASTER) {
        await query(
          'INSERT INTO hsn_master (hsn_code, description, gst_rate) VALUES ($1, $2, $3) ON CONFLICT (hsn_code) DO NOTHING',
          [hcode, hdesc, hgst]
        );
      }

      const check = await query('SELECT COUNT(*)::int AS c FROM shops');
      if (check.rows[0].c > 0) {
        const existingUsers = await query("SELECT id, role, permissions, password_enc FROM users");
        const defaultPwMap = { 'USR-0': 'super123', 'USR-1': 'admin123', 'USR-2': 'operator123' };
        for (const u of existingUsers.rows) {
          if (!u.permissions || Object.keys(u.permissions).length === 0) {
            await query('UPDATE users SET permissions = $1::jsonb WHERE id = $2', [
              JSON.stringify(defaultPermissionsForRole(u.role)),
              u.id
            ]);
          }
          if (!u.password_enc && defaultPwMap[u.id]) {
            await query('UPDATE users SET password_enc = $1 WHERE id = $2', [
              encryptPassword(defaultPwMap[u.id]),
              u.id
            ]);
          }
        }
        return;
      }

      const init = createInitialDb();
      const shop = SHOPS[0];

      await withTx(async client => {
        const recheck = await client.query('SELECT COUNT(*)::int AS c FROM shops');
        if (recheck.rows[0].c > 0) return;

        await client.query(
          `INSERT INTO shops (shop_id, name, short_name, address, state, state_code, gstin, dl_number_1, dl_number_2, phone)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            shop.shop_id,
            shop.name,
            shop.shortName,
            shop.address,
            shop.state,
            shop.stateCode,
            shop.gstin,
            shop.dl_number_1,
            shop.dl_number_2,
            shop.phone
          ]
        );

        const defaultUsers = [
          { id: 'USR-0', username: 'superadmin', pw: 'super123', role: 'SUPERADMIN', scope: 'ALL', name: 'Vikram Singh', title: 'Super Admin' },
          { id: 'USR-1', username: 'admin', pw: 'admin123', role: 'ADMIN', scope: 'WHOLESALE', name: 'Rajesh Agrawal', title: 'Admin' },
          { id: 'USR-2', username: 'operator', pw: 'operator123', role: 'OPERATOR', scope: 'WHOLESALE', name: 'Sandeep Mishra', title: 'Sales Manager' }
        ];
        for (const u of defaultUsers) {
          await client.query(
            `INSERT INTO users (id, username, password_hash, password_enc, role, panel_scope, name, title, permissions)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
            [u.id, u.username, hashPassword(u.pw), encryptPassword(u.pw), u.role, u.scope, u.name, u.title, JSON.stringify(defaultPermissionsForRole(u.role))]
          );
        }

        const categories = [
          ['CAT-1', 'Analgesics & Fever'],
          ['CAT-2', 'Antibiotic'],
          ['CAT-3', 'Gastro & Antacids'],
          ['CAT-4', 'Vitamins & Supplements'],
          ['CAT-5', 'General Medicine']
        ];
        for (const [cid, cname] of categories) {
          await client.query('INSERT INTO medicine_categories (id, name) VALUES ($1,$2) ON CONFLICT (name) DO NOTHING', [cid, cname]);
        }

        const medCatMap = {
          'MED-1': 'Analgesics & Fever',
          'MED-2': 'Antibiotic',
          'MED-3': 'Gastro & Antacids',
          'MED-4': 'Antibiotic',
          'MED-5': 'Vitamins & Supplements'
        };

        for (const m of init.medicines) {
          await client.query(
            `INSERT INTO medicines (id, name, brand, category, base_unit, tabs_per_strip, strips_per_box, rack_id, hsn, gst_rate, barcode, mrp_per_strip, ptr_per_strip, min_base_qty)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [
              m.id,
              m.name,
              m.brand,
              medCatMap[m.id] || 'General Medicine',
              m.base_unit,
              m.tabs_per_strip,
              m.strips_per_box,
              m.rack_id,
              m.hsn,
              m.gst_rate,
              m.barcode || '',
              m.mrp_per_strip,
              m.ptr_per_strip,
              m.min_base_qty
            ]
          );
        }

        for (const b of init.batches) {
          await client.query(
            `INSERT INTO batches (id, shop_id, medicine_id, batch_no, expiry_date, purchase_rate_per_strip, cost_per_base, pts_per_base, sealed_cartons, open_base_qty, carton_barcode)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              b.id,
              b.shop_id,
              b.medicine_id,
              b.batch_no,
              b.expiry_date,
              b.purchase_rate_per_strip || 0,
              b.cost_per_base || 0,
              b.pts_per_base || 0,
              b.sealed_cartons,
              b.open_base_qty,
              b.carton_barcode || ''
            ]
          );
        }

        for (const p of init.parties) {
          await client.query(
            `INSERT INTO parties (id, shop_id, panel_scope, name, type, mobile, state, state_code, gstin, dl_no, dl_expiry, opening_balance, current_balance)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [
              p.id,
              shop.shop_id,
              'WHOLESALE',
              p.name,
              p.type,
              p.mobile,
              p.state,
              p.stateCode,
              p.gstin,
              p.dlNo,
              p.dlExpiry,
              p.openingBalance,
              p.currentBalance
            ]
          );
        }

        for (const inv of init.sales_invoices) {
          await client.query(
            `INSERT INTO sales_invoices (id, shop_id, channel, date, due_date, party_id, party_name, gst_type, subtotal, total_gst, total, paid, status, created_by, reminder_sent_at)
             VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
            [
              inv.id,
              inv.shop_id,
              inv.date,
              inv.due_date,
              inv.party_id,
              inv.party_name,
              inv.gst_type,
              inv.subtotal,
              inv.total_gst,
              inv.total,
              inv.paid || 0,
              inv.status,
              inv.created_by,
              inv.reminder_sent_at
            ]
          );
          for (const it of inv.items) {
            await client.query(
              `INSERT INTO sales_invoice_items (invoice_id, medicine_id, medicine_name, hsn, batch_id, batch_no, expiry_date, cartons, strips, tabs, base_qty, rate_per_base, gst_rate, taxable, gst_amt, amount)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
              [
                inv.id,
                it.medicine_id,
                it.medicine_name,
                it.hsn || '30049099',
                it.batch_id,
                it.batch_no,
                it.expiry_date,
                it.cartons,
                it.strips,
                it.tabs,
                it.base_qty,
                it.rate_per_base,
                it.gst_rate,
                it.taxable,
                it.gst_amt,
                it.amount
              ]
            );
          }
        }

        for (const pur of init.purchases) {
          await client.query(
            `INSERT INTO purchases (id, shop_id, date, supplier_id, supplier_name, supplier_inv_no, gst_type, subtotal, total_gst, total, paid, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'USR-1')`,
            [
              pur.id,
              pur.shop_id,
              pur.date,
              pur.supplier_id,
              pur.supplier_name,
              pur.supplier_inv_no,
              pur.gst_type,
              pur.subtotal,
              pur.total_gst,
              pur.total,
              pur.paid || 0
            ]
          );
          for (const it of pur.items) {
            await client.query(
              `INSERT INTO purchase_items (purchase_id, medicine_id, medicine_name, batch_no, expiry_date, ordered_strips, received_strips, free_strips, rate_per_strip, gst_rate, taxable, gst_amt, amount)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
              [
                pur.id,
                it.medicine_id,
                it.medicine_name,
                it.batch_no,
                it.expiry_date,
                it.ordered_strips,
                it.received_strips,
                it.free_strips || 0,
                it.rate_per_strip,
                it.gst_rate,
                it.taxable,
                it.gst_amt,
                it.amount
              ]
            );
          }
        }

        for (const po of init.pending_pos) {
          await client.query(
            `INSERT INTO pending_pos (id, shop_id, purchase_id, supplier_id, supplier_name, medicine_id, medicine_name, batch_no, expiry_date, ordered_strips, received_strips, pending_strips, rate_per_strip, gst_rate, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
            [
              po.id,
              po.shop_id,
              po.purchase_id,
              po.supplier_id,
              po.supplier_name,
              po.medicine_id,
              po.medicine_name,
              po.batch_no,
              po.expiry_date,
              po.ordered_strips,
              po.received_strips,
              po.pending_strips,
              po.rate_per_strip,
              po.gst_rate,
              po.status
            ]
          );
        }

        for (const cr of init.cancel_requests) {
          await client.query(
            `INSERT INTO cancel_requests (id, shop_id, doc_type, doc_id, requested_by, requested_by_name, reason, status, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [cr.id, cr.shop_id, cr.doc_type, cr.doc_id, cr.requested_by, cr.requested_by_name, cr.reason, cr.status, cr.created_at]
          );
        }

        for (const a of init.blind_audits) {
          await client.query(
            `INSERT INTO blind_audits (id, shop_id, rack_id, triggered_by, triggered_at, status, total_loss_value)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [a.id, a.shop_id, a.rack_id, a.triggered_by, a.triggered_at, a.status, a.total_loss_value || 0]
          );
          for (const l of a.lines) {
            await client.query(
              `INSERT INTO blind_audit_lines (audit_id, batch_id, medicine_id, medicine_name, batch_no, rack_id, system_base, counted_base, diff_base, loss_value)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
              [a.id, l.batch_id, l.medicine_id, l.medicine_name, l.batch_no, l.rack_id, l.system_base, l.counted_base, l.diff_base, l.loss_value || 0]
            );
          }
        }

        for (const dc of init.day_closings) {
          await client.query(
            `INSERT INTO day_closings (id, shop_id, business_date, expected_cash, expected_upi, actual_cash, actual_upi, status, closed_by, reviewed_by, note)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [
              dc.id,
              dc.shop_id,
              dc.business_date,
              dc.expected_cash,
              dc.expected_upi,
              dc.actual_cash,
              dc.actual_upi,
              dc.status,
              dc.closed_by,
              dc.reviewed_by,
              dc.note
            ]
          );
        }

        for (const sl of init.stock_ledger) {
          await client.query(
            `INSERT INTO stock_ledger (id, shop_id, channel, batch_id, medicine_name, batch_no, qty_in_base, qty_out_base, balance_base, ref_doc, user_id, date)
             VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [sl.id, sl.shop_id, sl.batch_id, sl.medicine_name, sl.batch_no, sl.qty_in_base, sl.qty_out_base, sl.balance_base, sl.ref_doc, sl.user_id, sl.date]
          );
        }

        for (const pl of init.party_ledger) {
          await client.query(
            `INSERT INTO party_ledger (id, shop_id, panel_scope, party_id, date, ref_doc, type, debit, credit, mode, note, created_by)
             VALUES ($1,$2,'WHOLESALE',$3,$4,$5,$6,$7,$8,$9,$10,'USR-1')`,
            [pl.id, pl.shop_id, pl.party_id, pl.date, pl.ref_doc, pl.type, pl.debit, pl.credit, pl.mode || '', pl.note || '']
          );
        }

        for (const al of init.audit_logs) {
          await client.query(
            `INSERT INTO audit_logs (id, shop_id, actor_id, actor_name, actor_role, channel, action_type, entity_type, entity_id, severity, before_state, after_state, timestamp)
             VALUES ($1,$2,$3,$4,'OPERATOR','WHOLESALE',$5,'SalesInvoice','INV-100','WARN',$6,$7,$8)`,
            [al.id, al.shop_id, al.actor_id, al.actor_name, al.action_type, al.before_state, al.after_state, al.timestamp]
          );
        }

        for (const [k, v] of Object.entries(init.counters)) {
          await client.query(
            `INSERT INTO doc_counters (shop_id, counter_key, val) VALUES ($1,$2,$3)`,
            [shop.shop_id, k, Number(v)]
          );
        }

        await client.query(
          `INSERT INTO notifications (id, shop_id, channel, target_roles, title, message, type, ref_doc, actor_id, actor_name)
           VALUES ('NTF-INIT-1', $1, 'WHOLESALE', '["SUPERADMIN","ADMIN"]'::jsonb, 'Pending Approval', 'Operator requested cancellation for INV-100 (Wrong GSTIN)', 'ALERT', 'CR-1', 'USR-2', 'Sandeep Mishra')`,
          [shop.shop_id]
        );
      });
    })().catch(err => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  import('./db.js').then(async ({ ensureSchema, pool }) => {
    await ensureSchema();
    await ensureSeeded();
    console.log('GOLDEN_PHARMA_POSTGRES_SEEDED');
    await pool.end();
  });
}
