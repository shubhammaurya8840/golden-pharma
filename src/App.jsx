import React, { useEffect, useState } from 'react';
import { SHOPS, createInitialDb, recalcPartyBalance } from './data/seedData';
import {
  TODAY,
  YESTERDAY,
  addDays,
  getBatchTotalBase,
  round2,
  tabsPerCarton
} from './utils/pharmaMath';
import LoginView from './components/LoginView';
import OverviewPage from './components/OverviewPage';
import SalesBillPage from './components/SalesBillPage';
import PurchasePage from './components/PurchasePage';
import InventoryPage from './components/InventoryPage';
import ReturnsAuditPage from './components/ReturnsAuditPage';
import PartiesKhataPage from './components/PartiesKhataPage';
import ClosingsControlPage from './components/ClosingsControlPage';
import InvoiceModal from './components/InvoiceModal';

const DB_KEY = 'golden_pharma_db_v2';
const SESSION_KEY = 'golden_pharma_session_v2';

function loadDb() {
  const base = createInitialDb();
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.medicines) && Array.isArray(parsed.batches)) {
        return {
          ...base,
          ...parsed,
          parties: Array.isArray(parsed.parties) ? parsed.parties : base.parties,
          sales_invoices: Array.isArray(parsed.sales_invoices) ? parsed.sales_invoices : base.sales_invoices,
          purchases: Array.isArray(parsed.purchases) ? parsed.purchases : base.purchases,
          pending_pos: Array.isArray(parsed.pending_pos) ? parsed.pending_pos : base.pending_pos,
          sales_returns: Array.isArray(parsed.sales_returns) ? parsed.sales_returns : base.sales_returns,
          quarantine_items: Array.isArray(parsed.quarantine_items) ? parsed.quarantine_items : base.quarantine_items,
          cancel_requests: Array.isArray(parsed.cancel_requests) ? parsed.cancel_requests : base.cancel_requests,
          blind_audits: Array.isArray(parsed.blind_audits) ? parsed.blind_audits : base.blind_audits,
          day_closings: Array.isArray(parsed.day_closings) ? parsed.day_closings : base.day_closings,
          stock_ledger: Array.isArray(parsed.stock_ledger) ? parsed.stock_ledger : base.stock_ledger,
          party_ledger: Array.isArray(parsed.party_ledger) ? parsed.party_ledger : base.party_ledger,
          audit_logs: Array.isArray(parsed.audit_logs) ? parsed.audit_logs : base.audit_logs,
          counters: { ...base.counters, ...(parsed.counters || {}) }
        };
      }
    }
  } catch (_) {}
  return base;
}

function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.id === 'string' && typeof parsed.role === 'string') return parsed;
    }
  } catch (_) {}
  return null;
}

const NAV_ITEMS = [
  { id: 'overview', label: 'Overview', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'sales', label: 'Sales Bill', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'purchase', label: 'Purchase & PO', roles: ['ADMIN'] },
  { id: 'inventory', label: 'Inventory', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'returns', label: 'Returns & Audit', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'parties', label: 'Parties & Khata', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'closings', label: 'Closings', roles: ['ADMIN', 'OPERATOR'] }
];

