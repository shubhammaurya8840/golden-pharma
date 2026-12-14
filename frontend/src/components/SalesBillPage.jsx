import React, { useMemo, useRef, useState } from 'react';
import {
  addDays,
  deductBatchBaseTablets,
  fmtDate,
  formatStripQty,
  fmtINR,
  getBatchTotalBase,
  getExpiryStatus,
  getFEFOBatch,
  getTodayStr,
  isDLExpired,
  round2,
  toBaseTablets,
  toStrips
} from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';
import { blockNonNumericKey } from '../utils/validation';
import PaginationBar, { usePagination } from './PaginationBar';
import PaymentModeDetails, { EMPTY_PAY_DETAILS, PAYMENT_MODE_OPTIONS } from './PaymentModeDetails';
import { CrossDeleteButton } from './ActionIcons';

const RECENT_MEDS_KEY = 'gp_recent_sale_meds';

function readRecentMedIds() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = JSON.parse(window.localStorage.getItem(RECENT_MEDS_KEY) || '[]');
    return Array.isArray(raw) ? raw.slice(0, 6) : [];
  } catch (_) {
    return [];
  }
}

export default function SalesBillPage({
  db,
  activeShop,
  user,
  isDayEndLocked,
  pendingLockReason,
  postEodInfo,
  lastAddedCustomerId = '',
  partiesEpoch = 0,
  onNavigate,
  onSaveSale,
  onQueryChange,
  onOpenAddCustomer,
  onOpenRenewDL,
  onOpenDoc,
  onToast
}) {
  const isSuper = user.role === 'SUPERADMIN';
  const canCreateSales = !isSuper && hasPerm(user, 'create_sales');
  const canManageParties = !isSuper && hasPerm(user, 'manage_parties');
  const isAdmin = isSuper || hasPerm(user, 'view_purchase_cost');
  const customers = db.parties.filter(p => p.type === 'Customer');
  const shopInvoices = db.sales_invoices.filter(i => i.shop_id === activeShop.shop_id);
  const [subTab, setSubTab] = useState(canCreateSales ? 'new' : 'history'); // 'new' | 'history'
  const [histSearch, setHistSearch] = useState('');
  const [histPartyId, setHistPartyId] = useState('');
  const [partyId, setPartyId] = useState(customers[0]?.id || '');
  const [search, setSearch] = useState('');
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [recentMedIds, setRecentMedIds] = useState(() => readRecentMedIds());
  const [items, setItems] = useState([]);
  const [receivedNow, setReceivedNow] = useState('');
  const [payMode, setPayMode] = useState('UPI');
  const [payDetails, setPayDetails] = useState(EMPTY_PAY_DETAILS);
  const searchRef = useRef(null);
  const histSearchTimerRef = useRef(null);

  React.useEffect(() => {
    if (partiesEpoch > 0 && lastAddedCustomerId && customers.some(c => c.id === lastAddedCustomerId)) {
      setPartyId(lastAddedCustomerId);
    } else if ((!partyId || !customers.some(c => c.id === partyId)) && customers[0]?.id) {
      setPartyId(customers[0].id);
    }
  }, [partiesEpoch, lastAddedCustomerId, customers]);

  const srvMode = Boolean(onQueryChange && db.pagination?.sales);
  const histQ = histSearch.trim().toLowerCase();
  const filteredHistory = useMemo(
    () =>
      srvMode
        ? shopInvoices
        : shopInvoices.filter(inv => {
            if (histPartyId && inv.party_id !== histPartyId) return false;
            return (
              !histQ ||
              inv.id.toLowerCase().includes(histQ) ||
              inv.party_name.toLowerCase().includes(histQ) ||
              inv.date.includes(histQ) ||
              inv.items.some(it => it.medicine_name.toLowerCase().includes(histQ) || it.batch_no.toLowerCase().includes(histQ))
            );
          }),
    [srvMode, shopInvoices, histQ, histPartyId]
  );
  const clientHistPg = usePagination(filteredHistory, 10);
  const histPg = srvMode
    ? {
        page: db.pagination.sales.page,
        totalPages: db.pagination.sales.totalPages,
        totalItems: db.pagination.sales.totalItems,
        pageSize: db.pagination.sales.limit,
        pageItems: filteredHistory,
        setPage: p => onQueryChange({ search: histSearch, partyId: histPartyId, page: p, limit: db.pagination.sales.limit })
      }
    : clientHistPg;

  function handleHistSearch(val) {
    setHistSearch(val);
    if (!onQueryChange) {
      clientHistPg.setPage(1);
      return;
    }
    if (histSearchTimerRef.current) clearTimeout(histSearchTimerRef.current);
    histSearchTimerRef.current = setTimeout(() => {
      onQueryChange({ search: val, partyId: histPartyId, page: 1, limit: 10 });
    }, 250);
  }

  function handleHistCustomerFilter(nextCustId) {
    setHistPartyId(nextCustId);
    if (!onQueryChange) {
      clientHistPg.setPage(1);
      return;
    }
    onQueryChange({ search: histSearch, partyId: nextCustId, page: 1, limit: 10 });
  }

  const selectedCustomer = customers.find(c => c.id === partyId) || customers[0];
  const dlExpired = selectedCustomer ? isDLExpired(selectedCustomer.dlExpiry) : true;
  const isIGST = selectedCustomer ? selectedCustomer.stateCode !== activeShop.stateCode : false;

  const frequentMedIds = useMemo(() => {
    if (Array.isArray(db.frequentMedIds) && db.frequentMedIds.length > 0) return db.frequentMedIds;
    const counts = new Map();
    for (const inv of shopInvoices) {
      if (inv.status === 'REVERSED') continue;
      for (const it of inv.items || []) {
        counts.set(it.medicine_id, (counts.get(it.medicine_id) || 0) + (Number(it.base_qty) || 1));
      }
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, 8);
  }, [db.frequentMedIds, shopInvoices]);

  const searchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) {
      const seen = new Set();
      const picks = [];
      const pushMed = (m, tag) => {
        if (!m || seen.has(m.id)) return;
        const hasStock = Boolean(getFEFOBatch(db.batches, activeShop.shop_id, m.id));
        if (!hasStock) return;
        seen.add(m.id);
        picks.push({ med: m, tag });
      };
      for (const id of recentMedIds) pushMed(db.medicines.find(m => m.id === id), 'Recent');
      for (const id of frequentMedIds) pushMed(db.medicines.find(m => m.id === id), 'Frequent');
      for (const m of db.medicines) {
        if (picks.length >= 6) break;
        pushMed(m, '');
      }
      return picks.slice(0, 6);
    }
    return db.medicines
      .filter(m =>
        m.name.toLowerCase().includes(q) ||
        m.brand.toLowerCase().includes(q) ||
        m.rack_id.toLowerCase().includes(q) ||
        (m.barcode && m.barcode.toLowerCase().includes(q)) ||
        db.batches.some(
          b => b.shop_id === activeShop.shop_id && b.medicine_id === m.id && b.carton_barcode?.toLowerCase().includes(q)
        )
      )
      .slice(0, 15)
      .map(med => ({ med, tag: '' }));
  }, [search, db.medicines, db.batches, activeShop.shop_id, recentMedIds, frequentMedIds]);

  const calcLines = useMemo(() => {
    let subtotal = 0;
    let totalGst = 0;
    let hasError = false;

    const mapped = items.map((line, idx) => {
      const med = db.medicines.find(m => m.id === line.medicine_id);
      const batch = db.batches.find(b => b.id === line.batch_id);
      const availBase = batch && med ? getBatchTotalBase(batch, med) : 0;
      const expired = batch ? getExpiryStatus(batch.expiry_date).code === 'EXPIRED' : true;

      const baseQty = med ? toBaseTablets(med, line.cartons, line.strips, line.tabs) : 0;
      const freeBase = Math.max(0, Math.floor(Number(line.free_base) || 0));
      const totalOut = baseQty + freeBase;

      const ratePerBase = Math.max(0, Number(line.rate_per_base) || 0);
      const discPct = Math.min(100, Math.max(0, Number(line.disc_pct) || 0));

      const invalid = !batch || expired || baseQty <= 0 || totalOut > availBase;
      if (invalid) hasError = true;

      const taxable = round2(baseQty * ratePerBase * (1 - discPct / 100));
      const gstAmt = round2(taxable * ((med?.gst_rate || 0) / 100));
      const amount = round2(taxable + gstAmt);

      const netRate = totalOut > 0 ? taxable / totalOut : 0;
      const belowCost = Boolean(batch && batch.cost_per_base !== null && totalOut > 0 && netRate < batch.cost_per_base);

      subtotal = round2(subtotal + taxable);
      totalGst = round2(totalGst + gstAmt);

      return { ...line, idx, med, batch, availBase, expired, baseQty, freeBase, totalOut, invalid, belowCost, taxable, gstAmt, amount };
    });

    const grandTotal = round2(subtotal + totalGst);
    const recNum = Number(receivedNow) || 0;
    const receivedInvalid = recNum < 0 || recNum > grandTotal;
    const balanceToKhata = round2(grandTotal - Math.min(grandTotal, Math.max(0, recNum)));

    return { mapped, subtotal, totalGst, grandTotal, hasError, receivedInvalid, balanceToKhata };
  }, [items, db.medicines, db.batches, receivedNow]);

  function addMedicine(medId, preferredBatchId = null, addCartons = 0, addStrips = 1) {
    const med = db.medicines.find(m => m.id === medId);
    if (!med) return;

    const existingBatchIds = items.filter(i => i.medicine_id === medId).map(i => i.batch_id);
    const batch = preferredBatchId
      ? db.batches.find(b => b.id === preferredBatchId)
      : getFEFOBatch(db.batches, activeShop.shop_id, medId, []);

    if (!batch || getExpiryStatus(batch.expiry_date).code === 'EXPIRED' || getBatchTotalBase(batch, med) <= 0) {
      onToast(`No valid non-expired stock for ${med.name} in ${activeShop.shortName}.`, 'err');
      return;
    }

    const existingIdx = items.findIndex(i => i.medicine_id === medId && i.batch_id === batch.id);
    if (existingIdx >= 0) {
      const next = [...items];
      const cur = next[existingIdx];
      const avail = getBatchTotalBase(batch, med);
      const addedBase = toBaseTablets(med, addCartons, addStrips, 0);
      const curBase = toBaseTablets(med, cur.cartons, cur.strips, cur.tabs);
      if (curBase + addedBase <= avail) {
        const nextCtn = (Number(cur.cartons) || 0) + addCartons;
        const nextStr = (Number(cur.strips) || 0) + addStrips;
        next[existingIdx] = { ...cur, cartons: nextCtn > 0 ? nextCtn : '', strips: nextStr > 0 ? nextStr : '' };
        setItems(next);
      } else {
        const nextFefo = getFEFOBatch(db.batches, activeShop.shop_id, medId, existingBatchIds);
        if (nextFefo) {
          setItems([
            ...items,
            {
              medicine_id: med.id,
              batch_id: nextFefo.id,
              cartons: addCartons > 0 ? addCartons : '',
              strips: addStrips > 0 ? addStrips : '',
              tabs: 0,
              rate_per_base: nextFefo.pts_per_base,
              disc_pct: 0
            }
          ]);
        } else {
          onToast(`Batch ${batch.batch_no} is already at maximum available stock.`, 'err');
        }
      }
    } else {
      const avail = getBatchTotalBase(batch, med);
      const initialBase = toBaseTablets(med, addCartons, addStrips, 0);
      const fitStrips = initialBase <= avail ? addStrips : Math.floor(avail / med.tabs_per_strip);
      const fitTabs = initialBase <= avail ? 0 : (fitStrips === 0 ? Math.min(avail, 5) : 0);
      const safeCtn = initialBase <= avail ? addCartons : 0;
      setItems([
        ...items,
        {
          medicine_id: med.id,
          batch_id: batch.id,
          cartons: safeCtn > 0 ? safeCtn : '',
          strips: fitStrips > 0 ? fitStrips : '',
          tabs: fitTabs,
          rate_per_base: batch.pts_per_base,
          disc_pct: 0
        }
      ]);
    }

    setRecentMedIds(prev => {
      const nextRecent = [med.id, ...prev.filter(id => id !== med.id)].slice(0, 6);
      try {
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(RECENT_MEDS_KEY, JSON.stringify(nextRecent));
        }
      } catch (_) {}
      return nextRecent;
    });

    setSearch('');
    setDropdownOpen(false);
    searchRef.current?.focus();
  }

  function tryAddByScan(rawCode) {
    const code = rawCode.trim().toLowerCase();
    if (!code) return false;
    const cartonBatch = db.batches.find(
      b => b.shop_id === activeShop.shop_id && b.carton_barcode?.toLowerCase() === code
    );
    if (cartonBatch) {
      const med = db.medicines.find(m => m.id === cartonBatch.medicine_id);
      const avail = med ? getBatchTotalBase(cartonBatch, med) : 0;
      const cartonBase = med ? toBaseTablets(med, 1, 0, 0) : 0;
      if (!med || avail < cartonBase) {
        onToast(`Batch ${cartonBatch.batch_no} has less than 1 full carton left.`, 'err');
        return true;
      }
      addMedicine(cartonBatch.medicine_id, cartonBatch.id, 1, 0);
      onToast(`Added 1 Carton (${cartonBatch.batch_no}).`, 'ok');
      return true;
    }
    return false;
  }

  function updateLine(idx, patch) {
    setItems(prev => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
  }

  function removeLine(idx) {
    setItems(prev => prev.filter((_, i) => i !== idx));
  }

  function handleSave() {
    if (isDayEndLocked) return onToast('Day-End Cash/UPI tally is pending or mismatched. Billing locked.', 'err');
    if (!selectedCustomer || dlExpired) return onToast('Customer Drug Licence expired. Cannot save bill.', 'err');
    if (calcLines.mapped.length === 0 || calcLines.hasError || calcLines.receivedInvalid) {
      return onToast('Check line quantities, stock availability, and received amount.', 'err');
    }

    try {
      const deductions = calcLines.mapped.map(l => ({
        batchId: l.batch_id,
        ...deductBatchBaseTablets(l.batch, l.med, l.baseQty),
        qtyOutBase: l.baseQty,
        medName: l.med.name,
        batchNo: l.batch.batch_no
      }));

      const today = getTodayStr();
      const invPayload = {
        shop_id: activeShop.shop_id,
        date: today,
        due_date: addDays(today, 15),
        party_id: selectedCustomer.id,
        party_name: selectedCustomer.name,
        gst_type: isIGST ? 'IGST' : 'CGST+SGST',
        subtotal: calcLines.subtotal,
        total_gst: calcLines.totalGst,
        total: calcLines.grandTotal,
        paid: round2(Math.min(calcLines.grandTotal, Math.max(0, Number(receivedNow) || 0))),
        payMode,
        payDetails: payMode === 'Cash' ? null : payDetails,
        items: calcLines.mapped.map(l => ({
          medicine_id: l.medicine_id,
          medicine_name: l.med.name,
          hsn: l.med.hsn,
          batch_id: l.batch_id,
          batch_no: l.batch.batch_no,
          expiry_date: l.batch.expiry_date,
          cartons: Number(l.cartons) || 0,
          strips: Number(l.strips) || 0,
          tabs: Number(l.tabs) || 0,
          base_qty: l.baseQty,
          rate_per_base: l.rate_per_base,
          disc_pct: l.disc_pct,
          gst_rate: l.med.gst_rate,
          taxable: l.taxable,
          gst_amt: l.gstAmt,
          amount: l.amount
        }))
      };

      onSaveSale(invPayload, deductions);
      setItems([]);
      setReceivedNow('');
      setPayDetails(EMPTY_PAY_DETAILS);
    } catch (err) {
      onToast(err.message, 'err');
    }
  }

  const canSave = canCreateSales && !isDayEndLocked && selectedCustomer && !dlExpired && calcLines.mapped.length > 0 && !calcLines.hasError && !calcLines.receivedInvalid;

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div className="seg-group">
          <button type="button" className={`seg-btn ${subTab === 'new' ? 'active' : ''}`} onClick={() => setSubTab('new')}>
            New Sales Bill
          </button>
          <button type="button" className={`seg-btn ${subTab === 'history' ? 'active' : ''}`} onClick={() => setSubTab('history')}>
            Sales History ({histPg.totalItems})
          </button>
        </div>
      </div>

      {subTab === 'history' ? (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Sales Invoice History — Full Medicine Details</h2>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 260px', justifyContent: 'flex-end' }}>
              <select
                className="select select--sm"
                style={{ width: 190, maxWidth: '100%' }}
                value={histPartyId}
                onChange={e => handleHistCustomerFilter(e.target.value)}
              >
                <option value="">All Customers</option>
                {customers.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <input
                type="text"
                className="input input--sm"
                style={{ flex: '1 1 180px', maxWidth: 240 }}
                placeholder="Search bill #, customer, medicine..."
                value={histSearch}
                onChange={e => handleHistSearch(e.target.value)}
              />
            </div>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Customer</th>
                  <th>Items</th>
                  <th>Status</th>
                  <th className="num">Total</th>
                  <th className="num">View</th>
                </tr>
              </thead>
              <tbody>
                {histPg.pageItems.length === 0 ? (
                  <tr><td colSpan={6} className="empty-cell">No matching sales invoices found.</td></tr>
                ) : (
                  histPg.pageItems.map(inv => {
                    const due = round2(inv.total - (inv.paid || 0));
                    return (
                      <tr key={inv.id}>
                        <td data-label="Invoice #" className="mono cell-title">{inv.id}<div className="cell-sub date-nowrap">{fmtDate(inv.date)}</div></td>
                        <td data-label="Customer" className="cell-title">{inv.party_name}</td>
                        <td data-label="Items">
                          {inv.items.map((it, i) => {
                            const med = db.medicines.find(m => m.id === it.medicine_id);
                            const strTotal = med ? toStrips(it.base_qty, med) : it.strips;
                            return (
                              <div key={i} style={{ fontSize: 12 }}>
                                <strong>{it.medicine_name}</strong>{' '}
                                <span className="mono secondary">({it.cartons}C·{it.strips}S · {strTotal} Str · {it.batch_no})</span>
                              </div>
                            );
                          })}
                        </td>
                        <td data-label="Status">
                          <span className={`badge ${inv.status === 'REVERSED' ? 'badge--danger' : due <= 0 ? 'badge--ok' : 'badge--warn'}`}>
                            {inv.status === 'REVERSED' ? 'REVERSED' : due <= 0 ? 'Paid' : `Due ${fmtINR(due)}`}
                          </span>
                        </td>
                        <td data-label="Total" className="num cell-title">{fmtINR(inv.total)}</td>
                        <td data-label="Invoice" className="num">
                          <button type="button" className="btn btn-tint btn--xs" onClick={() => onOpenDoc({ ...inv, docType: 'SALE' })}>
                            View
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '0 14px 12px' }}>
            <PaginationBar
              page={histPg.page}
              totalPages={histPg.totalPages}
              totalItems={histPg.totalItems}
              pageSize={histPg.pageSize}
              onPageChange={histPg.setPage}
            />
          </div>
        </div>
      ) : (
        <>
          {/* Strict Day-End Lock Guard */}
          {isDayEndLocked ? (
        <div className="notice notice--danger">
          <div>
            <strong>Billing Locked (Day-End Rule):</strong> {pendingLockReason}
          </div>
          <button type="button" className="btn btn-danger-tint btn--sm" onClick={() => onNavigate('closings')}>
            Open Day-End Closing
          </button>
        </div>
      ) : postEodInfo?.postEodMode && (
        <div className="notice notice--info">
          <div>
            <strong>Post-EOD Next Day Mode:</strong> Today&apos;s Day-End is already <strong>{postEodInfo.todayClosingStatus}</strong>. Any bill created now will automatically count in Next Business Day (<span className="mono date-nowrap">{fmtDate(postEodInfo.postEodDate)}</span>).
          </div>
        </div>
      )}

      {/* Customer & Compliance Header */}
      <div className="glass-panel panel-pad stack-md">
        <div className="grid-2" style={{ alignItems: 'center' }}>
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <label className="label" style={{ marginBottom: 0 }}>B2B Customer</label>
              {canManageParties && (
                <button type="button" className="btn-link" onClick={onOpenAddCustomer}>+ New Customer</button>
              )}
            </div>
            <select className="select" value={partyId} onChange={e => setPartyId(e.target.value)}>
              {customers.map(c => (
                <option key={c.id} value={c.id}>{c.name} — {c.state}</option>
              ))}
            </select>
          </div>

          {selectedCustomer && (
            <div className="glass-well" style={{ padding: '10px 14px', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">GSTIN &amp; Tax Split</span>
                <span className="mono" style={{ fontWeight: 600 }}>
                  {selectedCustomer.gstin}{' '}
                  <span className={`badge ${isIGST ? 'badge--warn' : 'badge--accent'}`}>
                    {isIGST ? 'IGST' : 'CGST + SGST'}
                  </span>
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">Drug Licence</span>
                <span className="mono date-nowrap" style={{ fontWeight: 600, color: dlExpired ? 'var(--danger)' : 'var(--ok)' }}>
                  {selectedCustomer.dlNo} ({dlExpired ? `Expired ${fmtDate(selectedCustomer.dlExpiry)}` : `Valid till ${fmtDate(selectedCustomer.dlExpiry)}`})
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="muted">Current Khata Balance</span>
                <strong className="num">{fmtINR(selectedCustomer.currentBalance)}</strong>
              </div>
            </div>
          )}
        </div>

        {dlExpired && selectedCustomer && (
          <div className="notice notice--danger">
            <div>
              <strong>Drug Licence Hard-Block:</strong> {selectedCustomer.name}'s Drug Licence expired on <span className="mono">{selectedCustomer.dlExpiry}</span>. Billing is blocked until renewed.
            </div>
            {canManageParties ? (
              <button type="button" className="btn btn-danger-tint btn--sm" onClick={() => onOpenRenewDL(selectedCustomer.id)}>
                Renew Drug Licence
              </button>
            ) : (
              <span style={{ fontSize: 11.5, fontWeight: 600 }}>Contact authorized staff to renew DL</span>
            )}
          </div>
        )}
      </div>

      {/* Billing Entry Table */}
      <div className="glass-panel panel-pad stack-md">
        <div className="toolbar">
          <div style={{ display: 'flex', gap: 10, flex: 1, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div className="search-picker" style={{ flex: 1, minWidth: 260 }}>
              <label className="label">Search Medicine / Rack / Barcode (Auto-FEFO)</label>
              <input
                ref={searchRef}
                type="text"
                className="input"
                placeholder="Search medicine name, rack, or scan barcode..."
                value={search}
                onFocus={() => setDropdownOpen(true)}
                onBlur={() => setTimeout(() => setDropdownOpen(false), 150)}
                onChange={e => { setSearch(e.target.value); setDropdownOpen(true); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!tryAddByScan(search) && searchMatches.length > 0) {
                      addMedicine(searchMatches[0].med.id);
                    }
                  }
                }}
              />
              {dropdownOpen && (
                <div className="search-menu">
                  {!search.trim() && searchMatches.length > 0 && (
                    <div style={{ padding: '6px 12px', fontSize: 11, fontWeight: 600, color: 'var(--ink-3)', borderBottom: '1px solid var(--line-subtle)' }}>
                      Quick Pick — Recent &amp; Frequent Medicines
                    </div>
                  )}
                  {searchMatches.length === 0 ? (
                    <div style={{ padding: '10px 12px', fontSize: 12 }} className="muted">No matching medicine found.</div>
                  ) : (
                    searchMatches.map(({ med: m, tag }) => {
                      const fefo = getFEFOBatch(db.batches, activeShop.shop_id, m.id);
                      const fefoBase = fefo ? getBatchTotalBase(fefo, m) : 0;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className="search-opt"
                          onMouseDown={e => { e.preventDefault(); addMedicine(m.id); }}
                        >
                          <div>
                            <div className="cell-title">
                              {m.name}{' '}
                              {tag && <span className={`badge ${tag === 'Recent' ? 'badge--accent' : 'badge--neutral'}`} style={{ marginLeft: 4 }}>{tag}</span>}
                            </div>
                            <div className="cell-sub mono">
                              {m.rack_id} · 1 Ctn = {m.strips_per_box} Str
                            </div>
                          </div>
                          <div style={{ textAlign: 'right' }}>
                            {fefo ? (
                              <>
                                <span className="badge badge--accent date-nowrap">FEFO: {fefo.batch_no} · Exp {fmtDate(fefo.expiry_date)}</span>
                                <div className="cell-sub">{formatStripQty(fefoBase, m)}</div>
                              </>
                            ) : (
                              <span className="badge badge--danger">No Valid Stock</span>
                            )}
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>

          </div>

          {items.length > 0 && (
            <button type="button" className="btn btn-glass btn--sm" onClick={() => { setItems([]); setReceivedNow(0); }}>
              Clear Bill
            </button>
          )}
        </div>

        {/* Clean Wholesale [Carton][Strip] Line Grid */}
        {/* Desktop Table */}
        <div className="table-well desktop-only">
          <table className="tbl tbl--entry">
            <thead>
              <tr>
                <th style={{ minWidth: 165 }}>Medicine &amp; Rack</th>
                <th style={{ minWidth: 195 }}>Batch (FEFO)</th>
                <th className="num" style={{ minWidth: 96 }}>Avail.</th>
                <th className="num" style={{ width: 82 }}>Carton</th>
                <th className="num" style={{ width: 82 }}>Strip</th>
                <th className="num" style={{ width: 96 }}>Rate/Str</th>
                <th className="num" style={{ minWidth: 92 }}>Amount</th>
                <th style={{ width: 46 }}></th>
              </tr>
            </thead>
            <tbody>
              {calcLines.mapped.length === 0 ? (
                <tr>
                  <td colSpan={8} className="empty-cell">
                    Search a medicine above to add items in Cartons &amp; Strips.
                  </td>
                </tr>
              ) : (
                calcLines.mapped.map(l => {
                  const medBatches = db.batches.filter(b => b.shop_id === activeShop.shop_id && b.medicine_id === l.medicine_id);
                  const qtyBad = l.baseQty <= 0 || l.baseQty > l.availBase;
                  const tps = Math.max(1, Number(l.med.tabs_per_strip) || 1);
                  const availStr = toStrips(l.availBase, l.med);
                  const lineStr = toStrips(l.baseQty, l.med);
                  const ratePerStrip = round2((Number(l.rate_per_base) || 0) * tps);
                  return (
                    <tr key={`${l.medicine_id}-${l.batch_id}-${l.idx}`}>
                      <td>
                        <div className="cell-title">{l.med.name}</div>
                        <div className="cell-sub mono">
                          {l.med.rack_id} · 1C={l.med.strips_per_box} Str
                        </div>
                      </td>
                      <td>
                        <select
                          className="select select--sm mono batch-sel"
                          value={l.batch_id}
                          onChange={e => {
                            const nb = db.batches.find(x => x.id === e.target.value);
                            updateLine(l.idx, { batch_id: e.target.value, rate_per_base: nb?.pts_per_base ?? l.rate_per_base });
                          }}
                        >
                          {medBatches.map(b => {
                            const st = getExpiryStatus(b.expiry_date);
                            const base = getBatchTotalBase(b, l.med);
                            const blocked = st.code === 'EXPIRED' || base <= 0;
                            return (
                              <option key={b.id} value={b.id} disabled={blocked}>
                                {b.batch_no} · {fmtDate(b.expiry_date)} {st.code === 'EXPIRED' ? '(Expired)' : `(${toStrips(base, l.med)} Str)`}
                              </option>
                            );
                          })}
                        </select>
                      </td>
                      <td className="num">
                        <div className="cell-title">{availStr} Str</div>
                        <div className="cell-sub">{formatStripQty(l.availBase, l.med)}</div>
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          className={`input input--sm num num-in ${qtyBad ? 'input-err' : ''}`}
                          value={l.cartons}
                          onKeyDown={e => blockNonNumericKey(e)}
                          onChange={e => updateLine(l.idx, { cartons: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0), tabs: 0 })}
                        />
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          min="0"
                          placeholder="0"
                          className={`input input--sm num num-in ${qtyBad ? 'input-err' : ''}`}
                          value={l.strips}
                          onKeyDown={e => blockNonNumericKey(e)}
                          onChange={e => updateLine(l.idx, { strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0), tabs: 0 })}
                        />
                        <div className="cell-sub">{lineStr} Str</div>
                      </td>
                      <td className="num">
                        <input
                          type="number"
                          min="0"
                          step="0.5"
                          placeholder="0"
                          className="input input--sm num rate-in"
                          value={ratePerStrip}
                          onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                          onChange={e => updateLine(l.idx, { rate_per_base: e.target.value === '' ? '' : round2((Number(e.target.value) || 0) / tps) })}
                        />
                        {l.belowCost && (
                          <div style={{ fontSize: 10.5, fontWeight: 600 }} className="text-warn">
                            {isAdmin ? `Below Cost (${fmtINR(round2((l.batch.cost_per_base || 0) * tps))}/Str)` : 'Below Min Margin'}
                          </div>
                        )}
                      </td>
                      <td className="num cell-title">
                        {fmtINR(l.amount)}
                        <div className="cell-sub">GST {l.med.gst_rate}%</div>
                      </td>
                      <td className="num">
                        <CrossDeleteButton onClick={() => removeLine(l.idx)} title="Remove medicine from bill" />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="mobile-only">
          {calcLines.mapped.length === 0 ? (
            <div className="glass-well empty-cell" style={{ fontSize: 12.5 }}>
              Search a medicine above to add items.
            </div>
          ) : (
            <div className="line-cards">
              {calcLines.mapped.map(l => {
                const medBatches = db.batches.filter(b => b.shop_id === activeShop.shop_id && b.medicine_id === l.medicine_id);
                const qtyBad = l.baseQty <= 0 || l.baseQty > l.availBase;
                const tps = Math.max(1, Number(l.med.tabs_per_strip) || 1);
                const availStr = toStrips(l.availBase, l.med);
                const lineStr = toStrips(l.baseQty, l.med);
                const ratePerStrip = l.rate_per_base === '' ? '' : round2((Number(l.rate_per_base) || 0) * tps);
                return (
                  <div key={`m-${l.medicine_id}-${l.batch_id}-${l.idx}`} className="line-card">
                    <div className="line-card-head">
                      <div>
                        <div className="cell-title">{l.med.name}</div>
                        <div className="cell-sub mono">{l.med.rack_id} · Avail: {availStr} Str ({formatStripQty(l.availBase, l.med)})</div>
                      </div>
                      <CrossDeleteButton onClick={() => removeLine(l.idx)} title="Remove medicine from bill" />
                    </div>

                    <div>
                      <label className="label">Batch (FEFO)</label>
                      <select
                        className="select select--sm mono"
                        value={l.batch_id}
                        onChange={e => {
                          const nb = db.batches.find(x => x.id === e.target.value);
                          updateLine(l.idx, { batch_id: e.target.value, rate_per_base: nb?.pts_per_base ?? l.rate_per_base });
                        }}
                      >
                        {medBatches.map(b => {
                          const st = getExpiryStatus(b.expiry_date);
                          const base = getBatchTotalBase(b, l.med);
                          const blocked = st.code === 'EXPIRED' || base <= 0;
                          return (
                            <option key={b.id} value={b.id} disabled={blocked}>
                              {b.batch_no} · {fmtDate(b.expiry_date)} {st.code === 'EXPIRED' ? '(Expired)' : `(${toStrips(base, l.med)} Str)`}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    <div className="grid-2">
                      <div>
                        <label className="label">Cartons</label>
                        <input type="number" min="0" placeholder="0" className={`input input--sm num ${qtyBad ? 'input-err' : ''}`} value={l.cartons} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateLine(l.idx, { cartons: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0), tabs: 0 })} />
                      </div>
                      <div>
                        <label className="label">Strips ({lineStr} Str)</label>
                        <input type="number" min="0" placeholder="0" className={`input input--sm num ${qtyBad ? 'input-err' : ''}`} value={l.strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateLine(l.idx, { strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0), tabs: 0 })} />
                      </div>
                    </div>

                    <div>
                      <label className="label">Rate / Strip (₹)</label>
                      <input type="number" min="0" step="0.5" placeholder="0" className="input input--sm num" value={ratePerStrip} onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })} onChange={e => updateLine(l.idx, { rate_per_base: e.target.value === '' ? '' : round2((Number(e.target.value) || 0) / tps) })} />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTop: '1px solid var(--line-subtle)' }}>
                      <span className="cell-sub">GST {l.med.gst_rate}% {l.belowCost ? '· Below Margin' : ''}</span>
                      <strong>{fmtINR(l.amount)}</strong>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Bottom Payment & Totals */}
        <div className="grid-2" style={{ alignItems: 'start' }}>
          <div className="glass-well" style={{ padding: '14px 16px' }} >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong style={{ fontSize: 12.5 }}>Collection at Billing (Optional)</strong>
              {calcLines.grandTotal > 0 && (
                <button type="button" className="btn-link" onClick={() => setReceivedNow(calcLines.grandTotal)}>
                  Full Paid
                </button>
              )}
            </div>
            <div className="grid-2" style={{ gap: 10 }}>
              <div>
                <label className="label">Received Now (₹)</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="0"
                  className={`input input--sm num ${calcLines.receivedInvalid ? 'input-err' : ''}`}
                  value={receivedNow}
                  onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                  onChange={e => setReceivedNow(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Mode</label>
                <select
                  className="select select--sm"
                  value={payMode}
                  onChange={e => {
                    setPayMode(e.target.value);
                    setPayDetails(EMPTY_PAY_DETAILS);
                  }}
                >
                  {PAYMENT_MODE_OPTIONS.map(m => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
            </div>
            <PaymentModeDetails mode={payMode} details={payDetails} onChange={setPayDetails} compact />
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--line-subtle)', fontSize: 12.5 }}>
              <span className="secondary">Added to Customer Khata (Due 15d)</span>
              <strong className="num">{fmtINR(calcLines.balanceToKhata)}</strong>
            </div>
          </div>

          <div className="glass-well" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 7, fontSize: 12.5 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span className="secondary">Taxable Subtotal</span>
              <strong className="num">{fmtINR(calcLines.subtotal)}</strong>
            </div>
            {isIGST ? (
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span className="secondary">IGST (Inter-State)</span>
                <strong className="num">{fmtINR(calcLines.totalGst)}</strong>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span className="secondary">CGST (Intra-State)</span>
                  <strong className="num">{fmtINR(calcLines.totalGst / 2)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span className="secondary">SGST (Intra-State)</span>
                  <strong className="num">{fmtINR(calcLines.totalGst / 2)}</strong>
                </div>
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, fontWeight: 700, paddingTop: 8, borderTop: '1px solid var(--line-subtle)' }}>
              <span>Grand Total</span>
              <span className="num">{fmtINR(calcLines.grandTotal)}</span>
            </div>
            <button
              type="button"
              className="btn btn-primary btn--full"
              style={{ marginTop: 6 }}
              disabled={!canSave}
              title={!canCreateSales ? 'Billing edit permission disabled by Super Admin' : ''}
              onClick={handleSave}
            >
              {canCreateSales ? 'Save & Print Tax Invoice' : 'Save Disabled (View Only)'}
            </button>
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
