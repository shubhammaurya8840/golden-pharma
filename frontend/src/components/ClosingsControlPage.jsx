import React, { useState } from 'react';
import { TODAY, fmtINR, round2 } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';

export default function ClosingsControlPage({
  db,
  activeShop,
  user,
  initialSubTab,
  onSubmitDayClosing,
  onResolveClosingMismatch,
  onReviewCancelRequest,
  onInspectQuarantine,
  onOpenDoc
}) {
  const isSuper = user.role === 'SUPERADMIN';
  const canApprove = !isSuper && hasPerm(user, 'approve_requests');
  const canSubmitEod = !isSuper && hasPerm(user, 'submit_eod');

  const [subTab, setSubTab] = useState(
    initialSubTab === 'approvals' && canApprove ? 'approvals' : 'closing'
  ); // 'closing' | 'approvals'

  React.useEffect(() => {
    if (initialSubTab === 'approvals' && canApprove) {
      setSubTab('approvals');
    } else if (!canApprove && subTab === 'approvals') {
      setSubTab('closing');
    }
  }, [initialSubTab, canApprove]);

  const shopClosings = db.day_closings.filter(c => c.shop_id === activeShop.shop_id);
  const pendingPriorClosing = shopClosings.find(
    c => c.business_date < TODAY && (c.status === 'PENDING' || c.status === 'MISMATCHED')
  );
  const todayClosing = shopClosings.find(c => c.business_date === TODAY);
  const targetClosing = pendingPriorClosing || todayClosing;

  const todayCashSys = db.party_ledger
    .filter(l => l.shop_id === activeShop.shop_id && l.date === TODAY && l.mode === 'Cash')
    .reduce((s, l) => s + l.credit - l.debit, 0);
  const todayUpiSys = db.party_ledger
    .filter(l => l.shop_id === activeShop.shop_id && l.date === TODAY && l.mode === 'UPI')
    .reduce((s, l) => s + l.credit - l.debit, 0);

  const expectedCash = pendingPriorClosing ? pendingPriorClosing.expected_cash : Math.max(0, round2(todayCashSys));
  const expectedUpi = pendingPriorClosing ? pendingPriorClosing.expected_upi : Math.max(0, round2(todayUpiSys));

  const [actualCash, setActualCash] = useState(expectedCash);
  const [actualUpi, setActualUpi] = useState(expectedUpi);
  const [note, setNote] = useState('');

  React.useEffect(() => {
    setActualCash(expectedCash);
    setActualUpi(expectedUpi);
  }, [expectedCash, expectedUpi]);

  const hasNewCollectionsSinceApproval =
    targetClosing?.status === 'RECONCILED' &&
    !pendingPriorClosing &&
    (Math.abs(expectedCash - Number(targetClosing.expected_cash || 0)) >= 0.01 ||
      Math.abs(expectedUpi - Number(targetClosing.expected_upi || 0)) >= 0.01);

  const isTodayPending = targetClosing?.status === 'PENDING';
  const isTodayMismatched = targetClosing?.status === 'MISMATCHED';
  const isTodayDone = targetClosing?.status === 'RECONCILED' && !hasNewCollectionsSinceApproval;
  const isReturnedForReentry = targetClosing?.status === 'REJECTED';

  const shopCancelReqs = db.cancel_requests.filter(c => c.shop_id === activeShop.shop_id);
  const shopQuarantine = db.quarantine_items.filter(q => q.shop_id === activeShop.shop_id);
  const pendingQuarantine = shopQuarantine.filter(q => q.status === 'QUARANTINE');
  const reviewClosings = db.day_closings.filter(
    c => c.shop_id === activeShop.shop_id && (c.status === 'PENDING' || c.status === 'MISMATCHED')
  );
  const pendingCancelsCount = shopCancelReqs.filter(c => c.status === 'PENDING').length;
  const totalPendingApprovals = pendingCancelsCount + pendingQuarantine.length + reviewClosings.length;

  function fmtMoney(n) {
    return `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function openRelatedDoc(docType, docId) {
    if (!onOpenDoc || !docId) return;
    if (String(docType).toLowerCase().includes('purchase')) {
      const pur = db.purchases.find(p => p.id === docId);
      if (pur) onOpenDoc({ ...pur, docType: 'PURCHASE' });
      return;
    }
    const inv = db.sales_invoices.find(i => i.id === docId);
    if (inv) onOpenDoc({ ...inv, docType: 'SALE' });
  }

  function handleClosingSubmit(e) {
    e.preventDefault();
    if (!canSubmitEod) return;
    onSubmitDayClosing({
      closingId: targetClosing?.id || null,
      shop_id: activeShop.shop_id,
      business_date: pendingPriorClosing ? pendingPriorClosing.business_date : TODAY,
      expected_cash: expectedCash,
      expected_upi: expectedUpi,
      actual_cash: round2(Number(actualCash) || 0),
      actual_upi: round2(Number(actualUpi) || 0),
      note: note.trim()
    });
    setNote('');
  }

  function badgeClassForStatus(status) {
    if (status === 'RECONCILED') return 'badge--ok';
    if (status === 'MISMATCHED' || status === 'REJECTED') return 'badge--danger';
    return 'badge--warn';
  }

  return (
    <div className="container stack-md">
      <div className="seg-group" style={{ alignSelf: 'flex-start' }}>
        <button type="button" className={`seg-btn ${subTab === 'closing' ? 'active' : ''}`} onClick={() => setSubTab('closing')}>
          Day-End Tally
        </button>
        {canApprove && (
          <button type="button" className={`seg-btn ${subTab === 'approvals' ? 'active' : ''}`} onClick={() => setSubTab('approvals')}>
            Approvals ({totalPendingApprovals})
          </button>
        )}
      </div>

      {subTab === 'closing' && (
        <div className="stack-md">
          <div className="glass-panel panel-pad stack-md">
            <div>
              <h2 className="panel-title">
                {pendingPriorClosing
                  ? `Pending Prior Day Closing (${pendingPriorClosing.business_date})`
                  : `Today's Day-End Cash & UPI Tally (${TODAY})`}
              </h2>
              <p className="cell-sub">
                Submit physical Cash and UPI count for Admin verification. Any variance locks billing until Admin review.
              </p>
            </div>

            {isSuper ? (
              <div className="notice notice--info">
                <div>
                  <strong>Read-Only View:</strong> Super Admin monitors closing status only. Only Admin / authorized staff submit or approve Day-End Tallies.
                </div>
              </div>
            ) : isTodayDone ? (
              <div className="notice notice--ok">
                <div>
                  <strong>Approved by Admin:</strong> Cash ({fmtINR(targetClosing.actual_cash)}) and UPI ({fmtINR(targetClosing.actual_upi)}) for <span className="mono">{targetClosing.business_date}</span> are approved and locked against duplicate requests.
                </div>
              </div>
            ) : isTodayPending ? (
              <div className="notice notice--warn">
                <div>
                  <strong>Waiting for Admin Approval:</strong> Tally for <span className="mono">{targetClosing.business_date}</span> (Cash {fmtINR(targetClosing.actual_cash)}, UPI {fmtINR(targetClosing.actual_upi)}) has been submitted and is pending Admin approval. Duplicate submission is disabled.
                </div>
              </div>
            ) : isTodayMismatched ? (
              <div className="notice notice--danger">
                <div>
                  <strong>Mismatch Lock Active:</strong> Day-End Tally for <span className="mono">{targetClosing.business_date}</span> has a variance and is awaiting Admin review.
                </div>
              </div>
            ) : !canSubmitEod ? (
              <div className="notice notice--warn">
                <div>Day-End submission permission is currently disabled for your account.</div>
              </div>
            ) : (
              <form onSubmit={handleClosingSubmit} className="stack-md">
                {isReturnedForReentry && (
                  <div className="notice notice--warn">
                    <div>
                      <strong>Returned by Admin:</strong> Please verify physical Cash &amp; UPI and re-submit today&apos;s tally for approval.
                    </div>
                  </div>
                )}
                {hasNewCollectionsSinceApproval && (
                  <div className="notice notice--info">
                    <div>
                      <strong>New Collections Recorded:</strong> Additional Cash/UPI transactions arrived after prior approval. Submit updated Day-End Tally for Admin review.
                    </div>
                  </div>
                )}
                <div className="grid-4">
                  <div className="glass-well" style={{ padding: '10px 12px' }}>
                    <div className="cell-sub">System Cash</div>
                    <strong style={{ fontSize: 15 }}>{fmtINR(expectedCash)}</strong>
                  </div>
                  <div>
                    <label className="label">Actual Physical Cash (₹)</label>
                    <input type="number" step="0.01" className="input num" value={actualCash} onChange={e => setActualCash(e.target.value)} required />
                  </div>
                  <div className="glass-well" style={{ padding: '10px 12px' }}>
                    <div className="cell-sub">System UPI</div>
                    <strong style={{ fontSize: 15 }}>{fmtINR(expectedUpi)}</strong>
                  </div>
                  <div>
                    <label className="label">Actual UPI Settled (₹)</label>
                    <input type="number" step="0.01" className="input num" value={actualUpi} onChange={e => setActualUpi(e.target.value)} required />
                  </div>
                </div>

                <div className="grid-2" style={{ alignItems: 'end' }}>
                  <div>
                    <label className="label">Closing Remarks</label>
                    <input type="text" className="input" placeholder="Optional tally note" value={note} onChange={e => setNote(e.target.value)} />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button type="submit" className="btn btn-primary">
                      Submit Day-End Tally
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>

          <div className="glass-panel">
            <div className="panel-head">
              <h3 className="panel-title">Day-End Closing History ({activeShop.shortName})</h3>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th className="num">Expected (Cash + UPI)</th>
                    <th className="num">Actual (Cash + UPI)</th>
                    <th>Status</th>
                    <th>Note</th>
                    {canApprove && <th className="num">Admin Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {shopClosings.length === 0 ? (
                    <tr><td colSpan={canApprove ? 6 : 5} className="empty-cell">No closing records for this shop.</td></tr>
                  ) : (
                    shopClosings.map(dc => (
                      <tr key={dc.id}>
                        <td data-label="Date" className="mono cell-title">{dc.business_date}</td>
                        <td data-label="Expected" className="num">{fmtINR(dc.expected_cash + dc.expected_upi)}</td>
                        <td data-label="Actual" className="num">
                          {dc.actual_cash === null ? '—' : fmtINR(dc.actual_cash + dc.actual_upi)}
                        </td>
                        <td data-label="Status">
                          <span className={`badge ${badgeClassForStatus(dc.status)}`}>
                            {dc.status === 'PENDING' ? 'PENDING APPROVAL' : dc.status}
                          </span>
                        </td>
                        <td data-label="Note" className="secondary">{dc.note || '—'}</td>
                        {canApprove && (
                          <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                            {(dc.status === 'PENDING' || dc.status === 'MISMATCHED') ? (
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                <button type="button" className="btn btn-tint btn--xs" onClick={() => onResolveClosingMismatch(dc.id, 'APPROVE')}>
                                  Approve
                                </button>
                                <button type="button" className="btn btn-danger-tint btn--xs" onClick={() => onResolveClosingMismatch(dc.id, 'REJECT')}>
                                  Send Back
                                </button>
                              </div>
                            ) : (
                              <span className="muted">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'approvals' && canApprove && (
        <div className="stack-lg">
          {reviewClosings.length > 0 && (
            <div className="glass-panel">
              <div className="panel-head">
                <h2 className="panel-title">Day-End Closing Approvals ({reviewClosings.length})</h2>
                <span className="badge badge--warn">Admin Review</span>
              </div>
              <div className="table-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th className="num">Expected Cash / UPI</th>
                      <th className="num">Actual Declared</th>
                      <th>Status</th>
                      <th>Note</th>
                      <th className="num">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviewClosings.map(c => (
                      <tr key={c.id}>
                        <td data-label="Date" className="mono cell-title">{c.business_date}<div className="cell-sub">{c.id}</div></td>
                        <td data-label="Expected" className="num mono">
                          {fmtMoney(c.expected_cash)} / {fmtMoney(c.expected_upi)}
                        </td>
                        <td data-label="Declared" className={`num mono ${c.status === 'MISMATCHED' ? 'text-danger' : 'text-ok'}`}>
                          {fmtMoney(c.actual_cash)} / {fmtMoney(c.actual_upi)}
                        </td>
                        <td data-label="Status">
                          <span className={`badge ${badgeClassForStatus(c.status)}`}>
                            {c.status === 'PENDING' ? 'PENDING APPROVAL' : c.status}
                          </span>
                        </td>
                        <td data-label="Note" className="secondary">{c.note || '—'}</td>
                        <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <button type="button" className="btn btn-tint btn--xs" onClick={() => onResolveClosingMismatch(c.id, 'APPROVE')}>
                              Approve
                            </button>
                            <button type="button" className="btn btn-danger-tint btn--xs" onClick={() => onResolveClosingMismatch(c.id, 'REJECT')}>
                              Send Back
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="glass-panel">
            <div className="panel-head">
              <h2 className="panel-title">Cancel / Reversal Requests ({pendingCancelsCount} Pending)</h2>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Req #</th>
                    <th>Document</th>
                    <th>Requested By</th>
                    <th>Reason</th>
                    <th>Status</th>
                    <th className="num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {shopCancelReqs.length === 0 ? (
                    <tr><td colSpan={6} className="empty-cell">No reversal requests in queue.</td></tr>
                  ) : (
                    shopCancelReqs.map(req => (
                      <tr key={req.id}>
                        <td data-label="Req #" className="mono cell-title">{req.id}<div className="cell-sub">{req.created_at}</div></td>
                        <td data-label="Document" className="mono cell-title">
                          {req.doc_type} ·{' '}
                          <button type="button" className="btn-link mono" onClick={() => openRelatedDoc(req.doc_type, req.doc_id)}>
                            {req.doc_id}
                          </button>
                        </td>
                        <td data-label="By">{req.requested_by_name}</td>
                        <td data-label="Reason">{req.reason}</td>
                        <td data-label="Status">
                          <span className={`badge ${req.status === 'PENDING' ? 'badge--warn' : req.status === 'APPROVED' ? 'badge--ok' : 'badge--danger'}`}>
                            {req.status}
                          </span>
                        </td>
                        <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                          {req.status === 'PENDING' ? (
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button type="button" className="btn btn-tint btn--xs" onClick={() => onReviewCancelRequest(req.id, true)}>
                                Approve
                              </button>
                              <button type="button" className="btn btn-danger-tint btn--xs" onClick={() => onReviewCancelRequest(req.id, false)}>
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="muted">Processed</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="glass-panel">
            <div className="panel-head">
              <h2 className="panel-title">Quarantine Return Inspections ({pendingQuarantine.length} Pending)</h2>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Return / Invoice</th>
                    <th>Customer</th>
                    <th>Medicine &amp; Batch</th>
                    <th className="num">Qty (Base)</th>
                    <th className="num">Credit</th>
                    <th>Status</th>
                    <th className="num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {shopQuarantine.length === 0 ? (
                    <tr><td colSpan={7} className="empty-cell">No quarantine returns awaiting inspection.</td></tr>
                  ) : (
                    shopQuarantine.map(q => (
                      <tr key={q.id}>
                        <td data-label="Return / Inv" className="mono cell-title">
                          {q.return_id}
                          <div className="cell-sub">
                            <button type="button" className="btn-link mono" onClick={() => openRelatedDoc('Sales Invoice', q.sales_invoice_id)}>
                              {q.sales_invoice_id}
                            </button>
                          </div>
                        </td>
                        <td data-label="Customer">{q.party_name}</td>
                        <td data-label="Medicine">
                          <div className="cell-title">{q.medicine_name}</div>
                          <div className="cell-sub mono">{q.batch_no} · {q.reason}</div>
                        </td>
                        <td data-label="Qty" className="num cell-title">{q.qty_base}</td>
                        <td data-label="Credit" className="num">{fmtMoney(q.credit_amount)}</td>
                        <td data-label="Status">
                          <span className={`badge ${q.status === 'QUARANTINE' ? 'badge--warn' : q.status === 'APPROVED_RESTOCK' ? 'badge--ok' : 'badge--danger'}`}>
                            {q.status}
                          </span>
                        </td>
                        <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                          {q.status === 'QUARANTINE' ? (
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button type="button" className="btn btn-tint btn--xs" onClick={() => onInspectQuarantine && onInspectQuarantine(q.id, true)}>
                                Approve
                              </button>
                              <button type="button" className="btn btn-danger-tint btn--xs" onClick={() => onInspectQuarantine && onInspectQuarantine(q.id, false)}>
                                Scrap
                              </button>
                            </div>
                          ) : (
                            <span className="muted">Reviewed</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
