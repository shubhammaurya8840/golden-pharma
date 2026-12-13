import React, { useMemo, useRef, useState } from 'react';
import { fmtDate, fmtINR, round2, toBaseTablets, toStrips } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';
import { blockNonNumericKey } from '../utils/validation';
import PaginationBar, { usePagination } from './PaginationBar';

function CustomerBillPicker({
  customers,
  bills,
  selectedPartyId,
  searchQuery,
  selectedBillId,
  loadingLookup,
  onSelectParty,
  onSearchChange,
  onSelectBill,
  onViewBill,
  emptyMessage
}) {
  return (
    <div className="glass-well stack-sm" style={{ padding: '12px 14px' }}>
      <div className="toolbar" style={{ gap: 8 }}>
        <div>
          <strong style={{ fontSize: 13 }}>1. Find Customer or Search Sales Bill</strong>
          <div className="cell-sub">Click a customer to see only their bills, or search by bill number / name / mobile</div>
        </div>
        <div style={{ display: 'flex', gap: 6, flex: '1 1 240px', maxWidth: 340 }}>
          <input
            type="text"
            className="input input--sm"
            placeholder="Search customer, phone, or INV-..."
            value={searchQuery}
            onChange={e => onSearchChange(e.target.value)}
          />
          {(selectedPartyId || searchQuery) && (
            <button
              type="button"
              className="btn btn-glass btn--xs"
              onClick={() => {
                onSelectParty('');
                onSearchChange('');
              }}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Customer Quick Filter Pills */}
      {customers.length > 0 && (
        <div className="pill-group" style={{ maxHeight: 82, overflowY: 'auto', paddingBottom: 2 }}>
          <button
            type="button"
            className={`pill-btn ${!selectedPartyId ? 'active' : ''}`}
            onClick={() => onSelectParty('')}
          >
            All Customers ({customers.length})
          </button>
          {customers.map(c => (
            <button
              key={c.id}
              type="button"
              className={`pill-btn ${selectedPartyId === c.id ? 'active' : ''}`}
              onClick={() => onSelectParty(c.id)}
            >
              {c.name} ({c.bill_count})
            </button>
          ))}
        </div>
      )}

      {/* Matching Customer Sales Bills */}
      {loadingLookup ? (
        <div className="cell-sub" style={{ padding: '10px 4px' }}>Loading customer bills...</div>
      ) : bills.length === 0 ? (
        <div className="notice notice--ok" style={{ padding: '8px 12px' }}>
          {emptyMessage}
        </div>
      ) : (
        <div className="bill-pick-list">
          {bills.map(inv => {
            const isSel = selectedBillId === inv.id;
            return (
              <div
                key={inv.id}
                role="button"
                tabIndex={0}
                className={`bill-pick-row ${isSel ? 'selected' : ''}`}
                onClick={() => onSelectBill(inv.id)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectBill(inv.id);
                  }
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className="mono cell-title" style={{ color: 'var(--accent)' }}>{inv.id}</span>
                    <span className="cell-title">{inv.party_name}</span>
                    <span className="cell-sub mono date-nowrap">{fmtDate(inv.date)}</span>
                  </div>
                  <div className="cell-sub" style={{ marginTop: 2 }}>
                    {(inv.items || []).map(it => it.medicine_name).join(', ') || 'Sales invoice'}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                  <strong className="num">{fmtINR(inv.total)}</strong>
                  {onViewBill && (
                    <button
                      type="button"
                      className="btn btn-glass btn--xs"
                      onClick={e => {
                        e.stopPropagation();
                        onViewBill({ ...inv, docType: 'SALE' });
                      }}
                    >
                      Bill
                    </button>
                  )}
                  <span className={`badge ${isSel ? 'badge--accent' : 'badge--neutral'}`}>
                    {isSel ? 'Selected' : 'Select'}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function ReturnsAuditPage({
  db,
  activeShop,
  user,
  onCreateSalesReturn,
  onCreateCancelRequest,
  onInspectQuarantine,
  onReviewCancelRequest,
  onOpenDoc,
  onLookupReturnInvoices,
  onQueryChange,
  onToast
}) {
  const isSuper = user?.role === 'SUPERADMIN';
  const canApprove = !isSuper && hasPerm(user, 'approve_requests');
  const canEditReturns = !user || (!isSuper && hasPerm(user, 'edit_delete_sales'));
  const [subTab, setSubTab] = useState('returns'); // 'returns' | 'cancel'

  // Lookup state (allows customer-first search across 1000+ sales bills cleanly)
  const [selectedPartyId, setSelectedPartyId] = useState('');
  const [billSearch, setBillSearch] = useState('');
  const [lookupResult, setLookupResult] = useState(null);
  const [loadingLookup, setLoadingLookup] = useState(false);
  const lookupTimerRef = useRef(null);
  const lookupReqRef = useRef(0);

  function triggerLookup(nextPartyId, nextSearch, immediate = false) {
    if (!onLookupReturnInvoices) return;
    if (lookupTimerRef.current) clearTimeout(lookupTimerRef.current);

    const run = async () => {
      const reqId = ++lookupReqRef.current;
      setLoadingLookup(true);
      try {
        const res = await onLookupReturnInvoices({ partyId: nextPartyId, search: nextSearch });
        if (lookupReqRef.current === reqId) {
          setLookupResult(res);
        }
      } catch (_) {
      } finally {
        if (lookupReqRef.current === reqId) setLoadingLookup(false);
      }
    };

    if (immediate) run();
    else lookupTimerRef.current = setTimeout(run, 220);
  }

  function handleSelectParty(pid) {
    setSelectedPartyId(pid);
    setRetItemIdx(0);
    triggerLookup(pid, billSearch, true);
  }

  function handleBillSearchChange(val) {
    setBillSearch(val);
    setRetItemIdx(0);
    triggerLookup(selectedPartyId, val, false);
  }

  const rawInvoices = lookupResult?.sales_invoices || db.sales_invoices;
  const postedInvoices = useMemo(
    () => (rawInvoices || []).filter(i => i.shop_id === activeShop.shop_id && i.status === 'POSTED'),
    [rawInvoices, activeShop.shop_id]
  );

  const qrnByReturnId = useMemo(
    () => new Map((db.quarantine_items || []).map(q => [q.return_id, q])),
    [db.quarantine_items]
  );

  // Build clickable Customer filter list from server returnCustomers or fallback in-memory invoices
  const customerList = useMemo(() => {
    if (lookupResult?.returnCustomers) return lookupResult.returnCustomers;
    if (db.returnCustomers && db.returnCustomers.length > 0) return db.returnCustomers;
    const map = new Map();
    for (const inv of db.sales_invoices || []) {
      if (inv.shop_id !== activeShop.shop_id || inv.status !== 'POSTED') continue;
      const cur = map.get(inv.party_id) || { id: inv.party_id, name: inv.party_name, mobile: '', bill_count: 0 };
      cur.bill_count += 1;
      map.set(inv.party_id, cur);
    }
    return [...map.values()];
  }, [lookupResult, db.returnCustomers, db.sales_invoices, activeShop.shop_id]);

  // Apply client filter smoothly too so SSR / offline / immediate feedback always matches
  const filteredPostedInvoices = useMemo(() => {
    const q = billSearch.trim().toLowerCase();
    return postedInvoices.filter(inv => {
      if (selectedPartyId && inv.party_id !== selectedPartyId) return false;
      if (!q) return true;
      return (
        inv.id.toLowerCase().includes(q) ||
        inv.party_name.toLowerCase().includes(q) ||
        String(inv.date || '').includes(q) ||
        (inv.items || []).some(it => it.medicine_name.toLowerCase().includes(q))
      );
    });
  }, [postedInvoices, selectedPartyId, billSearch]);

  // Map invoice_batch_id -> already returned qty excluding rejected/scrapped returns
  const returnedBaseMap = useMemo(() => {
    const map = new Map();
    for (const r of db.sales_returns || []) {
      const q = qrnByReturnId.get(r.id);
      if (q && q.status === 'REJECTED_SCRAP') continue;
      const key = `${r.sales_invoice_id}::${r.batch_id}`;
      map.set(key, (map.get(key) || 0) + Number(r.qty_base || 0));
    }
    return map;
  }, [db.sales_returns, qrnByReturnId]);

  const returnableInvoices = useMemo(() => {
    return filteredPostedInvoices
      .map(inv => {
        const itemsWithRem = (inv.items || [])
          .map(it => {
            const used = returnedBaseMap.get(`${inv.id}::${it.batch_id}`) || 0;
            const remainingBase = Math.max(0, Number(it.base_qty || 0) - used);
            return { ...it, remainingBase };
          })
          .filter(it => it.remainingBase > 0);
        return { ...inv, items: itemsWithRem };
      })
      .filter(inv => inv.items.length > 0);
  }, [filteredPostedInvoices, returnedBaseMap]);

  const [retInvId, setRetInvId] = useState(returnableInvoices[0]?.id || '');
  const selectedInv = returnableInvoices.find(i => i.id === retInvId) || returnableInvoices[0] || null;
  const [retItemIdx, setRetItemIdx] = useState(0);
  const [retCtn, setRetCtn] = useState(0);
  const [retStr, setRetStr] = useState(1);
  const [retReason, setRetReason] = useState('Customer return');
  const [disposition, setDisposition] = useState('RESTOCK'); // 'RESTOCK' | 'SCRAP'

  // Cancel Request State (blocks duplicate requests for same invoice)
  const activeCancelMap = new Map(
    db.cancel_requests
      .filter(c => c.shop_id === activeShop.shop_id && (c.status === 'PENDING' || c.status === 'APPROVED'))
      .map(c => [c.doc_id, c])
  );
  const eligibleCancelInvoices = filteredPostedInvoices.filter(i => !activeCancelMap.has(i.id));
  const [cancelInvId, setCancelInvId] = useState(eligibleCancelInvoices[0]?.id || '');
  const selectedCancelInv = eligibleCancelInvoices.find(i => i.id === cancelInvId) || eligibleCancelInvoices[0] || null;
  const [cancelReason, setCancelReason] = useState('');

  const retLine = selectedInv?.items?.[retItemIdx] || selectedInv?.items?.[0];
  const retMed = retLine ? db.medicines.find(m => m.id === retLine.medicine_id) : null;
  const retBaseQty = retMed ? toBaseTablets(retMed, retCtn, retStr, 0) : 0;
  const retStripsQty = retMed ? toStrips(retBaseQty, retMed) : 0;
  const retMaxStrips = retMed && retLine ? toStrips(retLine.remainingBase, retMed) : 0;
  const retUnitEff = retLine ? retLine.rate_per_base * (1 - (retLine.disc_pct || 0) / 100) : 0;
  const retTaxable = round2(retBaseQty * retUnitEff);
  const retGst = round2(retTaxable * ((retLine?.gst_rate || 0) / 100));
  const retTotalCredit = round2(retTaxable + retGst);

  const shopReturns = useMemo(() => {
    return (db.sales_returns || [])
      .filter(r => r.shop_id === activeShop.shop_id)
      .map(r => {
        const q = qrnByReturnId.get(r.id);
        return {
          ...r,
          qrnId: q?.id || null,
          qStatus: q?.status || 'QUARANTINE'
        };
      });
  }, [db.sales_returns, activeShop.shop_id, qrnByReturnId]);

  const clientRetPg = usePagination(shopReturns, 10);
  const clientCancelPg = usePagination(db.cancel_requests || [], 10);
  const srvMode = Boolean(onQueryChange && db.pagination?.returns);
  const retPg = srvMode
    ? { page: db.pagination.returns.page, totalPages: db.pagination.returns.totalPages, totalItems: db.pagination.returns.totalItems, pageSize: db.pagination.returns.limit, pageItems: shopReturns, setPage: p => onQueryChange({ subTab, page: p, limit: db.pagination.returns.limit }) }
    : clientRetPg;
  const cancelPg = srvMode && db.pagination.cancels
    ? { page: db.pagination.cancels.page, totalPages: db.pagination.cancels.totalPages, totalItems: db.pagination.cancels.totalItems, pageSize: db.pagination.cancels.limit, pageItems: db.cancel_requests || [], setPage: p => onQueryChange({ subTab, page: p, limit: db.pagination.cancels.limit }) }
    : clientCancelPg;

  function submitReturn(e) {
    e.preventDefault();
    if (!canEditReturns) return onToast('View only — Sales Return permission is disabled by Super Admin.', 'err');
    if (!selectedInv || !retLine || !retMed) return;
    if (retBaseQty <= 0) return onToast('Enter valid return quantity.', 'err');
    if (retBaseQty > retLine.remainingBase) {
      return onToast(`Cannot return more than ${retMaxStrips} Strips left on this bill.`, 'err');
    }
    if (!retReason.trim()) return onToast('Enter a reason for the sales return.', 'err');

    onCreateSalesReturn({
      shop_id: activeShop.shop_id,
      sales_invoice_id: selectedInv.id,
      party_id: selectedInv.party_id,
      party_name: selectedInv.party_name,
      medicine_id: retLine.medicine_id,
      medicine_name: retLine.medicine_name,
      batch_id: retLine.batch_id,
      batch_no: retLine.batch_no,
      expiry_date: retLine.expiry_date,
      qty_base: retBaseQty,
      original_rate_per_base: retUnitEff,
      gst_rate: retLine.gst_rate,
      credit_amount: retTotalCredit,
      reason: retReason.trim(),
      disposition: canApprove ? disposition : 'RESTOCK'
    });
    setRetCtn(0);
    setRetStr(1);
    setLookupResult(null);
  }

  function submitCancelReq(e) {
    e.preventDefault();
    if (!canEditReturns) return onToast('View only — Invoice Cancel permission is disabled by Super Admin.', 'err');
    if (!selectedCancelInv) return onToast('Select an eligible invoice first.', 'err');
    if (activeCancelMap.has(selectedCancelInv.id)) {
      return onToast(`Cancel request already exists for ${selectedCancelInv.id}.`, 'err');
    }
    if (!cancelReason.trim()) return onToast('Enter a reason to cancel this bill.', 'err');
    onCreateCancelRequest(selectedCancelInv.id, cancelReason.trim());
    setCancelReason('');
    setLookupResult(null);
  }

  return (
    <div className="container stack-md">
      <div className="seg-group" style={{ alignSelf: 'flex-start' }}>
        <button
          type="button"
          className={`seg-btn ${subTab === 'returns' ? 'active' : ''}`}
          onClick={() => {
            setSubTab('returns');
            if (onQueryChange) onQueryChange({ subTab: 'returns', page: 1, limit: 10 });
          }}
        >
          Sales Return ({retPg.totalItems})
        </button>
        <button
          type="button"
          className={`seg-btn ${subTab === 'cancel' ? 'active' : ''}`}
          onClick={() => {
            setSubTab('cancel');
            if (onQueryChange) onQueryChange({ subTab: 'cancel', page: 1, limit: 10 });
          }}
        >
          Cancel Invoice
        </button>
      </div>

      {subTab === 'returns' && (
        <div className="stack-md">
          <div className="glass-panel panel-pad stack-md">
            <div>
              <h2 className="panel-title">Sales Return</h2>
              <p className="cell-sub">
                {canApprove
                  ? 'Pick a customer & bill to process a return directly — stock and customer balance update immediately (no extra approval needed).'
                  : 'Pick a customer & bill to send a return request to Admin.'}
              </p>
            </div>

            <CustomerBillPicker
              customers={customerList}
              bills={returnableInvoices}
              selectedPartyId={selectedPartyId}
              searchQuery={billSearch}
              selectedBillId={selectedInv?.id || ''}
              loadingLookup={loadingLookup}
              onSelectParty={handleSelectParty}
              onSearchChange={handleBillSearchChange}
              onSelectBill={id => {
                setRetInvId(id);
                setRetItemIdx(0);
              }}
              onViewBill={onOpenDoc}
              emptyMessage={selectedPartyId || billSearch ? 'No returnable bills found for this customer / search.' : 'All billed items have already been cleared or returned.'}
            />

            {selectedInv && (
              <form onSubmit={submitReturn} className="stack-md">
                <div className="notice notice--ok" style={{ padding: '8px 12px' }}>
                  <span>
                    Selected Bill: <strong className="mono">{selectedInv.id}</strong> — <strong>{selectedInv.party_name}</strong>{' '}
                    <span className="cell-sub">({fmtDate(selectedInv.date)})</span>
                  </span>
                  <strong>{fmtINR(selectedInv.total)}</strong>
                </div>

                <div className="field" style={{ marginBottom: 0 }}>
                  <label className="label">2. Pick Medicine from Bill</label>
                  <select className="select" value={retItemIdx} onChange={e => setRetItemIdx(Number(e.target.value))}>
                    {(selectedInv.items || []).map((it, idx) => {
                      const med = db.medicines.find(m => m.id === it.medicine_id);
                      const remStr = med ? toStrips(it.remainingBase, med) : it.remainingBase;
                      const rateStr = med ? round2(it.rate_per_base * (med.tabs_per_strip || 1)) : it.rate_per_base;
                      return (
                        <option key={idx} value={idx}>
                          {it.medicine_name} · Batch {it.batch_no} ({remStr} Str left @ {fmtINR(rateStr)}/Str)
                        </option>
                      );
                    })}
                  </select>
                </div>

                {retLine && retMed && (
                  <div className="grid-3">
                    <div>
                      <label className="label">Return Cartons (1C = {retMed.strips_per_box} Str)</label>
                      <input type="number" min="0" className="input num" value={retCtn} onKeyDown={e => blockNonNumericKey(e)} onChange={e => setRetCtn(Number(e.target.value) || 0)} />
                    </div>
                    <div>
                      <label className="label">Return Strips</label>
                      <input type="number" min="0" className="input num" value={retStr} onKeyDown={e => blockNonNumericKey(e)} onChange={e => setRetStr(Number(e.target.value) || 0)} />
                    </div>
                    <div className="glass-well" style={{ padding: '8px 12px' }}>
                      <div className="cell-sub">{canApprove && disposition === 'RESTOCK' ? 'Credit to Customer' : 'Return Value'}</div>
                      <strong className="text-accent" style={{ fontSize: 15 }}>
                        {canApprove && disposition === 'SCRAP' ? '₹0.00 (Scrap)' : fmtINR(retTotalCredit)}
                      </strong>
                      <div className="cell-sub">{retStripsQty} / {retMaxStrips} max Strips</div>
                    </div>
                  </div>
                )}

                {canApprove && (
                  <div>
                    <label className="label">Stock Condition</label>
                    <div className="pill-group">
                      <button
                        type="button"
                        className={`pill-btn ${disposition === 'RESTOCK' ? 'active' : ''}`}
                        onClick={() => setDisposition('RESTOCK')}
                      >
                        Good Stock — Restock &amp; Credit Customer
                      </button>
                      <button
                        type="button"
                        className={`pill-btn ${disposition === 'SCRAP' ? 'active' : ''}`}
                        onClick={() => setDisposition('SCRAP')}
                      >
                        Damaged / Scrap — Discard (No Restock)
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <label className="label">Return Reason</label>
                  <input type="text" className="input" value={retReason} onChange={e => setRetReason(e.target.value)} required />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={!canEditReturns}
                    title={canEditReturns ? 'Process return' : 'View only — permission disabled by Super Admin'}
                  >
                    {canApprove ? 'Complete Sales Return' : 'Submit Return Request'}
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="glass-panel">
            <div className="panel-head">
              <h3 className="panel-title">Sales Return History ({retPg.totalItems})</h3>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Return # / Date</th>
                    <th>Invoice &amp; Customer</th>
                    <th>Medicine &amp; Batch</th>
                    <th className="num">Qty</th>
                    <th className="num">Credit</th>
                    <th>Status</th>
                    {canApprove && <th className="num">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {retPg.pageItems.length === 0 ? (
                    <tr><td colSpan={canApprove ? 7 : 6} className="empty-cell">No sales returns submitted yet.</td></tr>
                  ) : (
                    retPg.pageItems.map(r => {
                      const med = db.medicines.find(m => m.id === r.medicine_id);
                      const qtyStr = med ? toStrips(r.qty_base, med) : round2(r.qty_base / 10);
                      const isPending = r.qStatus === 'QUARANTINE';
                      return (
                        <tr key={r.id}>
                          <td data-label="Return #">
                            <div className="mono cell-title">{r.id}</div>
                            <div className="cell-sub mono date-nowrap">{fmtDate(r.date)}</div>
                          </td>
                          <td data-label="Invoice">
                            <div className="mono cell-title">{r.sales_invoice_id}</div>
                            <div className="cell-sub">{r.party_name}</div>
                          </td>
                          <td data-label="Medicine">
                            <div className="cell-title">{r.medicine_name}</div>
                            <div className="cell-sub mono">{r.batch_no}</div>
                          </td>
                          <td data-label="Qty" className="num cell-title">{qtyStr} Str</td>
                          <td data-label="Credit" className="num">
                            {r.qStatus === 'REJECTED_SCRAP' ? '—' : fmtINR(r.credit_amount)}
                          </td>
                          <td data-label="Status">
                            <span className={`badge ${r.qStatus === 'APPROVED_RESTOCK' ? 'badge--ok' : r.qStatus === 'REJECTED_SCRAP' ? 'badge--danger' : 'badge--warn'}`}>
                              {r.qStatus === 'APPROVED_RESTOCK'
                                ? 'Restocked & Credited'
                                : r.qStatus === 'REJECTED_SCRAP'
                                  ? 'Damaged / Discarded'
                                  : 'Waiting Approval'}
                            </span>
                          </td>
                          {canApprove && (
                            <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                              {isPending && r.qrnId && onInspectQuarantine ? (
                                <div style={{ display: 'inline-flex', gap: 6 }}>
                                  <button type="button" className="btn btn-primary btn--xs" onClick={() => onInspectQuarantine(r.qrnId, true)}>
                                    Approve
                                  </button>
                                  <button type="button" className="btn btn-danger-tint btn--xs" onClick={() => onInspectQuarantine(r.qrnId, false)}>
                                    Reject
                                  </button>
                                </div>
                              ) : (
                                <span className="cell-sub">—</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <div style={{ padding: '0 14px 12px' }}>
              <PaginationBar
                page={retPg.page}
                totalPages={retPg.totalPages}
                totalItems={retPg.totalItems}
                pageSize={retPg.pageSize}
                onPageChange={retPg.setPage}
              />
            </div>
          </div>
        </div>
      )}

      {subTab === 'cancel' && (
        <div className="glass-panel panel-pad stack-md">
          <div>
            <h2 className="panel-title">{canApprove ? 'Cancel Sales Invoice' : 'Request Invoice Cancellation'}</h2>
            <p className="cell-sub">
              {canApprove
                ? 'Pick a customer & bill to cancel an invoice immediately — stock and customer balance revert automatically.'
                : 'Pick a customer & bill to submit a cancellation request for Admin approval.'}
            </p>
          </div>

          <CustomerBillPicker
            customers={customerList}
            bills={eligibleCancelInvoices}
            selectedPartyId={selectedPartyId}
            searchQuery={billSearch}
            selectedBillId={selectedCancelInv?.id || ''}
            loadingLookup={loadingLookup}
            onSelectParty={handleSelectParty}
            onSearchChange={handleBillSearchChange}
            onSelectBill={id => setCancelInvId(id)}
            onViewBill={onOpenDoc}
            emptyMessage={selectedPartyId || billSearch ? 'No active sales bills found for this customer / search.' : 'All active invoices have already been cancelled or requested.'}
          />

          {selectedCancelInv && (
            <form onSubmit={submitCancelReq} className="stack-md">
              <div className="notice notice--warn" style={{ padding: '8px 12px' }}>
                <span>
                  Bill Selected: <strong className="mono">{selectedCancelInv.id}</strong> — <strong>{selectedCancelInv.party_name}</strong>{' '}
                  <span className="cell-sub">({fmtDate(selectedCancelInv.date)})</span>
                </span>
                <strong>{fmtINR(selectedCancelInv.total)}</strong>
              </div>

              <div>
                <label className="label">Reason for Cancellation</label>
                <input
                  type="text"
                  className="input"
                  placeholder="e.g. Wrong customer GSTIN / duplicate bill"
                  value={cancelReason}
                  onChange={e => setCancelReason(e.target.value)}
                  required
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!canEditReturns}
                  title={canEditReturns ? 'Cancel bill' : 'View only — permission disabled by Super Admin'}
                >
                  {canApprove ? 'Cancel Invoice & Restore Stock' : 'Submit Cancel Request'}
                </button>
              </div>
            </form>
          )}

          {db.cancel_requests.length > 0 && (
            <>
              <div className="table-wrap" style={{ marginTop: 8 }}>
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Ref #</th>
                      <th>Invoice</th>
                      <th>Reason</th>
                      <th>Status</th>
                      {canApprove && <th className="num">Action</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {cancelPg.pageItems.map(cr => (
                      <tr key={cr.id}>
                        <td data-label="Ref #" className="mono cell-title">{cr.id}</td>
                        <td data-label="Invoice" className="mono">{cr.doc_id}</td>
                        <td data-label="Reason">{cr.reason}</td>
                        <td data-label="Status">
                          <span className={`badge ${cr.status === 'PENDING' ? 'badge--warn' : cr.status === 'APPROVED' ? 'badge--ok' : 'badge--danger'}`}>
                            {cr.status === 'APPROVED' ? 'Cancelled & Restored' : cr.status === 'REJECTED' ? 'Rejected' : 'Waiting Approval'}
                          </span>
                        </td>
                        {canApprove && (
                          <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                            {cr.status === 'PENDING' && onReviewCancelRequest ? (
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                <button type="button" className="btn btn-primary btn--xs" onClick={() => onReviewCancelRequest(cr.id, true)}>
                                  Approve Cancel
                                </button>
                                <button type="button" className="btn btn-danger-tint btn--xs" onClick={() => onReviewCancelRequest(cr.id, false)}>
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="cell-sub">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                page={cancelPg.page}
                totalPages={cancelPg.totalPages}
                totalItems={cancelPg.totalItems}
                pageSize={cancelPg.pageSize}
                onPageChange={cancelPg.setPage}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
