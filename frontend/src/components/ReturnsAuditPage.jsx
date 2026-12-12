import React, { useState } from 'react';
import { fmtINR, round2, toBaseTablets } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';

export default function ReturnsAuditPage({
  db,
  activeShop,
  user,
  onCreateSalesReturn,
  onCreateCancelRequest,
  onTriggerBlindAudit,
  onSubmitBlindAudit,
  onToast
}) {
  const isSuper = user.role === 'SUPERADMIN';
  const isAdmin = !isSuper && hasPerm(user, 'approve_requests');
  const [subTab, setSubTab] = useState('returns'); // 'returns' | 'cancel' | 'audit'

  // Sales Return State
  const postedInvoices = db.sales_invoices.filter(i => i.shop_id === activeShop.shop_id && i.status === 'POSTED');
  const [retInvId, setRetInvId] = useState(postedInvoices[0]?.id || '');
  const selectedInv = postedInvoices.find(i => i.id === retInvId) || postedInvoices[0];
  const [retItemIdx, setRetItemIdx] = useState(0);
  const [retCtn, setRetCtn] = useState(0);
  const [retStr, setRetStr] = useState(1);
  const [retTab, setRetTab] = useState(0);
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

  // Blind Audit State
  const racks = [...new Set(db.medicines.map(m => m.rack_id))];
  const [auditRack, setAuditRack] = useState(racks[0] || 'RACK-A12');
  const shopAudits = db.blind_audits.filter(a => a.shop_id === activeShop.shop_id);
  const [blindCounts, setBlindCounts] = useState({});

  const retLine = selectedInv?.items?.[retItemIdx] || selectedInv?.items?.[0];
  const retMed = retLine ? db.medicines.find(m => m.id === retLine.medicine_id) : null;
  const retBaseQty = retMed ? toBaseTablets(retMed, retCtn, retStr, retTab) : 0;
  const retUnitEff = retLine ? retLine.rate_per_base * (1 - (retLine.disc_pct || 0) / 100) : 0;
  const retTaxable = round2(retBaseQty * retUnitEff);
  const retGst = round2(retTaxable * ((retLine?.gst_rate || 0) / 100));
  const retTotalCredit = round2(retTaxable + retGst);

  function submitReturn(e) {
    e.preventDefault();
    if (!selectedInv || !retLine || !retMed) return;
    if (retBaseQty <= 0) return onToast('Enter valid return quantity.', 'err');
    if (retBaseQty > retLine.base_qty) {
      return onToast(`Cannot return more than billed (${retLine.base_qty} base units).`, 'err');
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
    setRetTab(0);
  }

  function submitCancelReq(e) {
    e.preventDefault();
    if (!selectedCancelInv) return onToast('No eligible invoice without an active reversal request.', 'err');
    if (activeCancelMap.has(selectedCancelInv.id)) {
      return onToast(`Reversal request already exists for ${selectedCancelInv.id}. Duplicate blocked.`, 'err');
    }
    if (!cancelReason.trim()) return onToast('Mandatory reason is required for reversal requests.', 'err');
    onCreateCancelRequest(selectedCancelInv.id, cancelReason.trim());
    setCancelReason('');
  }

  function updateCount(auditId, batchId, field, val) {
    const key = `${auditId}_${batchId}`;
    setBlindCounts(prev => ({
      ...prev,
      [key]: { ...(prev[key] || { c: 0, s: 0, t: 0 }), [field]: Math.max(0, Number(val) || 0) }
    }));
  }

  function submitAudit(audit) {
    const mappedCounts = audit.lines.map(line => {
      const med = db.medicines.find(m => m.id === line.medicine_id);
      const entry = blindCounts[`${audit.id}_${line.batch_id}`] || { c: 0, s: 0, t: 0 };
      const countedBase = med ? toBaseTablets(med, entry.c, entry.s, entry.t) : 0;
      return { batch_id: line.batch_id, counted_base: countedBase };
    });
    onSubmitBlindAudit(audit.id, mappedCounts);
  }

  return (
    <div className="container stack-md">
      <div className="seg-group" style={{ alignSelf: 'flex-start' }}>
        <button type="button" className={`seg-btn ${subTab === 'returns' ? 'active' : ''}`} onClick={() => setSubTab('returns')}>
          Sales Return
        </button>
        <button type="button" className={`seg-btn ${subTab === 'cancel' ? 'active' : ''}`} onClick={() => setSubTab('cancel')}>
          Cancel Invoice
        </button>
        <button type="button" className={`seg-btn ${subTab === 'audit' ? 'active' : ''}`} onClick={() => setSubTab('audit')}>
          Stock Audit ({shopAudits.filter(a => a.status === 'OPEN').length} Open)
        </button>
      </div>

      {subTab === 'returns' && (
        <div className="glass-panel panel-pad stack-md">
          <div>
            <h2 className="panel-title">Sales Return</h2>
            <p className="cell-sub">
              Credits the customer at the original billed rate and moves returned stock into Quarantine for Admin check.
            </p>
          </div>

          {postedInvoices.length === 0 ? (
            <div className="notice notice--warn">No posted invoices available for return in {activeShop.shortName}.</div>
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
                    {postedInvoices.map(i => (
                      <option key={i.id} value={i.id}>{i.id} — {i.party_name} ({i.date})</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="label">Billed Line Item (Batch &amp; Rate Locked)</label>
                  <select className="select" value={retItemIdx} onChange={e => setRetItemIdx(Number(e.target.value))}>
                    {(selectedInv?.items || []).map((it, idx) => (
                      <option key={idx} value={idx}>
                        {it.medicine_name} · Batch {it.batch_no} ({it.base_qty} base @ {fmtINR(it.rate_per_base)}/tab)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {retLine && retMed && (
                <div className="grid-4">
                  <div>
                    <label className="label">Return Cartons</label>
                    <input type="number" min="0" className="input num" value={retCtn} onChange={e => setRetCtn(Number(e.target.value) || 0)} />
                  </div>
                  <div>
                    <label className="label">Return Strips</label>
                    <input type="number" min="0" className="input num" value={retStr} onChange={e => setRetStr(Number(e.target.value) || 0)} />
                  </div>
                  <div>
                    <label className="label">Return Tablets</label>
                    <input type="number" min="0" className="input num" value={retTab} onChange={e => setRetTab(Number(e.target.value) || 0)} />
                  </div>
                  <div className="glass-well" style={{ padding: '8px 12px' }}>
                    <div className="cell-sub">Credit at Original Rate</div>
                    <strong className="text-accent" style={{ fontSize: 15 }}>{fmtINR(retTotalCredit)}</strong>
                    <div className="cell-sub">{retBaseQty} / {retLine.base_qty} max base</div>
                  </div>
                </div>
              )}

              <div>
                <label className="label">Return Reason</label>
                <input type="text" className="input" value={retReason} onChange={e => setRetReason(e.target.value)} required />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary">
                  Post Return to Quarantine &amp; Credit Khata
                </button>
              </div>
            </form>
          )}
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
                <button type="submit" className="btn btn-primary">Submit Reversal Request</button>
              </div>
            </form>
          )}

          {db.cancel_requests.length > 0 && (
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
                  {db.cancel_requests.map(cr => (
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
          )}
        </div>
      )}

      {subTab === 'audit' && (
        <div className="stack-md">
          {isAdmin && (
            <div className="glass-panel panel-pad">
              <div className="toolbar">
                <div>
                  <h2 className="panel-title">Start Rack Stock Audit</h2>
                  <div className="cell-sub">Staff enters physical rack count without seeing system stock numbers.</div>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <select className="select select--sm" style={{ width: 150 }} value={auditRack} onChange={e => setAuditRack(e.target.value)}>
                    {racks.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                  <button type="button" className="btn btn-primary btn--sm" onClick={() => onTriggerBlindAudit(auditRack)}>
                    Trigger Blind Audit
                  </button>
                </div>
              </div>
            </div>
          )}

          {shopAudits.length === 0 ? (
            <div className="glass-panel panel-pad empty-cell">No blind audits triggered for {activeShop.shortName}.</div>
          ) : (
            shopAudits.map(audit => (
              <div key={audit.id} className="glass-panel">
                <div className="panel-head">
                  <div>
                    <h3 className="panel-title">
                      {audit.id} — {audit.rack_id}{' '}
                      <span className={`badge ${audit.status === 'OPEN' ? 'badge--warn' : audit.total_loss_value > 0 ? 'badge--danger' : 'badge--ok'}`} style={{ marginLeft: 8 }}>
                        {audit.status}
                      </span>
                    </h3>
                    <div className="cell-sub">Triggered {audit.triggered_at}</div>
                  </div>
                  {audit.status === 'OPEN' ? (
                    <button type="button" className="btn btn-primary btn--sm" onClick={() => submitAudit(audit)}>
                      Submit Physical Count
                    </button>
                  ) : (
                    audit.total_loss_value > 0 && (
                      <span className="badge badge--danger">Financial Loss Alert: {fmtINR(audit.total_loss_value)}</span>
                    )
                  )}
                </div>

                <div className="table-wrap">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th>Medicine</th>
                        <th>Batch</th>
                        {audit.status === 'OPEN' ? (
                          <>
                            <th className="num" style={{ width: 90 }}>Cartons</th>
                            <th className="num" style={{ width: 90 }}>Strips</th>
                            <th className="num" style={{ width: 90 }}>Tablets</th>
                            <th className="num">System Stock</th>
                          </>
                        ) : (
                          <>
                            <th className="num">System Base</th>
                            <th className="num">Physical Count</th>
                            <th className="num">Variance</th>
                            <th className="num">Loss Value</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {audit.lines.map(line => {
                        const entry = blindCounts[`${audit.id}_${line.batch_id}`] || { c: 0, s: 0, t: 0 };
                        return (
                          <tr key={line.batch_id}>
                            <td data-label="Medicine" className="cell-title">{line.medicine_name}</td>
                            <td data-label="Batch" className="mono">{line.batch_no}</td>
                            {audit.status === 'OPEN' ? (
                              <>
                                <td data-label="Cartons" className="num">
                                  <input type="number" min="0" className="input input--sm num" style={{ maxWidth: 90 }} value={entry.c} onChange={e => updateCount(audit.id, line.batch_id, 'c', e.target.value)} />
                                </td>
                                <td data-label="Strips" className="num">
                                  <input type="number" min="0" className="input input--sm num" style={{ maxWidth: 90 }} value={entry.s} onChange={e => updateCount(audit.id, line.batch_id, 's', e.target.value)} />
                                </td>
                                <td data-label="Tablets" className="num">
                                  <input type="number" min="0" className="input input--sm num" style={{ maxWidth: 90 }} value={entry.t} onChange={e => updateCount(audit.id, line.batch_id, 't', e.target.value)} />
                                </td>
                                <td data-label="System" className="num muted">Hidden</td>
                              </>
                            ) : (
                              <>
                                <td data-label="System Base" className="num">{isSuper || isAdmin ? line.system_base : 'Hidden'}</td>
                                <td data-label="Counted" className="num cell-title">{line.counted_base}</td>
                                <td data-label="Variance" className={`num ${line.diff_base < 0 ? 'text-danger' : 'text-ok'}`} style={{ fontWeight: 700 }}>
                                  {line.diff_base > 0 ? `+${line.diff_base}` : line.diff_base}
                                </td>
                                <td data-label="Loss" className="num text-danger" style={{ fontWeight: 700 }}>
                                  {line.loss_value > 0 ? fmtINR(line.loss_value) : '—'}
                                </td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