export default function App() {
  const [db, setDb] = useState(loadDb);
  const [user, setUser] = useState(loadSession);
  const [shopId, setShopId] = useState(SHOPS[0].shop_id);
  const [tab, setTab] = useState('overview');
  const [invInitialView, setInvInitialView] = useState('batches');
  const [closingsInitialTab, setClosingsInitialTab] = useState('closing');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [toasts, setToasts] = useState([]);
  const [openDoc, setOpenDoc] = useState(null);

  // Modals: Medicine / Party / Payment
  const [medModal, setMedModal] = useState(null); // null | { mode: 'add'|'edit', data }
  const [partyModal, setPartyModal] = useState(null); // null | { mode: 'add'|'edit', defaultType, data }
  const [payModal, setPayModal] = useState(null); // null | { partyId, direction, amount, mode, note }

  function navigateTo(nextTab, opts = {}) {
    if (nextTab === 'inventory') setInvInitialView(opts.subTab || 'batches');
    if (nextTab === 'closings') setClosingsInitialTab(opts.subTab || 'closing');
    setTab(nextTab);
    setSidebarOpen(false);
  }

  function openPaymentModal(pid = null) {
    const defaultParty = db.parties.find(x => x.id === pid) || db.parties[0];
    if (!defaultParty) return toast('Add a Customer or Supplier party first.', 'err');
    setPayModal({
      partyId: defaultParty.id,
      direction: defaultParty.type === 'Customer' ? 'receive' : 'pay',
      amount: defaultParty.currentBalance > 0 ? round2(defaultParty.currentBalance) : 500,
      mode: 'UPI',
      note: ''
    });
  }

  useEffect(() => {
    try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch (_) {}
  }, [db]);

  useEffect(() => {
    try {
      if (user) localStorage.setItem(SESSION_KEY, JSON.stringify(user));
      else localStorage.removeItem(SESSION_KEY);
    } catch (_) {}
  }, [user]);

  function toast(msg, type = 'ok') {
    const id = Date.now() + Math.random();
    setToasts(prev => [...prev, { id, msg, type }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 3200);
  }

  if (!user) {
    return (
      <>
        <LoginView
          onLogin={u => {
            setUser(u);
            setTab('overview');
            toast(`Signed in as ${u.name} (${u.title})`, 'ok');
          }}
        />
        <div className="toast-stack">
          {toasts.map(t => <div key={t.id} className={`toast toast--${t.type}`}>{t.msg}</div>)}
        </div>
      </>
    );
  }

  const isAdmin = user.role === 'ADMIN';
  const activeShop = SHOPS.find(s => s.shop_id === shopId) || SHOPS[0];
  const visibleNav = NAV_ITEMS.filter(n => n.roles.includes(user.role));
  const currentTab = visibleNav.some(n => n.id === tab) ? tab : 'overview';

  // Day-End Lock Evaluation for activeShop
  const priorPending = db.day_closings.find(
    c => c.shop_id === activeShop.shop_id && c.business_date < TODAY && (c.status === 'PENDING' || c.status === 'MISMATCHED')
  );
  const todayMismatch = db.day_closings.find(
    c => c.shop_id === activeShop.shop_id && c.business_date === TODAY && c.status === 'MISMATCHED'
  );
  const isDayEndLocked = Boolean(priorPending || todayMismatch);
  const pendingLockReason = priorPending
    ? `Prior day closing (${priorPending.business_date}) is ${priorPending.status}. Complete and reconcile Day-End Cash/UPI tally to unlock billing.`
    : todayMismatch
      ? `Today's Cash/UPI closing is MISMATCHED and requires Admin review.`
      : '';

  const nowStamp = () => {
    const d = new Date();
    return `${TODAY} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  function resetDemo() {
    if (!window.confirm('Reset Golden Pharma demo data to defaults?')) return;
    setDb(createInitialDb());
    setOpenDoc(null);
    setMedModal(null);
    setPartyModal(null);
    setPayModal(null);
    toast('Demo data restored to defaults.', 'info');
  }

  // ========================================================================
  // CORE BUSINESS MUTATIONS (ATOMIC STATE UPDATES)
  // ========================================================================
  function handleSaveSale(invPayload, deductions) {
    const invId = `INV-${db.counters.inv}`;
    const newInv = {
      ...invPayload,
      id: invId,
      status: 'POSTED',
      created_by: user.id,
      reminder_sent_at: null
    };

    setDb(prev => {
      const batches = prev.batches.map(b => {
        const d = deductions.find(x => x.batchId === b.id);
        return d ? { ...b, sealed_cartons: d.sealed_cartons, open_base_qty: d.open_base_qty } : b;
      });

      const newStockLogs = deductions.map((d, idx) => {
        const updatedBatch = batches.find(b => b.id === d.batchId);
        const mObj = prev.medicines.find(m => m.id === updatedBatch.medicine_id);
        return {
          id: `SL-${Date.now()}-${idx}`,
          shop_id: invPayload.shop_id,
          batch_id: d.batchId,
          medicine_name: d.medName,
          batch_no: d.batchNo,
          qty_in_base: 0,
          qty_out_base: d.qtyOutBase,
          balance_base: getBatchTotalBase(updatedBatch, mObj),
          ref_doc: invId,
          user_id: user.id,
          date: TODAY
        };
      });

      const newLedger = [
        ...prev.party_ledger,
        {
          id: `PL-${Date.now()}-D`,
          shop_id: invPayload.shop_id,
          party_id: invPayload.party_id,
          date: invPayload.date,
          ref_doc: invId,
          type: `Wholesale Bill (${invPayload.gst_type})`,
          debit: invPayload.total,
          credit: 0,
          mode: '',
          note: ''
        }
      ];

      if (invPayload.paid > 0) {
        newLedger.push({
          id: `PL-${Date.now()}-C`,
          shop_id: invPayload.shop_id,
          party_id: invPayload.party_id,
          date: invPayload.date,
          ref_doc: `${invId}/RCPT`,
          type: `Received on Bill (${invPayload.payMode})`,
          debit: 0,
          credit: invPayload.paid,
          mode: invPayload.payMode,
          note: 'Paid at billing'
        });
      }

      const parties = recalcPartyBalance(prev.parties, newLedger, invPayload.party_id);

      return {
        ...prev,
        batches,
        sales_invoices: [newInv, ...prev.sales_invoices],
        stock_ledger: [...newStockLogs, ...prev.stock_ledger],
        party_ledger: newLedger,
        parties,
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: invPayload.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: 'SALE_INVOICE_POSTED',
            before_state: 'Draft Bill',
            after_state: `${invId} (${invPayload.total.toFixed(2)})`,
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ],
        counters: { ...prev.counters, inv: prev.counters.inv + 1 }
      };
    });

    toast(`Invoice ${invId} saved & stock deducted.`, 'ok');
    setOpenDoc({ ...newInv, docType: 'SALE' });
  }

  function handleSavePurchase(purPayload) {
    if (!isAdmin) return;
    const purId = `PUR-0${db.counters.pur}`;

    setDb(prev => {
      let batches = [...prev.batches];
      let batCounter = prev.counters.bat;
      let poCounter = prev.counters.po;
      const stockLogs = [];
      const newPOs = [];

      purPayload.items.forEach((it, idx) => {
        const med = prev.medicines.find(m => m.id === it.medicine_id);
        if (!med) return;
        const cleanBatch = it.batch_no.trim().toUpperCase();
        const totalInStrips = it.rec + it.free;
        const addCartons = Math.floor(totalInStrips / med.strips_per_box);
        const addOpenBase = (totalInStrips % med.strips_per_box) * med.tabs_per_strip;
        const totalInBase = totalInStrips * med.tabs_per_strip;
        const netStripRate = it.rate * (1 - it.disc / 100);
        const costPerBase = round2(netStripRate / med.tabs_per_strip);

        const existingIdx = batches.findIndex(
          b => b.shop_id === purPayload.shop_id && b.medicine_id === med.id && b.batch_no.toUpperCase() === cleanBatch
        );

        let batchRef;
        if (existingIdx >= 0) {
          const cur = batches[existingIdx];
          batchRef = {
            ...cur,
            expiry_date: it.expiry_date,
            sealed_cartons: cur.sealed_cartons + addCartons,
            open_base_qty: cur.open_base_qty + addOpenBase,
            cost_per_base: costPerBase
          };
          batches[existingIdx] = batchRef;
        } else {
          batchRef = {
            id: `BAT-${batCounter++}`,
            shop_id: purPayload.shop_id,
            medicine_id: med.id,
            batch_no: cleanBatch,
            expiry_date: it.expiry_date,
            sealed_cartons: addCartons,
            open_base_qty: addOpenBase,
            cost_per_base: costPerBase,
            pts_per_base: round2(med.ptr_per_strip / med.tabs_per_strip),
            carton_barcode: `CTN-${cleanBatch}`
          };
          batches.push(batchRef);
        }

        stockLogs.push({
          id: `SL-${Date.now()}-${idx}`,
          shop_id: purPayload.shop_id,
          batch_id: batchRef.id,
          medicine_name: med.name,
          batch_no: cleanBatch,
          qty_in_base: totalInBase,
          qty_out_base: 0,
          balance_base: getBatchTotalBase(batchRef, med),
          ref_doc: purId,
          user_id: user.id,
          date: purPayload.date
        });

        if (it.shortQty > 0) {
          newPOs.push({
            id: `PO-0${poCounter++}`,
            shop_id: purPayload.shop_id,
            purchase_id: purId,
            supplier_id: purPayload.supplier_id,
            supplier_name: purPayload.supplier_name,
            medicine_id: med.id,
            medicine_name: med.name,
            batch_no: cleanBatch,
            expiry_date: it.expiry_date,
            ordered_strips: it.ord,
            received_strips: it.rec,
            pending_strips: it.shortQty,
            rate_per_strip: it.rate,
            gst_rate: it.gst,
            status: 'PENDING'
          });
        }
      });

      const purDoc = {
        id: purId,
        shop_id: purPayload.shop_id,
        date: purPayload.date,
        supplier_id: purPayload.supplier_id,
        supplier_name: purPayload.supplier_name,
        supplier_inv_no: purPayload.supplier_inv_no,
        gst_type: purPayload.gst_type,
        subtotal: purPayload.subtotal,
        total_gst: purPayload.total_gst,
        total: purPayload.total,
        paid: purPayload.paid,
        items: purPayload.items.map(it => ({
          medicine_id: it.medicine_id,
          medicine_name: it.med.name,
          batch_no: it.batch_no.trim().toUpperCase(),
          expiry_date: it.expiry_date,
          ordered_strips: it.ord,
          received_strips: it.rec,
          free_strips: it.free,
          rate_per_strip: it.rate,
          gst_rate: it.gst,
          taxable: it.taxable,
          gst_amt: it.gstAmt,
          amount: it.amount
        }))
      };

      const newLedger = [
        ...prev.party_ledger,
        {
          id: `PL-${Date.now()}-P`,
          shop_id: purPayload.shop_id,
          party_id: purPayload.supplier_id,
          date: purPayload.date,
          ref_doc: `${purId} (${purPayload.supplier_inv_no})`,
          type: 'Purchase Inward',
          debit: 0,
          credit: purPayload.total,
          mode: '',
          note: ''
        }
      ];

      if (purPayload.paid > 0) {
        newLedger.push({
          id: `PL-${Date.now()}-PP`,
          shop_id: purPayload.shop_id,
          party_id: purPayload.supplier_id,
          date: purPayload.date,
          ref_doc: `${purId}/PAY`,
          type: `Paid on Purchase (${purPayload.payMode})`,
          debit: purPayload.paid,
          credit: 0,
          mode: purPayload.payMode,
          note: ''
        });
      }

      const parties = recalcPartyBalance(prev.parties, newLedger, purPayload.supplier_id);

      return {
        ...prev,
        batches,
        purchases: [purDoc, ...prev.purchases],
        pending_pos: [...newPOs, ...prev.pending_pos],
        stock_ledger: [...stockLogs, ...prev.stock_ledger],
        party_ledger: newLedger,
        parties,
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: purPayload.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: 'PURCHASE_INWARD',
            before_state: purPayload.supplier_inv_no,
            after_state: `${purId} (${newPOs.length} pending PO)`,
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ],
        counters: { ...prev.counters, pur: prev.counters.pur + 1, bat: batCounter, po: poCounter }
      };
    });

    toast(`Purchase ${purId} saved & 2-zone stock updated.`, 'ok');
    setTab('inventory');
  }

  function handleReceivePendingPO(poId) {
    if (!isAdmin) return;
    const po = db.pending_pos.find(x => x.id === poId);
    if (!po || po.status !== 'PENDING') return;
    const med = db.medicines.find(m => m.id === po.medicine_id);
    if (!med) return;

    const addCartons = Math.floor(po.pending_strips / med.strips_per_box);
    const addOpenBase = (po.pending_strips % med.strips_per_box) * med.tabs_per_strip;
    const totalBase = po.pending_strips * med.tabs_per_strip;
    const taxable = round2(po.pending_strips * po.rate_per_strip);
    const gstAmt = round2(taxable * (po.gst_rate / 100));
    const amount = round2(taxable + gstAmt);
    const shop = SHOPS.find(s => s.shop_id === po.shop_id) || activeShop;
    const supplier = db.parties.find(p => p.id === po.supplier_id);
    const isIGST = supplier && supplier.stateCode !== shop.stateCode;

    setDb(prev => {
      const purId = `PUR-${prev.counters.pur}`;
      let batCounter = prev.counters.bat;
      const hasExisting = prev.batches.some(
        b => b.shop_id === po.shop_id && b.medicine_id === po.medicine_id && b.batch_no === po.batch_no
      );
      let batches;
      if (hasExisting) {
        batches = prev.batches.map(b => {
          if (b.shop_id === po.shop_id && b.medicine_id === po.medicine_id && b.batch_no === po.batch_no) {
            return { ...b, sealed_cartons: b.sealed_cartons + addCartons, open_base_qty: b.open_base_qty + addOpenBase };
          }
          return b;
        });
      } else {
        const newBatch = {
          id: `BAT-${batCounter}`,
          shop_id: po.shop_id,
          medicine_id: po.medicine_id,
          batch_no: po.batch_no,
          expiry_date: addDays(TODAY, 365),
          purchase_rate_per_strip: po.rate_per_strip,
          cost_per_base: round2(po.rate_per_strip / med.tabs_per_strip),
          pts_per_base: round2(med.ptr_per_strip / med.tabs_per_strip),
          sealed_cartons: addCartons,
          open_base_qty: addOpenBase
        };
        batCounter += 1;
        batches = [newBatch, ...prev.batches];
      }

      const updatedBatch = batches.find(b => b.shop_id === po.shop_id && b.medicine_id === po.medicine_id && b.batch_no === po.batch_no);
      const purDoc = {
        id: purId,
        shop_id: po.shop_id,
        date: TODAY,
        supplier_id: po.supplier_id,
        supplier_name: supplier?.name || po.supplier_name,
        supplier_inv_no: `${po.id}-REC`,
        gst_type: isIGST ? 'IGST' : 'CGST_SGST',
        subtotal: taxable,
        total_gst: gstAmt,
        total: amount,
        paid: 0,
        items: [
          {
            medicine_id: po.medicine_id,
            medicine_name: med.name,
            batch_no: po.batch_no,
            expiry_date: updatedBatch?.expiry_date || '',
            ordered_strips: po.pending_strips,
            received_strips: po.pending_strips,
            free_strips: 0,
            rate_per_strip: po.rate_per_strip,
            gst_rate: po.gst_rate,
            taxable,
            gst_amt: gstAmt,
            amount
          }
        ]
      };

      const newLedger = [
        ...prev.party_ledger,
        {
          id: `PL-${Date.now()}`,
          shop_id: po.shop_id,
          party_id: po.supplier_id,
          date: TODAY,
          ref_doc: `${purId} (${po.id})`,
          type: `Pending PO Supply Received (${po.pending_strips} Str)`,
          debit: 0,
          credit: amount,
          mode: '',
          note: ''
        }
      ];
      return {
        ...prev,
        batches,
        purchases: [purDoc, ...prev.purchases],
        pending_pos: prev.pending_pos.map(x => (x.id === poId ? { ...x, pending_strips: 0, status: 'COMPLETED' } : x)),
        stock_ledger: [
          {
            id: `SL-${Date.now()}`,
            shop_id: po.shop_id,
            batch_id: updatedBatch?.id || '',
            medicine_name: med.name,
            batch_no: po.batch_no,
            qty_in_base: totalBase,
            qty_out_base: 0,
            balance_base: updatedBatch ? getBatchTotalBase(updatedBatch, med) : totalBase,
            ref_doc: `${purId}/${po.id}`,
            user_id: user.id,
            date: TODAY
          },
          ...prev.stock_ledger
        ],
        party_ledger: newLedger,
        parties: recalcPartyBalance(prev.parties, newLedger, po.supplier_id),
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: po.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: 'PENDING_PO_RECEIVED',
            before_state: `${po.id} (${po.pending_strips} Str Pending)`,
            after_state: `${purId} Completed`,
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ],
        counters: { ...prev.counters, pur: prev.counters.pur + 1, bat: batCounter }
      };
    });
    toast(`Received remaining ${po.pending_strips} strips for ${po.id} & recorded purchase voucher.`, 'ok');
  }

  function handleClearExpired(batchId) {
    if (!isAdmin) return;
    const b = db.batches.find(x => x.id === batchId);
    const med = b ? db.medicines.find(m => m.id === b.medicine_id) : null;
    if (!b || !med) return;
    const removed = getBatchTotalBase(b, med);

    setDb(prev => ({
      ...prev,
      batches: prev.batches.map(x => (x.id === batchId ? { ...x, sealed_cartons: 0, open_base_qty: 0 } : x)),
      stock_ledger: [
        {
          id: `SL-${Date.now()}`,
          shop_id: b.shop_id,
          batch_id: b.id,
          medicine_name: med.name,
          batch_no: b.batch_no,
          qty_in_base: 0,
          qty_out_base: removed,
          balance_base: 0,
          ref_doc: 'EXP-DISPOSE',
          user_id: user.id,
          date: TODAY
        },
        ...prev.stock_ledger
      ],
      audit_logs: [
        {
          id: `LOG-${Date.now()}`,
          shop_id: b.shop_id,
          actor_id: user.id,
          actor_name: user.name,
          action_type: 'EXPIRED_BATCH_DISPOSED',
          before_state: `${b.batch_no}: ${removed} base`,
          after_state: '0 base (Disposed)',
          timestamp: nowStamp()
        },
        ...prev.audit_logs
      ]
    }));
    toast(`Disposed ${removed} expired ${med.base_unit}s (${b.batch_no}).`, 'info');
  }

  function handleCreateSalesReturn(retPayload) {
    const retId = `RET-00${db.counters.ret}`;
    const qItem = {
      id: `QRN-${Date.now()}`,
      ...retPayload,
      return_id: retId,
      status: 'QUARANTINE',
      created_at: TODAY
    };

    setDb(prev => {
      const newLedger = [
        ...prev.party_ledger,
        {
          id: `PL-${Date.now()}`,
          shop_id: retPayload.shop_id,
          party_id: retPayload.party_id,
          date: TODAY,
          ref_doc: retId,
          type: `Sales Return (${retPayload.sales_invoice_id} → Quarantine)`,
          debit: 0,
          credit: retPayload.credit_amount,
          mode: '',
          note: retPayload.reason
        }
      ];
      return {
        ...prev,
        quarantine_items: [qItem, ...prev.quarantine_items],
        party_ledger: newLedger,
        parties: recalcPartyBalance(prev.parties, newLedger, retPayload.party_id),
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: retPayload.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: 'SALES_RETURN_QUARANTINE',
            before_state: retPayload.sales_invoice_id,
            after_state: `${retId} (${retPayload.qty_base} base → Quarantine)`,
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ],
        counters: { ...prev.counters, ret: prev.counters.ret + 1 }
      };
    });
    toast(`Return ${retId} credited (${retPayload.credit_amount.toFixed(2)}) & stock locked in Quarantine.`, 'ok');
  }

  function handleInspectQuarantine(qrnId, approveRestock) {
    if (!isAdmin) return;
    const q = db.quarantine_items.find(x => x.id === qrnId);
    if (!q || q.status !== 'QUARANTINE') return;

    setDb(prev => {
      let batches = prev.batches;
      let stockLogs = prev.stock_ledger;

      if (approveRestock) {
        batches = prev.batches.map(b =>
          b.id === q.batch_id ? { ...b, open_base_qty: b.open_base_qty + q.qty_base } : b
        );
        const updatedBatch = batches.find(b => b.id === q.batch_id);
        const med = prev.medicines.find(m => m.id === q.medicine_id);
        stockLogs = [
          {
            id: `SL-${Date.now()}`,
            shop_id: q.shop_id,
            batch_id: q.batch_id,
            medicine_name: q.medicine_name,
            batch_no: q.batch_no,
            qty_in_base: q.qty_base,
            qty_out_base: 0,
            balance_base: updatedBatch && med ? getBatchTotalBase(updatedBatch, med) : q.qty_base,
            ref_doc: `${q.return_id}/APPR`,
            user_id: user.id,
            date: TODAY
          },
          ...prev.stock_ledger
        ];
      }

      return {
        ...prev,
        batches,
        stock_ledger: stockLogs,
        quarantine_items: prev.quarantine_items.map(x =>
          x.id === qrnId ? { ...x, status: approveRestock ? 'APPROVED_RESTOCK' : 'REJECTED_SCRAP' } : x
        ),
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: q.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: approveRestock ? 'QUARANTINE_APPROVED' : 'QUARANTINE_SCRAPPED',
            before_state: `${q.return_id} (Quarantine)`,
            after_state: approveRestock ? `+${q.qty_base} Open Stock` : 'Scrapped',
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ]
      };
    });
    toast(approveRestock ? 'Quarantine stock approved into Open Stock.' : 'Quarantine item marked as Scrap.', 'info');
  }

  function handleCreateCancelRequest(invId, reason) {
    const crId = `CR-${db.counters.cr}`;
    setDb(prev => ({
      ...prev,
      cancel_requests: [
        {
          id: crId,
          shop_id: activeShop.shop_id,
          doc_type: 'Sales Invoice',
          doc_id: invId,
          requested_by: user.id,
          requested_by_name: user.name,
          reason,
          status: 'PENDING',
          created_at: TODAY
        },
        ...prev.cancel_requests
      ],
      audit_logs: [
        {
          id: `LOG-${Date.now()}`,
          shop_id: activeShop.shop_id,
          actor_id: user.id,
          actor_name: user.name,
          action_type: 'CANCEL_REQUEST_SUBMITTED',
          before_state: invId,
          after_state: `${crId} (Pending Admin)`,
          timestamp: nowStamp()
        },
        ...prev.audit_logs
      ],
      counters: { ...prev.counters, cr: prev.counters.cr + 1 }
    }));
    toast(`Reversal request ${crId} sent to Admin Approval Queue.`, 'info');
  }

  function handleReviewCancelRequest(crId, approve) {
    if (!isAdmin) return;
    const req = db.cancel_requests.find(c => c.id === crId);
    if (!req || req.status !== 'PENDING') return;

    setDb(prev => {
      let batches = prev.batches;
      let sales_invoices = prev.sales_invoices;
      let party_ledger = prev.party_ledger;
      let parties = prev.parties;
      let stock_ledger = prev.stock_ledger;

      if (approve) {
        const inv = prev.sales_invoices.find(i => i.id === req.doc_id);
        if (inv && inv.status === 'POSTED') {
          sales_invoices = prev.sales_invoices.map(i => (i.id === inv.id ? { ...i, status: 'REVERSED' } : i));
          inv.items.forEach(it => {
            const restore = it.base_qty;
            batches = batches.map(b => (b.id === it.batch_id ? { ...b, open_base_qty: b.open_base_qty + restore } : b));
            const bNow = batches.find(b => b.id === it.batch_id);
            const med = prev.medicines.find(m => m.id === it.medicine_id);
            stock_ledger = [
              {
                id: `SL-${Date.now()}-${it.batch_id}`,
                shop_id: inv.shop_id,
                batch_id: it.batch_id,
                medicine_name: it.medicine_name,
                batch_no: it.batch_no,
                qty_in_base: restore,
                qty_out_base: 0,
                balance_base: bNow && med ? getBatchTotalBase(bNow, med) : restore,
                ref_doc: `${inv.id}/REV`,
                user_id: user.id,
                date: TODAY
              },
              ...stock_ledger
            ];
          });
          party_ledger = [
            ...party_ledger,
            {
              id: `PL-${Date.now()}`,
              shop_id: inv.shop_id,
              party_id: inv.party_id,
              date: TODAY,
              ref_doc: `${inv.id}/REV`,
              type: `Invoice Reversed (${req.id})`,
              debit: 0,
              credit: round2(inv.total - (inv.paid || 0)),
              mode: '',
              note: req.reason
            }
          ];
          parties = recalcPartyBalance(parties, party_ledger, inv.party_id);
        }
      }

      return {
        ...prev,
        batches,
        sales_invoices,
        party_ledger,
        parties,
        stock_ledger,
        cancel_requests: prev.cancel_requests.map(c =>
          c.id === crId ? { ...c, status: approve ? 'APPROVED' : 'REJECTED' } : c
        ),
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: req.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: approve ? 'REVERSAL_APPROVED' : 'REVERSAL_REJECTED',
            before_state: req.doc_id,
            after_state: approve ? 'Reversed & Stock Restored' : 'Rejected',
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ]
      };
    });
    toast(approve ? `Reversal ${crId} approved & stock restored.` : `Reversal ${crId} rejected.`, 'info');
  }

  function handleTriggerBlindAudit(rackId) {
    if (!isAdmin) return;
    const rackMeds = db.medicines.filter(m => m.rack_id === rackId).map(m => m.id);
    const rackBatches = db.batches.filter(b => {
      if (b.shop_id !== activeShop.shop_id || !rackMeds.includes(b.medicine_id)) return false;
      const med = db.medicines.find(m => m.id === b.medicine_id);
      return med && getBatchTotalBase(b, med) > 0;
    });
    if (rackBatches.length === 0) return toast(`No active stock batches found on ${rackId}.`, 'err');

    const audId = `AUD-${db.counters.aud}`;
    const lines = rackBatches.map(b => {
      const med = db.medicines.find(m => m.id === b.medicine_id);
      return {
        batch_id: b.id,
        medicine_id: b.medicine_id,
        medicine_name: med.name,
        batch_no: b.batch_no,
        rack_id: rackId,
        system_base: getBatchTotalBase(b, med),
        counted_base: null,
        diff_base: null,
        loss_value: 0
      };
    });

    setDb(prev => ({
      ...prev,
      blind_audits: [
        { id: audId, shop_id: activeShop.shop_id, rack_id: rackId, triggered_by: user.id, triggered_at: TODAY, status: 'OPEN', total_loss_value: 0, lines },
        ...prev.blind_audits
      ],
      audit_logs: [
        {
          id: `LOG-${Date.now()}`,
          shop_id: activeShop.shop_id,
          actor_id: user.id,
          actor_name: user.name,
          action_type: 'BLIND_AUDIT_TRIGGERED',
          before_state: rackId,
          after_state: `${audId} Opened`,
          timestamp: nowStamp()
        },
        ...prev.audit_logs
      ],
      counters: { ...prev.counters, aud: prev.counters.aud + 1 }
    }));
    toast(`Surprise Blind Audit ${audId} opened for ${rackId}.`, 'info');
  }

  function handleSubmitBlindAudit(auditId, countedRows) {
    const audit = db.blind_audits.find(a => a.id === auditId);
    if (!audit || audit.status !== 'OPEN') return;

    let totalLoss = 0;
    const updatedLines = audit.lines.map(line => {
      const match = countedRows.find(c => c.batch_id === line.batch_id);
      const counted = match ? match.counted_base : 0;
      const diff = counted - line.system_base;
      const batch = db.batches.find(b => b.id === line.batch_id);
      const loss = diff < 0 ? round2(Math.abs(diff) * (batch?.pts_per_base || 0)) : 0;
      totalLoss = round2(totalLoss + loss);
      return { ...line, counted_base: counted, diff_base: diff, loss_value: loss };
    });

    setDb(prev => ({
      ...prev,
      blind_audits: prev.blind_audits.map(a =>
        a.id === auditId ? { ...a, status: 'COMPLETED', total_loss_value: totalLoss, lines: updatedLines } : a
      ),
      audit_logs: [
        {
          id: `LOG-${Date.now()}`,
          shop_id: audit.shop_id,
          actor_id: user.id,
          actor_name: user.name,
          action_type: totalLoss > 0 ? 'AUDIT_SHORTAGE_ALERT' : 'AUDIT_VERIFIED',
          before_state: `${auditId} (${audit.rack_id})`,
          after_state: totalLoss > 0 ? `Shortage Loss ₹${totalLoss.toFixed(2)}` : '100% Matched',
          timestamp: nowStamp()
        },
        ...prev.audit_logs
      ]
    }));

    toast(
      totalLoss > 0
        ? `Audit submitted — Shortage loss alert of ₹${totalLoss.toFixed(2)} raised for Admin!`
        : `Audit ${auditId} verified with zero variance.`,
      totalLoss > 0 ? 'err' : 'ok'
    );
  }

  function handleSubmitDayClosing(payload) {
    const cashMatch = Math.abs(payload.expected_cash - payload.actual_cash) < 0.01;
    const upiMatch = Math.abs(payload.expected_upi - payload.actual_upi) < 0.01;
    const status = cashMatch && upiMatch ? 'RECONCILED' : 'MISMATCHED';

    setDb(prev => {
      let day_closings;
      if (payload.closingId) {
        day_closings = prev.day_closings.map(c =>
          c.id === payload.closingId
            ? { ...c, actual_cash: payload.actual_cash, actual_upi: payload.actual_upi, status, closed_by: user.id, note: payload.note || c.note }
            : c
        );
      } else {
        day_closings = [
          {
            id: `DC-${Date.now()}`,
            shop_id: payload.shop_id,
            business_date: payload.business_date,
            expected_cash: payload.expected_cash,
            expected_upi: payload.expected_upi,
            actual_cash: payload.actual_cash,
            actual_upi: payload.actual_upi,
            status,
            closed_by: user.id,
            reviewed_by: status === 'RECONCILED' ? user.id : null,
            note: payload.note || (status === 'RECONCILED' ? 'Tallied 100%' : 'Cash/UPI discrepancy')
          },
          ...prev.day_closings
        ];
      }

      return {
        ...prev,
        day_closings,
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: payload.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: status === 'RECONCILED' ? 'DAY_END_RECONCILED' : 'DAY_END_MISMATCH_LOCK',
            before_state: payload.business_date,
            after_state: status,
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ]
      };
    });

    toast(
      status === 'RECONCILED' ? 'Day-End Cash/UPI tallied & reconciled.' : 'Mismatch detected — billing locked until Admin unlock.',
      status === 'RECONCILED' ? 'ok' : 'err'
    );
  }

  function handleResolveClosingMismatch(closingId) {
    if (!isAdmin) return;
    setDb(prev => ({
      ...prev,
      day_closings: prev.day_closings.map(c =>
        c.id === closingId ? { ...c, status: 'RECONCILED', reviewed_by: user.id, note: `${c.note} (Admin Unlocked)` } : c
      ),
      audit_logs: [
        {
          id: `LOG-${Date.now()}`,
          shop_id: activeShop.shop_id,
          actor_id: user.id,
          actor_name: user.name,
          action_type: 'DAY_END_ADMIN_UNLOCK',
          before_state: closingId,
          after_state: 'RECONCILED',
          timestamp: nowStamp()
        },
        ...prev.audit_logs
      ]
    }));
    toast('Day-End mismatch reviewed & billing unlocked.', 'ok');
  }

  // ========================================================================
  // MASTER & PAYMENT MODALS
  // ========================================================================
  function handleAddMedicinesBatch(newMeds) {
    if (!isAdmin || !Array.isArray(newMeds) || newMeds.length === 0) return;
    setDb(prev => ({
      ...prev,
      medicines: [...prev.medicines, ...newMeds]
    }));
  }

  function saveMedicineModal(e) {
    e.preventDefault();
    if (!isAdmin) return;
    const f = e.target;
    const payload = {
      name: f.medName.value.trim(),
      brand: f.brand.value.trim(),
      base_unit: f.baseUnit.value,
      tabs_per_strip: Math.max(1, Number(f.tabsPerStrip.value) || 1),
      strips_per_box: Math.max(1, Number(f.stripsPerBox.value) || 1),
      rack_id: f.rackId.value.trim().toUpperCase(),
      hsn: f.hsn.value.trim(),
      gst_rate: Number(f.gstRate.value) || 12,
      barcode: f.barcode.value.trim(),
      mrp_per_strip: Number(f.mrp.value) || 0,
      ptr_per_strip: Number(f.ptr.value) || 0,
      min_base_qty: Math.max(0, Number(f.minBase.value) || 0)
    };

    if (medModal.mode === 'edit') {
      setDb(prev => ({
        ...prev,
        medicines: prev.medicines.map(m => (m.id === medModal.data.id ? { ...m, ...payload } : m))
      }));
      toast(`Updated ${payload.name}.`, 'ok');
    } else {
      setDb(prev => ({
        ...prev,
        medicines: [...prev.medicines, { id: `MED-${Date.now().toString().slice(-4)}`, ...payload }]
      }));
      toast(`Added ${payload.name} to Medicine Master.`, 'ok');
    }
    setMedModal(null);
  }

  function savePartyModal(e) {
    e.preventDefault();
    if (!isAdmin) return;
    const f = e.target;
    const gstin = f.gstin.value.trim().toUpperCase();
    const payload = {
      name: f.partyName.value.trim(),
      type: partyModal.mode === 'edit' ? partyModal.data.type : f.partyType.value,
      mobile: f.mobile.value.trim(),
      state: f.state.value.trim(),
      stateCode: gstin.slice(0, 2) || '09',
      gstin,
      dlNo: f.dlNo.value.trim(),
      dlExpiry: f.dlExpiry.value,
      openingBalance: round2(Number(f.openingBalance.value) || 0)
    };

    if (partyModal.mode === 'edit') {
      setDb(prev => {
        const updated = prev.parties.map(p => (p.id === partyModal.data.id ? { ...p, ...payload } : p));
        return { ...prev, parties: recalcPartyBalance(updated, prev.party_ledger, partyModal.data.id) };
      });
      toast(`Updated ${payload.name}.`, 'ok');
    } else {
      setDb(prev => ({
        ...prev,
        parties: [...prev.parties, { id: `P-${Date.now().toString().slice(-4)}`, ...payload, currentBalance: payload.openingBalance }]
      }));
      toast(`Added ${payload.name} (${payload.type}).`, 'ok');
    }
    setPartyModal(null);
  }

  function savePaymentModal(e) {
    e.preventDefault();
    if (!isAdmin || !payModal) return;
    const pid = payModal.partyId;
    const dir = payModal.direction;
    const amt = round2(Number(payModal.amount) || 0);
    const mode = payModal.mode;
    const note = (payModal.note || '').trim();
    const p = db.parties.find(x => x.id === pid);
    if (!p || amt <= 0) return toast('Enter a valid amount.', 'err');

    const ref = `PAY-${db.counters.pay}`;
    setDb(prev => {
      const newLedger = [
        ...prev.party_ledger,
        {
          id: `PL-${Date.now()}`,
          shop_id: activeShop.shop_id,
          party_id: pid,
          date: TODAY,
          ref_doc: ref,
          type: `${dir === 'receive' ? 'Payment Received' : 'Payment Paid'} (${mode})`,
          debit: dir === 'pay' ? amt : 0,
          credit: dir === 'receive' ? amt : 0,
          mode,
          note
        }
      ];
      return {
        ...prev,
        party_ledger: newLedger,
        parties: recalcPartyBalance(prev.parties, newLedger, pid),
        audit_logs: [
          {
            id: `LOG-${Date.now()}`,
            shop_id: activeShop.shop_id,
            actor_id: user.id,
            actor_name: user.name,
            action_type: dir === 'receive' ? 'PAYMENT_RECEIVED' : 'PAYMENT_PAID',
            before_state: p.name,
            after_state: `${ref}: ₹${amt.toFixed(2)} (${mode})`,
            timestamp: nowStamp()
          },
          ...prev.audit_logs
        ],
        counters: { ...prev.counters, pay: prev.counters.pay + 1 }
      };
    });
    toast(`Payment ${ref} recorded for ${p.name}.`, 'ok');
    setPayModal(null);
  }

  const pendingApprovalsCount =
    db.cancel_requests.filter(c => c.shop_id === activeShop.shop_id && c.status === 'PENDING').length +
    (isAdmin
      ? db.quarantine_items.filter(q => q.shop_id === activeShop.shop_id && q.status === 'QUARANTINE').length +
        db.day_closings.filter(c => c.shop_id === activeShop.shop_id && c.status === 'MISMATCHED').length
      : 0);

  return (
    <div className="shell">
      {sidebarOpen && <div className="drawer-backdrop" onClick={() => setSidebarOpen(false)} />}

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-head">
          <div className="brand-monogram brand-monogram--sm">GP</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 13.5, lineHeight: 1.2 }}>Golden Pharma</div>
            <div className="muted" style={{ fontSize: 11 }}>Medical Wholesale</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {visibleNav.map(item => (
            <button
              key={item.id}
              type="button"
              className={`nav-btn ${currentTab === item.id ? 'active' : ''}`}
              onClick={() => navigateTo(item.id)}
            >
              <span>{item.label}</span>
              {item.id === 'closings' && (isDayEndLocked || pendingApprovalsCount > 0) && (
                <span className="nav-count">{isDayEndLocked ? 'Lock' : pendingApprovalsCount}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-foot">
          <strong style={{ color: 'var(--ink-2)', display: 'block' }}>{activeShop.name}</strong>
          <div className="mono">{activeShop.gstin}</div>
          <div className="mono">DL: {activeShop.dl_number_1}</div>
          <button type="button" className="btn-link" style={{ marginTop: 6, fontSize: 11, color: 'var(--ink-3)' }} onClick={resetDemo}>
            Reset Demo Data
          </button>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="btn btn-glass mobile-toggle" onClick={() => setSidebarOpen(true)} aria-label="Open navigation">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" d="M4 7h16M4 12h16M4 17h16" />
              </svg>
            </button>
            <span className="topbar-brand">Golden Pharma</span>
            <span className="topbar-sep">/</span>
            <h1 className="topbar-title">
              {visibleNav.find(n => n.id === currentTab)?.label || 'Overview'}
            </h1>
          </div>

          <div className="topbar-right">
            <div className="user-chip">
              <span className="user-name">{user.name}</span>
              <span className={`badge ${isAdmin ? 'badge--accent' : 'badge--neutral'}`}>{user.title}</span>
            </div>

            <button type="button" className="btn btn-glass btn--sm" onClick={() => setUser(null)}>
              Sign Out
            </button>
          </div>
        </header>

        <main className="content-scroll">
          {currentTab === 'overview' && (
            <OverviewPage
              key={activeShop.shop_id}
              db={db}
              activeShop={activeShop}
              user={user}
              isDayEndLocked={isDayEndLocked}
              pendingLockReason={pendingLockReason}
              onNavigate={navigateTo}
              onOpenDoc={setOpenDoc}
              onOpenPayment={openPaymentModal}
            />
          )}

          {currentTab === 'sales' && (
            <SalesBillPage
              key={activeShop.shop_id}
              db={db}
              activeShop={activeShop}
              user={user}
              isDayEndLocked={isDayEndLocked}
              pendingLockReason={pendingLockReason}
              onNavigate={navigateTo}
              onToggleCartonMode={val => setDb(prev => ({ ...prev, cartonBarcodeEnabled: val }))}
              onSaveSale={handleSaveSale}
              onOpenAddCustomer={() => setPartyModal({ mode: 'add', defaultType: 'Customer', data: null })}
              onOpenRenewDL={pid => {
                const p = db.parties.find(x => x.id === pid);
                if (p) setPartyModal({ mode: 'edit', defaultType: p.type, data: p });
              }}
              onOpenDoc={setOpenDoc}
              onToast={toast}
            />
          )}

          {currentTab === 'purchase' && (
            <PurchasePage
              key={activeShop.shop_id}
              db={db}
              activeShop={activeShop}
              user={user}
              onSavePurchase={handleSavePurchase}
              onReceivePendingPO={handleReceivePendingPO}
              onAddMedicinesBatch={handleAddMedicinesBatch}
              onOpenAddSupplier={() => setPartyModal({ mode: 'add', defaultType: 'Supplier', data: null })}
              onOpenAddMedicine={() => setMedModal({ mode: 'add', data: null })}
              onOpenDoc={setOpenDoc}
              onToast={toast}
            />
          )}

          {currentTab === 'inventory' && (
            <InventoryPage
              key={activeShop.shop_id}
              db={db}
              activeShop={activeShop}
              user={user}
              initialView={invInitialView}
              onClearExpired={handleClearExpired}
              onInspectQuarantine={handleInspectQuarantine}
              onOpenAddMedicine={() => setMedModal({ mode: 'add', data: null })}
              onOpenEditMedicine={m => setMedModal({ mode: 'edit', data: m })}
            />
          )}

          {currentTab === 'returns' && (
            <ReturnsAuditPage
              key={activeShop.shop_id}
              db={db}
              activeShop={activeShop}
              user={user}
              onCreateSalesReturn={handleCreateSalesReturn}
              onCreateCancelRequest={handleCreateCancelRequest}
              onTriggerBlindAudit={handleTriggerBlindAudit}
              onSubmitBlindAudit={handleSubmitBlindAudit}
              onToast={toast}
            />
          )}

          {currentTab === 'parties' && (
            <PartiesKhataPage
              key={activeShop.shop_id}
              db={db}
              user={user}
              onOpenAddParty={() => setPartyModal({ mode: 'add', defaultType: 'Customer', data: null })}
              onOpenEditParty={p => setPartyModal({ mode: 'edit', defaultType: p.type, data: p })}
              onOpenPayment={openPaymentModal}
              onOpenDoc={setOpenDoc}
              onSendOverdueReminder={invId => {
                setDb(prev => ({
                  ...prev,
                  sales_invoices: prev.sales_invoices.map(i => (i.id === invId ? { ...i, reminder_sent_at: TODAY } : i))
                }));
              }}
              onToast={toast}
            />
          )}

          {currentTab === 'closings' && (
            <ClosingsControlPage
              key={activeShop.shop_id}
              db={db}
              activeShop={activeShop}
              user={user}
              initialSubTab={closingsInitialTab}
              onSubmitDayClosing={handleSubmitDayClosing}
              onResolveClosingMismatch={handleResolveClosingMismatch}
              onReviewCancelRequest={handleReviewCancelRequest}
              onInspectQuarantine={handleInspectQuarantine}
              onOpenDoc={setOpenDoc}
            />
          )}
        </main>
      </div>

      {/* Invoice Print Modal */}
      <InvoiceModal doc={openDoc} parties={db.parties} onClose={() => setOpenDoc(null)} />

      {/* Add / Edit Medicine Modal */}
      {medModal && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setMedModal(null); }}>
          <div className="modal">
            <div className="modal-head">
              <h3 className="panel-title">{medModal.mode === 'edit' ? 'Edit Medicine Master' : 'Add New Medicine'}</h3>
              <button type="button" className="btn btn-glass btn--xs" onClick={() => setMedModal(null)}>Close</button>
            </div>
            <form onSubmit={saveMedicineModal}>
              <div className="modal-body stack-sm">
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Medicine Name</label>
                    <input name="medName" required className="input" defaultValue={medModal.data?.name || ''} />
                  </div>
                  <div className="field">
                    <label className="label">Brand / Manufacturer</label>
                    <input name="brand" required className="input" defaultValue={medModal.data?.brand || ''} />
                  </div>
                </div>
                <div className="grid-4">
                  <div className="field">
                    <label className="label">Base Unit</label>
                    <select name="baseUnit" className="select" defaultValue={medModal.data?.base_unit || 'Tablet'}>
                      <option>Tablet</option>
                      <option>Capsule</option>
                      <option>Vial</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">Tabs / Strip</label>
                    <input name="tabsPerStrip" type="number" min="1" required className="input num" defaultValue={medModal.data?.tabs_per_strip || 10} />
                  </div>
                  <div className="field">
                    <label className="label">Strips / Carton</label>
                    <input name="stripsPerBox" type="number" min="1" required className="input num" defaultValue={medModal.data?.strips_per_box || 10} />
                  </div>
                  <div className="field">
                    <label className="label">Rack ID</label>
                    <input name="rackId" required className="input mono" defaultValue={medModal.data?.rack_id || 'RACK-A01'} />
                  </div>
                </div>
                <div className="grid-4">
                  <div className="field">
                    <label className="label">HSN</label>
                    <input name="hsn" required className="input mono" defaultValue={medModal.data?.hsn || '30049099'} />
                  </div>
                  <div className="field">
                    <label className="label">GST %</label>
                    <select name="gstRate" className="select" defaultValue={medModal.data?.gst_rate || 12}>
                      <option value={0}>0%</option>
                      <option value={5}>5%</option>
                      <option value={12}>12%</option>
                      <option value={18}>18%</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">MRP / Strip (₹)</label>
                    <input name="mrp" type="number" step="0.5" required className="input num" defaultValue={medModal.data?.mrp_per_strip || 100} />
                  </div>
                  <div className="field">
                    <label className="label">PTR / Strip (₹)</label>
                    <input name="ptr" type="number" step="0.5" required className="input num" defaultValue={medModal.data?.ptr_per_strip || 75} />
                  </div>
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Barcode</label>
                    <input name="barcode" className="input mono" defaultValue={medModal.data?.barcode || `GP-${Math.floor(1000 + Math.random() * 9000)}`} />
                  </div>
                  <div className="field">
                    <label className="label">Min Alert (Base Units)</label>
                    <input name="minBase" type="number" min="0" required className="input num" defaultValue={medModal.data?.min_base_qty || 300} />
                  </div>
                </div>
              </div>
              <div className="modal-foot">
                <button type="button" className="btn btn-glass" onClick={() => setMedModal(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save Medicine</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Party Modal */}
      {partyModal && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setPartyModal(null); }}>
          <div className="modal">
            <div className="modal-head">
              <h3 className="panel-title">{partyModal.mode === 'edit' ? 'Edit Party & Drug Licence' : `Add New ${partyModal.defaultType}`}</h3>
              <button type="button" className="btn btn-glass btn--xs" onClick={() => setPartyModal(null)}>Close</button>
            </div>
            <form onSubmit={savePartyModal}>
              <div className="modal-body stack-sm">
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Party Name</label>
                    <input name="partyName" required className="input" defaultValue={partyModal.data?.name || ''} />
                  </div>
                  <div className="field">
                    <label className="label">Type</label>
                    <select
                      name="partyType"
                      className="select"
                      disabled={partyModal.mode === 'edit'}
                      defaultValue={partyModal.data?.type || partyModal.defaultType}
                    >
                      <option value="Customer">Customer</option>
                      <option value="Supplier">Supplier</option>
                    </select>
                  </div>
                </div>
                <div className="grid-3">
                  <div className="field">
                    <label className="label">Mobile</label>
                    <input name="mobile" required className="input mono" defaultValue={partyModal.data?.mobile || ''} />
                  </div>
                  <div className="field">
                    <label className="label">State</label>
                    <input name="state" required className="input" defaultValue={partyModal.data?.state || 'Uttar Pradesh'} />
                  </div>
                  <div className="field">
                    <label className="label">GSTIN</label>
                    <input name="gstin" required minLength={15} maxLength={15} className="input mono" defaultValue={partyModal.data?.gstin || '09AAECA1122K1Z1'} />
                  </div>
                </div>
                <div className="grid-3">
                  <div className="field">
                    <label className="label">Drug Licence No.</label>
                    <input name="dlNo" required className="input mono" defaultValue={partyModal.data?.dlNo || 'UP-20-77123'} />
                  </div>
                  <div className="field">
                    <label className="label">DL Expiry Date</label>
                    <input name="dlExpiry" type="date" required className="input" defaultValue={partyModal.data?.dlExpiry || addDays(TODAY, 365)} />
                  </div>
                  <div className="field">
                    <label className="label">Opening Balance (₹)</label>
                    <input name="openingBalance" type="number" step="0.01" className="input num" defaultValue={partyModal.data?.openingBalance ?? 0} />
                  </div>
                </div>
              </div>
              <div className="modal-foot">
                <button type="button" className="btn btn-glass" onClick={() => setPartyModal(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary">Save Party</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Payment Modal */}
      {payModal && (() => {
        const selectedPayParty = db.parties.find(x => x.id === payModal.partyId) || db.parties[0];
        const dueAmt = selectedPayParty ? round2(selectedPayParty.currentBalance) : 0;
        return (
          <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setPayModal(null); }}>
            <div className="modal" style={{ maxWidth: 480 }}>
              <div className="modal-head">
                <h3 className="panel-title">Record Party Payment</h3>
                <button type="button" className="btn btn-glass btn--xs" onClick={() => setPayModal(null)}>Close</button>
              </div>
              <form onSubmit={savePaymentModal}>
                <div className="modal-body stack-sm">
                  <div className="field">
                    <label className="label">Party</label>
                    <select
                      name="partyId"
                      className="select"
                      value={payModal.partyId}
                      onChange={e => {
                        const nextParty = db.parties.find(x => x.id === e.target.value);
                        if (!nextParty) return;
                        setPayModal(prev => ({
                          ...prev,
                          partyId: nextParty.id,
                          direction: nextParty.type === 'Customer' ? 'receive' : 'pay',
                          amount: nextParty.currentBalance > 0 ? round2(nextParty.currentBalance) : 500
                        }));
                      }}
                    >
                      {db.parties.map(p => (
                        <option key={p.id} value={p.id}>{p.name} ({p.type} · Bal ₹{p.currentBalance.toFixed(2)})</option>
                      ))}
                    </select>
                  </div>
                  {selectedPayParty && (
                    <div className="notice" style={{ padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="secondary" style={{ fontSize: 12 }}>
                        {selectedPayParty.type === 'Customer' ? 'Customer Receivable' : 'Supplier Payable'}:{' '}
                        <strong className={dueAmt > 0 ? 'text-danger' : 'text-ok'}>₹{dueAmt.toFixed(2)}</strong>
                      </span>
                      {dueAmt > 0 && (
                        <button
                          type="button"
                          className="btn-link"
                          onClick={() => setPayModal(prev => ({ ...prev, amount: dueAmt }))}
                        >
                          Fill Full Due
                        </button>
                      )}
                    </div>
                  )}
                  <div className="grid-2">
                    <div className="field">
                      <label className="label">Direction</label>
                      <select
                        name="direction"
                        className="select"
                        value={payModal.direction}
                        onChange={e => setPayModal(prev => ({ ...prev, direction: e.target.value }))}
                      >
                        <option value="receive">Received (From Customer)</option>
                        <option value="pay">Paid (To Supplier)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label className="label">Amount (₹)</label>
                      <input
                        name="amount"
                        type="number"
                        min="1"
                        step="0.01"
                        required
                        className="input num"
                        value={payModal.amount}
                        onChange={e => setPayModal(prev => ({ ...prev, amount: e.target.value }))}
                      />
                    </div>
                  </div>
                  <div className="grid-2">
                    <div className="field">
                      <label className="label">Mode</label>
                      <select
                        name="mode"
                        className="select"
                        value={payModal.mode}
                        onChange={e => setPayModal(prev => ({ ...prev, mode: e.target.value }))}
                      >
                        <option value="UPI">UPI</option>
                        <option value="Cash">Cash</option>
                        <option value="Bank">Bank</option>
                      </select>
                    </div>
                    <div className="field">
                      <label className="label">UTR / Note</label>
                      <input
                        name="note"
                        type="text"
                        className="input"
                        placeholder="Reference"
                        value={payModal.note}
                        onChange={e => setPayModal(prev => ({ ...prev, note: e.target.value }))}
                      />
                    </div>
                  </div>
                </div>
                <div className="modal-foot">
                  <button type="button" className="btn btn-glass" onClick={() => setPayModal(null)}>Cancel</button>
                  <button type="submit" className="btn btn-primary">Save Payment</button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      <div className="toast-stack">
        {toasts.map(t => (
          <div key={t.id} className={`toast toast--${t.type}`}>{t.msg}</div>
        ))}
      </div>
    </div>
  );
}
