import React, { useMemo, useState } from 'react';
import { fmtDate, fmtINR, round2, toBaseTablets, toStrips } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';
import { blockNonNumericKey } from '../utils/validation';
import PaginationBar, { usePagination } from './PaginationBar';

export default function ReturnsAuditPage({
  db,
  activeShop,
  user,
  onCreateSalesReturn,
  onCreateCancelRequest,
  onQueryChange,
  onToast
}) {
  const isSuper = user?.role === 'SUPERADMIN';
  const canEditReturns = !user || (!isSuper && hasPerm(user, 'edit_delete_sales'));
  const [subTab, setSubTab] = useState('returns'); // 'returns' | 'cancel'

  const postedInvoices = db.sales_invoices.filter(i => i.shop_id === activeShop.shop_id && i.status === 'POSTED');
  const qrnByReturnId = useMemo(
    () => new Map((db.quarantine_items || []).map(q => [q.return_id, q])),
    [db.quarantine_items]
  );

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
    return postedInvoices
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
  }, [postedInvoices, returnedBaseMap]);

  const [retInvId, setRetInvId] = useState(returnableInvoices[0]?.id || '');
  const selectedInv = returnableInvoices.find(i => i.id === retInvId) || returnableInvoices[0] || null;
  const [retItemIdx, setRetItemIdx] = useState(0);
  const [retCtn, setRetCtn] = useState(0);
  const [retStr, setRetStr] = useState(1);
  const [retReason, setRetReason] = useState('Damaged strip / Retailer return');

  // Cancel Request State (blocks duplicate requests for same invoice)
  const activeCancelMap = new Map(
    db.cancel_requests
      .filter(c => c.shop_id === activeShop.shop_id && (c.status === 'PENDING' || c.status === 'APPROVED'))
      .map(c => [c.doc_id, c])
  );
  const eligibleCancelInvoices = postedInvoices.filter(i => !activeCancelMap.has(i.id));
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
      .map(r => ({
        ...r,
        qStatus: qrnByReturnId.get(r.id)?.status || 'QUARANTINE'
      }));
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
      reason: retReason.trim()
    });
    setRetCtn(0);
    setRetStr(0);
  }

  function submitCancelReq(e) {
    e.preventDefault();
    if (!canEditReturns) return onToast('View only — Invoice Cancel permission is disabled by Super Admin.', 'err');
    if (!selectedCancelInv) return onToast('No eligible invoice without an active reversal request.', 'err');
    if (activeCancelMap.has(selectedCancelInv.id)) {
      return onToast(`Reversal request already exists for ${selectedCancelInv.id}. Duplicate blocked.`, 'err');
    }
    if (!cancelReason.trim()) return onToast('Mandatory reason is required for reversal requests.', 'err');
    onCreateCancelRequest(selectedCancelInv.id, cancelReason.trim());
    setCancelReason('');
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
                Returns move into Quarantine first. Stock restock &amp; customer Khata credit apply after Admin approves Quarantine.
              </p>
            </div>

            {returnableInvoices.length === 0 ? (
              <div className="notice notice--ok">All billed quantities on posted invoices have already been cleared or returned.</div>
            ) : (
              <form onSubmit={submitReturn} className="stack-md">
                <div className="grid-2">
                  <div>
                    <label className="label">Original Sales Invoice</label>
                    <select
                      className="select"
                      value={selectedInv?.id || ''}
                      onChange={e => { setRetInvId(e.target.value); setRetItemIdx(0); }}
                    >
                      {returnableInvoices.map(i => (
                        <option key={i.id} value={i.id}>{i.id} — {i.party_name} ({fmtDate(i.date)})</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="label">Billed Line Item (Batch &amp; Rate Locked)</label>
                    <select className="select" value={retItemIdx} onChange={e => setRetItemIdx(Number(e.target.value))}>
                      {(selectedInv?.items || []).map((it, idx) => {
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
                      <div className="cell-sub">Pending Credit Value</div>
                      <strong className="text-accent" style={{ fontSize: 15 }}>{fmtINR(retTotalCredit)}</strong>
                      <div className="cell-sub">{retStripsQty} / {retMaxStrips} max Strips</div>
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
                    title={canEditReturns ? 'Send return to quarantine' : 'View only — permission disabled by Super Admin'}
                  >
                    Send Return to Quarantine for Approval
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="glass-panel">
            <div className="panel-head">
              <h3 className="panel-title">Sales Returns &amp; Quarantine Status ({shopReturns.length})</h3>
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
                    <th>Quarantine Status</th>
                  </tr>
                </thead>
                <tbody>
                  {retPg.pageItems.length === 0 ? (
                    <tr><td colSpan={6} className="empty-cell">No sales returns submitted yet.</td></tr>
                  ) : (
                    retPg.pageItems.map(r => {
                      const med = db.medicines.find(m => m.id === r.medicine_id);
                      const qtyStr = med ? toStrips(r.qty_base, med) : round2(r.qty_base / 10);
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
                        <td data-label="Credit" className="num">{fmtINR(r.credit_amount)}</td>
                        <td data-label="Status">
                          <span className={`badge ${r.qStatus === 'APPROVED_RESTOCK' ? 'badge--ok' : r.qStatus === 'REJECTED_SCRAP' ? 'badge--danger' : 'badge--warn'}`}>
                            {r.qStatus === 'APPROVED_RESTOCK'
                              ? 'Approved & Restocked'
                              : r.qStatus === 'REJECTED_SCRAP'
                                ? 'Rejected / Scrap'
                                : 'Pending Admin Approval'}
                          </span>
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
            <h2 className="panel-title">Request Invoice Cancellation</h2>
            <p className="cell-sub">
              Posted bills cannot be deleted directly. Duplicate requests for the same invoice are blocked automatically.
            </p>
          </div>

          {eligibleCancelInvoices.length === 0 ? (
            <div className="notice notice--ok">
              All posted invoices either already have a pending/approved reversal request or are cleared.
            </div>
          ) : (
            <form onSubmit={submitCancelReq} className="stack-md">
              <div className="grid-2">
                <div>
                  <label className="label">Select Eligible Sales Invoice</label>
                  <select className="select" value={selectedCancelInv?.id || ''} onChange={e => setCancelInvId(e.target.value)}>
                    {eligibleCancelInvoices.map(i => (
                      <option key={i.id} value={i.id}>{i.id} — {i.party_name} ({fmtINR(i.total)})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Mandatory Reason</label>
                  <input
                    type="text"
                    className="input"
                    placeholder="e.g. Wrong customer GSTIN / duplicate order"
                    value={cancelReason}
                    onChange={e => setCancelReason(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={!canEditReturns}
                  title={canEditReturns ? 'Submit reversal request' : 'View only — permission disabled by Super Admin'}
                >
                  Submit Reversal Request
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
                      <th>Req #</th>
                      <th>Invoice</th>
                      <th>Reason</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cancelPg.pageItems.map(cr => (
                      <tr key={cr.id}>
                        <td data-label="Req #" className="mono cell-title">{cr.id}</td>
                        <td data-label="Invoice" className="mono">{cr.doc_id}</td>
                        <td data-label="Reason">{cr.reason}</td>
                        <td data-label="Status">
                          <span className={`badge ${cr.status === 'PENDING' ? 'badge--warn' : cr.status === 'APPROVED' ? 'badge--ok' : 'badge--danger'}`}>
                            {cr.status}
                          </span>
                        </td>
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
