import { TODAY, YESTERDAY, addDays, round2 } from '../utils/pharmaMath.js';

export const USERS = [
  { id: 'USR-1', username: 'admin', password: 'admin123', role: 'ADMIN', name: 'Rajesh Agrawal', title: 'Admin' },
  { id: 'USR-2', username: 'operator', password: 'operator123', role: 'OPERATOR', name: 'Sandeep Mishra', title: 'Operator' }
];

export const SHOPS = [
  {
    shop_id: 'SHOP-1',
    name: 'Golden Pharma',
    shortName: 'Golden Pharma',
    address: 'Wholesale Medical Distribution Center, Aminabad, Lucknow',
    state: 'Uttar Pradesh',
    stateCode: '09',
    gstin: '09AABCG4521K1Z5',
    dl_number_1: 'UP-20B-88421',
    dl_number_2: 'UP-21B-88422',
    phone: '+91 522 4018820'
  }
];

export function createInitialDb() {
  const dExp = addDays(TODAY, -48);
  const dNear1 = addDays(TODAY, 39);
  const dNear2 = addDays(TODAY, 52);
  const dValid1 = addDays(TODAY, 250);
  const dValid2 = addDays(TODAY, 360);
  const dValid3 = addDays(TODAY, 510);
  const dOverdue = addDays(TODAY, -19);

  // Invoice 101 (Today, SHOP-1, P1): Dolo 650 (200 Str = 3000 Tabs @ ₹1.60/tab) + Pan-D (40 Str = 600 Tabs @ ₹9.60/tab)
  const inv101Sub = 10560.00;
  const inv101Gst = 1267.20;
  const inv101Total = 11827.20;

  // Invoice 98 (19 days ago -> OVERDUE 15+ days, SHOP-1, P1)
  const inv98Sub = 14000.00;
  const inv98Gst = 1680.00;
  const inv98Total = 15680.00;

  // Invoice 100 (2 days ago, SHOP-1, P2 Delhi IGST)
  const inv100Sub = 21600.00;
  const inv100Gst = 2592.00;
  const inv100Total = 24192.00;

  // Purchase 51 (5 days ago, SHOP-1, P4 Apex)
  const pur51Sub = 26400.00;
  const pur51Gst = 3168.00;
  const pur51Total = 29568.00;

  return {
    cartonBarcodeEnabled: true,
    medicines: [
      {
        id: 'MED-1',
        name: 'Dolo 650mg Tablet',
        brand: 'Micro Labs',
        base_unit: 'Tablet',
        tabs_per_strip: 15,
        strips_per_box: 10, // 1 Carton = 150 Tablets
        rack_id: 'RACK-A12',
        hsn: '30049099',
        gst_rate: 12,
        barcode: '8901234560012',
        mrp_per_strip: 34.00,
        ptr_per_strip: 24.00, // 1.60 / tab
        min_base_qty: 600 // 40 strips
      },
      {
        id: 'MED-2',
        name: 'Augmentin 625 Duo Tablet',
        brand: 'GSK',
        base_unit: 'Tablet',
        tabs_per_strip: 10,
        strips_per_box: 10, // 1 Carton = 100 Tablets
        rack_id: 'RACK-B04',
        hsn: '30041030',
        gst_rate: 12,
        barcode: '8901234560029',
        mrp_per_strip: 223.00,
        ptr_per_strip: 160.00, // 16.00 / tab
        min_base_qty: 300 // 30 strips
      },
      {
        id: 'MED-3',
        name: 'Pan-D Capsule',
        brand: 'Alkem',
        base_unit: 'Capsule',
        tabs_per_strip: 15,
        strips_per_box: 10, // 1 Carton = 150 Capsules
        rack_id: 'RACK-A08',
        hsn: '30049099',
        gst_rate: 12,
        barcode: 'GP-1003',
        mrp_per_strip: 199.00,
        ptr_per_strip: 144.00, // 9.60 / cap
        min_base_qty: 450 // 30 strips
      },
      {
        id: 'MED-4',
        name: 'Azithral 500mg Tablet',
        brand: 'Alembic',
        base_unit: 'Tablet',
        tabs_per_strip: 5,
        strips_per_box: 20, // 1 Carton = 100 Tablets
        rack_id: 'RACK-C02',
        hsn: '30042019',
        gst_rate: 12,
        barcode: '8901234560043',
        mrp_per_strip: 131.00,
        ptr_per_strip: 95.00, // 19.00 / tab
        min_base_qty: 150 // 30 strips
      },
      {
        id: 'MED-5',
        name: 'Shelcal 500mg Tablet',
        brand: 'Torrent',
        base_unit: 'Tablet',
        tabs_per_strip: 15,
        strips_per_box: 10, // 1 Carton = 150 Tablets
        rack_id: 'RACK-D01',
        hsn: '30045090',
        gst_rate: 12,
        barcode: '8901234560050',
        mrp_per_strip: 144.00,
        ptr_per_strip: 105.00, // 7.00 / tab
        min_base_qty: 450
      }
    ],
    batches: [
      {
        id: 'BAT-1', shop_id: 'SHOP-1', medicine_id: 'MED-1', batch_no: 'DL-2409', expiry_date: dExp,
        sealed_cartons: 0, open_base_qty: 300, cost_per_base: 1.35, pts_per_base: 1.60, carton_barcode: 'CTN-DL2409'
      },
      {
        id: 'BAT-2', shop_id: 'SHOP-1', medicine_id: 'MED-1', batch_no: 'DL-2601', expiry_date: dNear1,
        sealed_cartons: 2, open_base_qty: 215, cost_per_base: 1.38, pts_per_base: 1.60, carton_barcode: 'CTN-DL2601'
      },
      {
        id: 'BAT-3', shop_id: 'SHOP-1', medicine_id: 'MED-1', batch_no: 'DL-2608', expiry_date: dValid2,
        sealed_cartons: 8, open_base_qty: 180, cost_per_base: 1.40, pts_per_base: 1.60, carton_barcode: 'CTN-DL2608'
      },
      {
        id: 'BAT-4', shop_id: 'SHOP-1', medicine_id: 'MED-2', batch_no: 'AG-2602', expiry_date: dNear2,
        sealed_cartons: 1, open_base_qty: 140, cost_per_base: 14.20, pts_per_base: 16.00, carton_barcode: 'CTN-AG2602'
      },
      {
        id: 'BAT-5', shop_id: 'SHOP-1', medicine_id: 'MED-2', batch_no: 'AG-2610', expiry_date: dValid3,
        sealed_cartons: 5, open_base_qty: 200, cost_per_base: 14.40, pts_per_base: 16.00, carton_barcode: 'CTN-AG2610'
      },
      {
        id: 'BAT-6', shop_id: 'SHOP-1', medicine_id: 'MED-3', batch_no: 'PD-2605', expiry_date: dValid1,
        sealed_cartons: 4, open_base_qty: 150, cost_per_base: 8.40, pts_per_base: 9.60, carton_barcode: 'CTN-PD2605'
      },
      {
        id: 'BAT-7', shop_id: 'SHOP-1', medicine_id: 'MED-4', batch_no: 'AZ-2603', expiry_date: dValid1,
        sealed_cartons: 0, open_base_qty: 85, cost_per_base: 16.50, pts_per_base: 19.00, carton_barcode: 'CTN-AZ2603'
      },
      {
        id: 'BAT-8', shop_id: 'SHOP-1', medicine_id: 'MED-5', batch_no: 'SH-2607', expiry_date: dValid2,
        sealed_cartons: 3, open_base_qty: 90, cost_per_base: 6.10, pts_per_base: 7.00, carton_barcode: 'CTN-SH2607'
      }
    ],
    parties: [
      {
        id: 'P1', name: 'Shree Sai Medical Store', type: 'Customer', mobile: '9839011223',
        state: 'Uttar Pradesh', stateCode: '09', gstin: '09AAECS1234F1Z2',
        dlNo: 'UP-20-99102', dlExpiry: addDays(TODAY, 420), openingBalance: 0, currentBalance: round2(inv101Total + inv98Total)
      },
      {
        id: 'P2', name: 'Metro Health Pharma', type: 'Customer', mobile: '9811044556',
        state: 'Delhi', stateCode: '07', gstin: '07AABCM9876D1Z9',
        dlNo: 'DL-20B-55410', dlExpiry: addDays(TODAY, 365), openingBalance: 0, currentBalance: inv100Total
      },
      {
        id: 'P3', name: 'Kashi Care Hospital Pharmacy', type: 'Customer', mobile: '9415077889',
        state: 'Uttar Pradesh', stateCode: '09', gstin: '09AAACK3321E1Z4',
        dlNo: 'UP-21-44219', dlExpiry: addDays(TODAY, -35), openingBalance: 12000, currentBalance: 12000
      },
      {
        id: 'P4', name: 'Apex Pharma Stockists', type: 'Supplier', mobile: '9935066778',
        state: 'Uttar Pradesh', stateCode: '09', gstin: '09AAACA7788B1Z1',
        dlNo: 'UP-20B-11009', dlExpiry: addDays(TODAY, 620), openingBalance: 0, currentBalance: pur51Total
      },
      {
        id: 'P5', name: 'MedLine Distributors', type: 'Supplier', mobile: '9825099887',
        state: 'Gujarat', stateCode: '24', gstin: '24AAACM2211C1Z8',
        dlNo: 'GJ-20B-77412', dlExpiry: addDays(TODAY, 510), openingBalance: 28000, currentBalance: 28000
      }
    ],
    sales_invoices: [
      {
        id: 'INV-101', shop_id: 'SHOP-1', date: TODAY, due_date: addDays(TODAY, 15),
        party_id: 'P1', party_name: 'Shree Sai Medical Store', gst_type: 'CGST+SGST',
        subtotal: inv101Sub, total_gst: inv101Gst, total: inv101Total, paid: 0, status: 'POSTED',
        created_by: 'USR-2', reminder_sent_at: null,
        items: [
          {
            medicine_id: 'MED-1', medicine_name: 'Dolo 650mg Tablet', hsn: '30049099', batch_id: 'BAT-2', batch_no: 'DL-2601', expiry_date: dNear1,
            cartons: 2, strips: 0, tabs: 0, base_qty: 3000, free_base: 0, rate_per_base: 1.60, disc_pct: 0, gst_rate: 12,
            taxable: 4800.00, gst_amt: 576.00, amount: 5376.00
          },
          {
            medicine_id: 'MED-3', medicine_name: 'Pan-D Capsule', hsn: '30049099', batch_id: 'BAT-6', batch_no: 'PD-2605', expiry_date: dValid1,
            cartons: 0, strips: 40, tabs: 0, base_qty: 600, free_base: 0, rate_per_base: 9.60, disc_pct: 0, gst_rate: 12,
            taxable: 5760.00, gst_amt: 691.20, amount: 6451.20
          }
        ]
      },
      {
        id: 'INV-100', shop_id: 'SHOP-1', date: addDays(TODAY, -2), due_date: addDays(TODAY, 13),
        party_id: 'P2', party_name: 'Metro Health Pharma', gst_type: 'IGST',
        subtotal: inv100Sub, total_gst: inv100Gst, total: inv100Total, paid: 0, status: 'POSTED',
        created_by: 'USR-1', reminder_sent_at: null,
        items: [
          {
            medicine_id: 'MED-2', medicine_name: 'Augmentin 625 Duo Tablet', hsn: '30041030', batch_id: 'BAT-5', batch_no: 'AG-2610', expiry_date: dValid3,
            cartons: 1, strips: 35, tabs: 0, base_qty: 1350, free_base: 0, rate_per_base: 16.00, disc_pct: 0, gst_rate: 12,
            taxable: 21600.00, gst_amt: 2592.00, amount: 24192.00
          }
        ]
      },
      {
        id: 'INV-098', shop_id: 'SHOP-1', date: dOverdue, due_date: addDays(dOverdue, 15),
        party_id: 'P1', party_name: 'Shree Sai Medical Store', gst_type: 'CGST+SGST',
        subtotal: inv98Sub, total_gst: inv98Gst, total: inv98Total, paid: 0, status: 'POSTED',
        created_by: 'USR-2', reminder_sent_at: null,
        items: [
          {
            medicine_id: 'MED-5', medicine_name: 'Shelcal 500mg Tablet', hsn: '30045090', batch_id: 'BAT-8', batch_no: 'SH-2607', expiry_date: dValid2,
            cartons: 1, strips: 33, tabs: 5, base_qty: 2000, free_base: 0, rate_per_base: 7.00, disc_pct: 0, gst_rate: 12,
            taxable: 14000.00, gst_amt: 1680.00, amount: 15680.00
          }
        ]
      }
    ],
    purchases: [
      {
        id: 'PUR-051', shop_id: 'SHOP-1', date: addDays(TODAY, -5), supplier_id: 'P4', supplier_name: 'Apex Pharma Stockists',
        supplier_inv_no: 'APX-9021', gst_type: 'CGST+SGST', subtotal: pur51Sub, total_gst: pur51Gst, total: pur51Total, paid: 0,
        items: [
          {
            medicine_id: 'MED-1', medicine_name: 'Dolo 650mg Tablet', batch_no: 'DL-2608', expiry_date: dValid2,
            ordered_strips: 120, received_strips: 100, free_strips: 10, rate_per_strip: 21.00, gst_rate: 12, taxable: 2100.00, gst_amt: 252.00, amount: 2352.00
          },
          {
            medicine_id: 'MED-2', medicine_name: 'Augmentin 625 Duo Tablet', batch_no: 'AG-2610', expiry_date: dValid3,
            ordered_strips: 170, received_strips: 170, free_strips: 10, rate_per_strip: 142.94, gst_rate: 12, taxable: 24300.00, gst_amt: 2916.00, amount: 27216.00
          }
        ]
      }
    ],
    pending_pos: [
      {
        id: 'PO-011', shop_id: 'SHOP-1', purchase_id: 'PUR-051', supplier_id: 'P4', supplier_name: 'Apex Pharma Stockists',
        medicine_id: 'MED-1', medicine_name: 'Dolo 650mg Tablet', batch_no: 'DL-2608', expiry_date: dValid2,
        ordered_strips: 120, received_strips: 100, pending_strips: 20, rate_per_strip: 21.00, gst_rate: 12, status: 'PENDING'
      }
    ],
    sales_returns: [],
    quarantine_items: [
      {
        id: 'QRN-1', shop_id: 'SHOP-1', return_id: 'RET-001', sales_invoice_id: 'INV-098',
        party_id: 'P1', party_name: 'Shree Sai Medical Store', medicine_id: 'MED-5', medicine_name: 'Shelcal 500mg Tablet',
        batch_id: 'BAT-8', batch_no: 'SH-2607', expiry_date: dValid2,
        qty_base: 30, original_rate_per_base: 7.00, gst_rate: 12, credit_amount: 235.20,
        reason: 'Damaged outer box on delivery', status: 'QUARANTINE', created_at: addDays(TODAY, -1)
      }
    ],
    stock_ledger: [
      { id: 'SL-1', shop_id: 'SHOP-1', batch_id: 'BAT-2', medicine_name: 'Dolo 650mg Tablet', batch_no: 'DL-2601', qty_in_base: 0, qty_out_base: 3000, balance_base: 515, ref_doc: 'INV-101', user_id: 'USR-2', date: TODAY },
      { id: 'SL-2', shop_id: 'SHOP-1', batch_id: 'BAT-6', medicine_name: 'Pan-D Capsule', batch_no: 'PD-2605', qty_in_base: 0, qty_out_base: 600, balance_base: 750, ref_doc: 'INV-101', user_id: 'USR-2', date: TODAY }
    ],
    party_ledger: [
      { id: 'PL-1', shop_id: 'SHOP-1', party_id: 'P1', date: dOverdue, ref_doc: 'INV-098', type: 'Wholesale Bill (CGST+SGST)', debit: inv98Total, credit: 0, mode: '', note: '' },
      { id: 'PL-2', shop_id: 'SHOP-1', party_id: 'P2', date: addDays(TODAY, -2), ref_doc: 'INV-100', type: 'Wholesale Bill (IGST)', debit: inv100Total, credit: 0, mode: '', note: '' },
      { id: 'PL-3', shop_id: 'SHOP-1', party_id: 'P4', date: addDays(TODAY, -5), ref_doc: 'PUR-051 (APX-9021)', type: 'Purchase Inward', debit: 0, credit: pur51Total, mode: '', note: '' },
      { id: 'PL-4', shop_id: 'SHOP-1', party_id: 'P1', date: TODAY, ref_doc: 'INV-101', type: 'Wholesale Bill (CGST+SGST)', debit: inv101Total, credit: 0, mode: '', note: '' }
    ],
    day_closings: [
      {
        id: 'DC-SHOP1-YEST', shop_id: 'SHOP-1', business_date: YESTERDAY,
        expected_cash: 4500.00, expected_upi: 8200.00, actual_cash: 4500.00, actual_upi: 8200.00,
        status: 'RECONCILED', closed_by: 'USR-2', reviewed_by: 'USR-1', note: 'Tallied 100%'
      }
    ],
    cancel_requests: [
      {
        id: 'CR-1', shop_id: 'SHOP-1', doc_type: 'Sales Invoice', doc_id: 'INV-100',
        requested_by: 'USR-2', requested_by_name: 'Sandeep Mishra',
        reason: 'Customer requested quantity change from 135 strips to 100 strips',
        status: 'PENDING', created_at: TODAY
      }
    ],
    blind_audits: [
      {
        id: 'AUD-1', shop_id: 'SHOP-1', rack_id: 'RACK-A12', triggered_by: 'USR-1', triggered_at: TODAY,
        status: 'OPEN', total_loss_value: 0,
        lines: [
          { batch_id: 'BAT-2', medicine_id: 'MED-1', medicine_name: 'Dolo 650mg Tablet', batch_no: 'DL-2601', rack_id: 'RACK-A12', system_base: 515, counted_base: null, diff_base: null, loss_value: 0 },
          { batch_id: 'BAT-3', medicine_id: 'MED-1', medicine_name: 'Dolo 650mg Tablet', batch_no: 'DL-2608', rack_id: 'RACK-A12', system_base: 1380, counted_base: null, diff_base: null, loss_value: 0 }
        ]
      }
    ],
    audit_logs: [
      { id: 'LOG-1', shop_id: 'SHOP-1', actor_id: 'USR-1', actor_name: 'Rajesh Agrawal', action_type: 'BLIND_AUDIT_TRIGGERED', before_state: 'RACK-A12 Active', after_state: 'Audit AUD-1 Opened', timestamp: TODAY + ' 09:45' }
    ],
    counters: { inv: 102, pur: 52, pay: 201, po: 12, ret: 2, cr: 2, aud: 2, bat: 11 }
  };
}

export function recalcPartyBalance(parties, partyLedger, partyId) {
  return parties.map(p => {
    if (p.id !== partyId) return p;
    let bal = Number(p.openingBalance || 0);
    partyLedger.filter(l => l.party_id === partyId).forEach(l => {
      if (p.type === 'Customer') bal += Number(l.debit || 0) - Number(l.credit || 0);
      else bal += Number(l.credit || 0) - Number(l.debit || 0);
    });
    return { ...p, currentBalance: round2(bal) };
  });
}
