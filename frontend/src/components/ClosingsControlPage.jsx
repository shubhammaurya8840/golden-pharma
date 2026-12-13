import React, { useState } from 'react';
import { fmtDate, fmtStamp, getTodayStr, fmtINR, round2, toStrips } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';
import { blockNonNumericKey } from '../utils/validation';
import PaginationBar, { usePagination } from './PaginationBar';

export default function ClosingsControlPage({
  db,
  activeShop,
  user,
  initialSubTab,
  onQueryChange,
  onSubmitDayClosing,
  onResolveClosingMismatch,
  onReviewCancelRequest,
  onInspectQuarantine,
  onOpenDoc
}) {
  const isSuper = user.role === 'SUPERADMIN';
  const canApprove = !isSuper && hasPerm(user, 'approve_requests');
  const canSeeApprovalsTab = !isSuper && (user.role === 'ADMIN' || canApprove);
  const canSubmitEod = !isSuper && hasPerm(user, 'submit_eod');
  const today = getTodayStr();

  const [subTab, setSubTab] = useState(
    initialSubTab === 'approvals' && canSeeApprovalsTab ? 'approvals' : 'closing'
  ); // 'closing' | 'approvals'

  React.useEffect(() => {
    if (initialSubTab === 'approvals' && canSeeApprovalsTab) {
      setSubTab('approvals');
    } else if (!canSeeApprovalsTab && subTab === 'approvals') {
      setSubTab('closing');
    }
  }, [initialSubTab, canSeeApprovalsTab]);

  const cs = db.closingSummary;
  const shopClosings = db.day_closings.filter(c => c.shop_id === activeShop.shop_id);
  const [resubmitClosing, setResubmitClosing] = useState(null);
  const todayClosing = cs
    ? (cs.targetClosing && cs.targetClosing.business_date === today ? cs.targetClosing : null)
    : shopClosings.find(c => c.business_date === today);
  const targetClosing = resubmitClosing || todayClosing;

  // Once EOD for today is reconciled/approved, clear previously settled Cash/UPI AND Credit Sales Today
  const isTodayReconciled = !resubmitClosing && todayClosing?.business_date === today && todayClosing?.status === 'RECONCILED';
  const cutoffTime = isTodayReconciled && todayClosing?.updated_at
    ? new Date(todayClosing.updated_at).getTime()
    : 0;

  const todaySales = db.sales_invoices.filter(
    i =>
      i.shop_id === activeShop.shop_id &&
      i.status === 'POSTED' &&
      i.date === today &&
      (!cutoffTime || (i.created_at && new Date(i.created_at).getTime() > cutoffTime))
  );
  const todaySalesCount = cs ? cs.todaySalesCount : todaySales.length;
  const todayBilledTotal = cs ? cs.todayBilledTotal : round2(todaySales.reduce((s, i) => s + Number(i.total || 0), 0));
  const todayCreditSales = cs ? cs.todayCreditSales : round2(Math.max(0, todayBilledTotal - round2(todaySales.reduce((s, i) => s + Number(i.paid || 0), 0))));

  const todayCashSys = cs
    ? cs.expectedCash
    : db.party_ledger
        .filter(l => (
          l.shop_id === activeShop.shop_id &&
          l.date === today &&
          l.mode === 'Cash' &&
          (!cutoffTime || (l.created_at && new Date(l.created_at).getTime() > cutoffTime))
        ))
        .reduce((s, l) => s + l.credit - l.debit, 0);
  const todayUpiSys = cs
    ? cs.expectedUpi
    : db.party_ledger
        .filter(l => (
          l.shop_id === activeShop.shop_id &&
          l.date === today &&
          l.mode === 'UPI' &&
          (!cutoffTime || (l.created_at && new Date(l.created_at).getTime() > cutoffTime))
        ))
        .reduce((s, l) => s + l.credit - l.debit, 0);

  const expectedCash = resubmitClosing
    ? Number(resubmitClosing.expected_cash || 0)
    : (cs ? cs.expectedCash : Math.max(0, round2(todayCashSys)));
  const expectedUpi = resubmitClosing
    ? Number(resubmitClosing.expected_upi || 0)
    : (cs ? cs.expectedUpi : Math.max(0, round2(todayUpiSys)));

  const [actualCash, setActualCash] = useState(expectedCash);
  const [actualUpi, setActualUpi] = useState(expectedUpi);
  const [expenseAmount, setExpenseAmount] = useState(0);
  const [expenseNote, setExpenseNote] = useState('');
  const [note, setNote] = useState('');
  const [rejectDraft, setRejectDraft] = useState(null); // { id, business_date, reason }
  const tallyFormRef = React.useRef(null);

  React.useEffect(() => {
    if (targetClosing?.status === 'REJECTED') {
      setActualCash(targetClosing.actual_cash ?? expectedCash);
      setActualUpi(targetClosing.actual_upi ?? expectedUpi);
      setExpenseAmount(targetClosing.expense_amount ?? 0);
      setExpenseNote(targetClosing.expense_note || '');
    } else {
      setActualCash(expectedCash);
      setActualUpi(expectedUpi);
      setExpenseAmount(0);
    }
  }, [expectedCash, expectedUpi, targetClosing?.id, targetClosing?.status]);

  const canViewCost = isSuper || user.role === 'ADMIN' || hasPerm(user, 'view_purchase_cost');
  const overallSummary = cs?.overall || (() => {
    const posted = db.sales_invoices.filter(i => i.shop_id === activeShop.shop_id && i.status === 'POSTED');
    const colLedger = db.party_ledger.filter(l => {
      const p = db.parties?.find(x => x.id === l.party_id);
      return p?.type === 'Customer' && ['Cash', 'UPI', 'Bank', 'Cheque'].includes(l.mode);
    });
    const purList = db.purchases.filter(p => p.shop_id === activeShop.shop_id);
    return {
      totalBills: posted.length,
      totalRevenue: round2(posted.reduce((s, i) => s + Number(i.total || 0), 0)),
      todayRevenue: todayBilledTotal,
      totalCollected: round2(colLedger.reduce((s, l) => s + Number(l.credit || 0), 0)),
      todayCollected: round2(colLedger.filter(l => l.date === today).reduce((s, l) => s + Number(l.credit || 0), 0)),
      purBillsCount: purList.length,
      todayPurBillsCount: purList.filter(p => p.date === today).length,
      totalStockInward: canViewCost ? round2(purList.reduce((s, p) => s + Number(p.total || 0), 0)) : null,
      todayStockInward: canViewCost ? round2(purList.filter(p => p.date === today).reduce((s, p) => s + Number(p.total || 0), 0)) : null
    };
  })();

  const hasNewCollectionsSinceApproval =
    !resubmitClosing &&
    targetClosing?.status === 'RECONCILED' &&
    (expectedCash >= 0.01 || expectedUpi >= 0.01);

  const isTodayPending = !resubmitClosing && targetClosing?.status === 'PENDING';
  const isTodayMismatched = !resubmitClosing && targetClosing?.status === 'MISMATCHED';
  const isTodayDone = !resubmitClosing && targetClosing?.status === 'RECONCILED' && !hasNewCollectionsSinceApproval;
  const isReturnedForReentry = targetClosing?.status === 'REJECTED';

  const cashVariance = round2((Number(actualCash) || 0) + (Number(expenseAmount) || 0) - expectedCash);
  const upiVariance = round2((Number(actualUpi) || 0) - expectedUpi);
  const hasLiveVariance = Math.abs(cashVariance) >= 0.01 || Math.abs(upiVariance) >= 0.01;
  const returnedClosingsList = (cs?.priorActionClosings || shopClosings).filter(c => c.status === 'REJECTED');
  const allReturnedClosings = Array.from(
    new Map([...returnedClosingsList, ...shopClosings.filter(c => c.status === 'REJECTED')].map(c => [c.id, c])).values()
  );

  const shopCancelReqs = db.cancel_requests.filter(c => c.shop_id === activeShop.shop_id);
  const shopQuarantine = db.quarantine_items.filter(q => q.shop_id === activeShop.shop_id);
  const pendingQuarantine = cs
    ? shopQuarantine.filter(q => q.status === 'QUARANTINE')
    : shopQuarantine.filter(q => q.status === 'QUARANTINE');
  const pendingQuarantineBadge = cs ? cs.pendingQuarantineCount : pendingQuarantine.length;
  const reviewClosings = cs
    ? (cs.reviewClosings || [])
    : db.day_closings.filter(c => c.shop_id === activeShop.shop_id && (c.status === 'PENDING' || c.status === 'MISMATCHED'));
  const pendingCancelsCount = cs ? cs.pendingCancelsCount : shopCancelReqs.filter(c => c.status === 'PENDING').length;
  const totalPendingApprovals = cs ? cs.pendingApprovalsTotal : (pendingCancelsCount + pendingQuarantine.length + reviewClosings.length);

  const clientClosingsPg = usePagination(shopClosings, 10);
  const clientCancelPg = usePagination(shopCancelReqs, 10);
  const clientQrnPg = usePagination(shopQuarantine, 10);
  const srvMode = Boolean(onQueryChange && db.pagination?.closings);
  const closingsPg = srvMode
    ? { page: db.pagination.closings.page, totalPages: db.pagination.closings.totalPages, totalItems: db.pagination.closings.totalItems, pageSize: db.pagination.closings.limit, pageItems: shopClosings, setPage: p => onQueryChange({ subTab, page: p, limit: db.pagination.closings.limit }) }
    : clientClosingsPg;
  const cancelPg = srvMode && db.pagination.cancels
    ? { page: db.pagination.cancels.page, totalPages: db.pagination.cancels.totalPages, totalItems: db.pagination.cancels.totalItems, pageSize: db.pagination.cancels.limit, pageItems: shopCancelReqs, setPage: p => onQueryChange({ subTab, page: p, limit: db.pagination.cancels.limit }) }
    : clientCancelPg;
  const qrnPg = srvMode && db.pagination.quarantine
    ? { page: db.pagination.quarantine.page, totalPages: db.pagination.quarantine.totalPages, totalItems: db.pagination.quarantine.totalItems, pageSize: db.pagination.quarantine.limit, pageItems: shopQuarantine, setPage: p => onQueryChange({ subTab, page: p, limit: db.pagination.quarantine.limit }) }
    : clientQrnPg;

  function fmtMoney(n) {
    return `₹${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function openRelatedDoc(docType, docId) {
    if (!onOpenDoc || !docId) return;
    if (String(docType).toLowerCase().includes('purchase')) {
      const pur = db.purchases.find(p => p.id === docId);
      onOpenDoc(pur ? { ...pur, docType: 'PURCHASE' } : { id: docId, docType: 'PURCHASE' });
      return;
    }
    const inv = db.sales_invoices.find(i => i.id === docId);
    onOpenDoc(inv ? { ...inv, docType: 'SALE' } : { id: docId, docType: 'SALE' });
  }

  function handleClosingSubmit(e) {
    e.preventDefault();
    if (!canSubmitEod) return;
    onSubmitDayClosing({
      closingId: targetClosing?.id || null,
      shop_id: activeShop.shop_id,
      business_date: resubmitClosing ? resubmitClosing.business_date : (targetClosing?.business_date || today),
      expected_cash: expectedCash,
      expected_upi: expectedUpi,
      actual_cash: round2(Number(actualCash) || 0),
      actual_upi: round2(Number(actualUpi) || 0),
      expense_amount: round2(Number(expenseAmount) || 0),
      expense_note: expenseNote.trim(),
      note: note.trim()
    });
    setResubmitClosing(null);
    setExpenseAmount(0);
    setExpenseNote('');
    setNote('');
  }

  function openSendBackPrompt(dc) {
    setRejectDraft({ id: dc.id, business_date: dc.business_date, reason: '' });
  }

  function confirmSendBack() {
    if (!rejectDraft) return;
    onResolveClosingMismatch(rejectDraft.id, 'REJECT', rejectDraft.reason.trim());
    setRejectDraft(null);
  }

  function badgeClassForStatus(status) {
    if (status === 'RECONCILED') return 'badge--ok';
    if (status === 'MISMATCHED' || status === 'REJECTED') return 'badge--danger';
    return 'badge--warn';
  }

  return (
    <div className="container stack-md">
      <div className="seg-group" style={{ alignSelf: 'flex-start' }}>
        <button
          type="button"
          className={`seg-btn ${subTab === 'closing' ? 'active' : ''}`}
          onClick={() => {
            setSubTab('closing');
            if (onQueryChange) onQueryChange({ subTab: 'closing', page: 1, limit: 10 });
          }}
        >
          Day-End Tally
        </button>
        {canSeeApprovalsTab && (
          <button
            type="button"
            className={`seg-btn ${subTab === 'approvals' ? 'active' : ''}`}
            onClick={() => {
              setSubTab('approvals');
              if (onQueryChange) onQueryChange({ subTab: 'approvals', page: 1, limit: 10 });
            }}
          >
            Approvals ({totalPendingApprovals})
          </button>
        )}
      </div>

      {rejectDraft && (
        <div className="glass-panel panel-pad">
          <div className="toolbar" style={{ marginBottom: 8 }}>
            <div>
              <strong style={{ fontSize: 13.5 }}>Send Back / Unlock Closing ({fmtDate(rejectDraft.business_date)})</strong>
              <div className="cell-sub">Operator will be able to edit physical Cash/UPI, expenses &amp; remarks and resubmit for approval.</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              className="input input--sm"
              style={{ flex: '1 1 260px' }}
              placeholder="Optional instruction for Operator (e.g. Recount Cash drawer / mention snacks bill)"
              value={rejectDraft.reason}
              onChange={e => setRejectDraft(prev => ({ ...prev, reason: e.target.value }))}
            />
            <button type="button" className="btn btn-danger-tint btn--sm" onClick={confirmSendBack}>
              Confirm Send Back
            </button>
            <button type="button" className="btn btn-glass btn--sm" onClick={() => setRejectDraft(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {subTab === 'closing' && (
        <div className="stack-md">
          <div className="glass-panel panel-pad stack-md">
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <div>
                <h2 className="panel-title">
                  {resubmitClosing
                    ? `Resubmitting Returned Closing (${fmtDate(resubmitClosing.business_date)})`
                    : `Today's Day-End Cash & UPI Tally (${fmtDate(today)})`}
                </h2>
                <p className="cell-sub">
                  Includes Cash/UPI collected on today&apos;s sales bills and customer Khata receipts.
                </p>
              </div>
              <span className="badge badge--neutral num">
                {todaySalesCount} Bill{todaySalesCount === 1 ? '' : 's'} Today · Billed {fmtINR(todayBilledTotal)}
              </span>
            </div>

            <div className="grid-4">
              <div className="glass-well" style={{ padding: '10px 12px' }}>
                <div className="cell-sub">System Cash</div>
                <strong style={{ fontSize: 15 }}>{fmtINR(expectedCash)}</strong>
              </div>
              <div className="glass-well" style={{ padding: '10px 12px' }}>
                <div className="cell-sub">System UPI</div>
                <strong style={{ fontSize: 15 }}>{fmtINR(expectedUpi)}</strong>
              </div>
              <div className="glass-well" style={{ padding: '10px 12px' }}>
                <div className="cell-sub">Credit Sales Today</div>
                <strong style={{ fontSize: 15 }}>{fmtINR(todayCreditSales)}</strong>
                <div className="cell-sub" style={{ fontSize: 10.5 }}>Unpaid / Udhaar since last EOD</div>
              </div>
              <div className="glass-well" style={{ padding: '10px 12px' }}>
                <div className="cell-sub">Closing Status</div>
                <div style={{ marginTop: 2 }}>
                  <span className={`badge ${badgeClassForStatus(targetClosing?.status || 'OPEN')}`}>
                    {targetClosing?.status === 'RECONCILED'
                      ? 'Approved'
                      : targetClosing?.status === 'PENDING'
                        ? 'Waiting Approval'
                        : targetClosing?.status === 'MISMATCHED'
                          ? 'Mismatch Lock'
                          : targetClosing?.status === 'REJECTED'
                            ? 'Returned / Unlocked'
                            : 'Open'}
                  </span>
                </div>
              </div>
            </div>

            {cs?.nextDayBillsCount > 0 && (
              <div className="notice notice--info" style={{ padding: '8px 12px', fontSize: 12 }}>
                <span>
                  <strong>Next Day Carry-Forward ({fmtDate(cs.nextDayDate)}):</strong>{' '}
                  {cs.nextDayBillsCount} post-EOD bill(s) totalling <strong>{fmtINR(cs.nextDayBillsTotal)}</strong> will count in tomorrow&apos;s EOD.
                </span>
              </div>
            )}

            {isSuper ? null : isTodayDone ? (
              <div className="notice notice--ok">
                <div>
                  <strong>Approved by Admin:</strong> Cash ({fmtINR(targetClosing.actual_cash)})
                  {Number(targetClosing.expense_amount || 0) > 0 && ` + Expense (${fmtINR(targetClosing.expense_amount)})`} and UPI ({fmtINR(targetClosing.actual_upi)}) for{' '}
                  <span className="mono date-nowrap">{fmtDate(targetClosing.business_date)}</span> are approved and cleared (Credit Sales Today reset to ₹0.00). New sales count in Next Business Day.
                </div>
              </div>
            ) : isTodayPending ? (
              <div className="notice notice--warn">
                <div>
                  <strong>Waiting for Admin Approval:</strong> Tally for <span className="mono date-nowrap">{fmtDate(targetClosing.business_date)}</span> (Cash {fmtINR(targetClosing.actual_cash)}
                  {Number(targetClosing.expense_amount || 0) > 0 && ` + Exp ${fmtINR(targetClosing.expense_amount)}`}, UPI {fmtINR(targetClosing.actual_upi)}) is submitted. New bills created now will count in Next Business Day.
                </div>
              </div>
            ) : isTodayMismatched ? (
              <div className="notice notice--danger">
                <div>
                  <strong>Mismatch Awaiting Admin Review:</strong> Variance recorded on <span className="mono date-nowrap">{fmtDate(targetClosing.business_date)}</span>
                  {targetClosing.note ? ` (${targetClosing.note})` : ''}. Admin can Approve or Send Back for re-entry.
                </div>
              </div>
            ) : (
              <form ref={tallyFormRef} onSubmit={handleClosingSubmit} className="stack-md">
                {isReturnedForReentry && (
                  <div className="notice notice--warn" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <strong>Returned / Unlocked by Admin:</strong> {targetClosing.note || 'Please verify physical Cash & UPI and resubmit for approval.'}
                    </div>
                    {resubmitClosing && (
                      <button type="button" className="btn btn-glass btn--xs" onClick={() => setResubmitClosing(null)}>
                        Back to Today
                      </button>
                    )}
                  </div>
                )}
                {hasNewCollectionsSinceApproval && (
                  <div className="notice notice--info">
                    <div>
                      <strong>New Collections Recorded:</strong> Additional Cash/UPI transactions arrived after prior approval. Submit updated Day-End Tally for Admin review.
                    </div>
                  </div>
                )}
                <div className="grid-3">
                  <div>
                    <label className="label">Actual Physical Cash (₹)</label>
                    <input type="number" min="0" step="0.01" className="input num" value={actualCash} disabled={!canSubmitEod} onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })} onChange={e => setActualCash(e.target.value)} required />
                  </div>
                  <div>
                    <label className="label">Actual UPI Settled (₹)</label>
                    <input type="number" min="0" step="0.01" className="input num" value={actualUpi} disabled={!canSubmitEod} onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })} onChange={e => setActualUpi(e.target.value)} required />
                  </div>
                  <div>
                    <label className="label">Petty Expense / Kharch (₹, Optional)</label>
                    <input type="number" min="0" step="0.01" className="input num" placeholder="0 (snacks / misc)" value={expenseAmount} disabled={!canSubmitEod} onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })} onChange={e => setExpenseAmount(e.target.value)} />
                  </div>
                </div>

                {(Number(expenseAmount) > 0 || hasLiveVariance) && (
                  <div className={`notice ${hasLiveVariance ? 'notice--danger' : 'notice--info'}`} style={{ padding: '8px 12px', fontSize: 12 }}>
                    <span>
                      {hasLiveVariance
                        ? `Live Difference — Cash: ${cashVariance >= 0 ? '+' : ''}${fmtINR(cashVariance)} · UPI: ${upiVariance >= 0 ? '+' : ''}${fmtINR(upiVariance)}. Add a clear remark/short note below for Admin verification.`
                        : `Counter Cash + Petty Expense (${fmtINR(Number(actualCash) + Number(expenseAmount))}) balances with System Cash. Add short note explaining the expense.`}
                    </span>
                  </div>
                )}

                <div className="grid-2" style={{ alignItems: 'end' }}>
                  <div>
                    <label className="label">
                      Expense / Mismatch Remark &amp; Short Notes{Number(expenseAmount) > 0 ? ' *' : ' (Optional)'}
                    </label>
                    <input
                      type="text"
                      className="input"
                      required={Number(expenseAmount) > 0}
                      placeholder="e.g. Tea/snacks ₹120, loading/tempo, or cash recount remark..."
                      value={expenseNote || note}
                      disabled={!canSubmitEod}
                      onChange={e => {
                        setExpenseNote(e.target.value);
                        setNote(e.target.value);
                      }}
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={!canSubmitEod}
                      title={canSubmitEod ? 'Submit Day-End Tally' : 'View only — EOD submission disabled by Super Admin'}
                    >
                      {isReturnedForReentry ? 'Resubmit Closing for Approval' : 'Submit Day-End Tally'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>

          {/* Overall Collection, Revenue & Stock Inward Summary */}
          <div className="glass-panel panel-pad stack-sm">
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <div>
                <h3 className="panel-title">Overall Collection, Revenue &amp; Stock Inward Summary</h3>
                <div className="cell-sub">Live cumulative &amp; today figures across billing, customer receipts, and stock arrivals.</div>
              </div>
              <span className="badge badge--accent date-nowrap">{overallSummary.totalBills} Posted Bills</span>
            </div>
            <div className="grid-3">
              <div className="glass-well" style={{ padding: '10px 12px' }}>
                <div className="cell-sub">Overall Sales Revenue</div>
                <strong style={{ fontSize: 15.5 }} className="text-accent">{fmtINR(overallSummary.totalRevenue)}</strong>
                <div className="cell-sub">Today Billed: {fmtINR(overallSummary.todayRevenue)}</div>
              </div>
              <div className="glass-well" style={{ padding: '10px 12px' }}>
                <div className="cell-sub">Overall Collection Received</div>
                <strong style={{ fontSize: 15.5 }} className="text-ok">{fmtINR(overallSummary.totalCollected)}</strong>
                <div className="cell-sub">Today Collected: {fmtINR(overallSummary.todayCollected)}</div>
              </div>
              <div className="glass-well" style={{ padding: '10px 12px' }}>
                <div className="cell-sub">Stock Purchased (Inward)</div>
                <strong style={{ fontSize: 15.5 }}>
                  {overallSummary.totalStockInward === null ? `${overallSummary.purBillsCount} Bills` : fmtINR(overallSummary.totalStockInward)}
                </strong>
                <div className="cell-sub">
                  {overallSummary.totalStockInward === null
                    ? `Today: ${overallSummary.todayPurBillsCount} Stock Bill(s)`
                    : `Today (${overallSummary.todayPurBillsCount} Bills): ${fmtINR(overallSummary.todayStockInward)}`}
                </div>
              </div>
            </div>
          </div>

          {allReturnedClosings.length > 0 && !isSuper && (
            <div className="notice notice--warn" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong>Returned Closing Awaiting Resubmit ({allReturnedClosings.map(r => fmtDate(r.business_date)).join(', ')}):</strong>{' '}
                {allReturnedClosings[0].note || 'Unlocked by Admin — review & resubmit for approval.'}
              </div>
              {canSubmitEod && (
                <button
                  type="button"
                  className="btn btn-primary btn--sm"
                  onClick={() => {
                    setResubmitClosing(allReturnedClosings[0]);
                    tallyFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }}
                >
                  Edit &amp; Resubmit Above
                </button>
              )}
            </div>
          )}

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
                    <th className="num">Actual + Expense</th>
                    <th>Status</th>
                    <th>Expense &amp; Note</th>
                    {(canSeeApprovalsTab || canSubmitEod) && <th className="num">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {closingsPg.pageItems.length === 0 ? (
                    <tr><td colSpan={(canSeeApprovalsTab || canSubmitEod) ? 6 : 5} className="empty-cell">No closing records yet.</td></tr>
                  ) : (
                    closingsPg.pageItems.map(dc => (
                      <tr key={dc.id}>
                        <td data-label="Date" className="mono cell-title date-nowrap">{fmtDate(dc.business_date)}</td>
                        <td data-label="Expected" className="num">{fmtINR(dc.expected_cash + dc.expected_upi)}</td>
                        <td data-label="Actual + Exp" className="num">
                          {dc.actual_cash === null ? '—' : fmtINR(dc.actual_cash + dc.actual_upi)}
                          {Number(dc.expense_amount || 0) > 0 && (
                            <div className="cell-sub text-warn">+ Exp {fmtINR(dc.expense_amount)}</div>
                          )}
                        </td>
                        <td data-label="Status">
                          <span className={`badge ${badgeClassForStatus(dc.status)}`}>
                            {dc.status === 'PENDING' ? 'PENDING APPROVAL' : dc.status === 'REJECTED' ? 'RETURNED / UNLOCKED' : dc.status}
                          </span>
                        </td>
                        <td data-label="Note" className="secondary">
                          {Number(dc.expense_amount || 0) > 0 && (
                            <div className="cell-sub text-warn" style={{ fontWeight: 600 }}>
                              Expense ₹{Number(dc.expense_amount).toFixed(2)}{dc.expense_note ? ` — ${dc.expense_note}` : ''}
                            </div>
                          )}
                          {dc.note || '—'}
                        </td>
                        {(canSeeApprovalsTab || canSubmitEod) && (
                          <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                            {canSeeApprovalsTab && (dc.status === 'PENDING' || dc.status === 'MISMATCHED') ? (
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Approve closing' : 'View only — approval disabled by Super Admin'}
                                  onClick={() => onResolveClosingMismatch(dc.id, 'APPROVE')}
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Send back / unlock for re-entry' : 'View only — approval disabled by Super Admin'}
                                  onClick={() => openSendBackPrompt(dc)}
                                >
                                  Send Back
                                </button>
                              </div>
                            ) : !isSuper && canSubmitEod && dc.status === 'REJECTED' ? (
                              <button
                                type="button"
                                className="btn btn-primary btn--xs"
                                onClick={() => {
                                  setResubmitClosing(dc);
                                  tallyFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                                }}
                              >
                                Resubmit Now
                              </button>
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
            <div style={{ padding: '0 14px 12px' }}>
              <PaginationBar
                page={closingsPg.page}
                totalPages={closingsPg.totalPages}
                totalItems={closingsPg.totalItems}
                pageSize={closingsPg.pageSize}
                onPageChange={closingsPg.setPage}
              />
            </div>
          </div>
        </div>
      )}

      {subTab === 'approvals' && canSeeApprovalsTab && (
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
                        <td data-label="Date" className="mono cell-title date-nowrap">{fmtDate(c.business_date)}<div className="cell-sub">{c.id}</div></td>
                        <td data-label="Expected" className="num mono">
                          {fmtMoney(c.expected_cash)} / {fmtMoney(c.expected_upi)}
                        </td>
                        <td data-label="Declared" className={`num mono ${c.status === 'MISMATCHED' ? 'text-danger' : 'text-ok'}`}>
                          {fmtMoney(c.actual_cash)} / {fmtMoney(c.actual_upi)}
                          {Number(c.expense_amount || 0) > 0 && (
                            <div className="cell-sub text-warn">+ Exp {fmtMoney(c.expense_amount)}</div>
                          )}
                        </td>
                        <td data-label="Status">
                          <span className={`badge ${badgeClassForStatus(c.status)}`}>
                            {c.status === 'PENDING' ? 'PENDING APPROVAL' : c.status}
                          </span>
                        </td>
                        <td data-label="Note" className="secondary">
                          {Number(c.expense_amount || 0) > 0 && (
                            <div className="cell-sub text-warn" style={{ fontWeight: 600 }}>
                              Expense {fmtMoney(c.expense_amount)}{c.expense_note ? ` — ${c.expense_note}` : ''}
                            </div>
                          )}
                          {c.note || '—'}
                        </td>
                        <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            <button
                              type="button"
                              className="btn btn-tint btn--xs"
                              disabled={!canApprove}
                              title={canApprove ? 'Approve closing' : 'View only — approval disabled by Super Admin'}
                              onClick={() => onResolveClosingMismatch(c.id, 'APPROVE')}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-tint btn--xs"
                              disabled={!canApprove}
                              title={canApprove ? 'Send back for re-entry' : 'View only — approval disabled by Super Admin'}
                              onClick={() => openSendBackPrompt(c)}
                            >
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
                  {cancelPg.pageItems.length === 0 ? (
                    <tr><td colSpan={6} className="empty-cell">No reversal requests in queue.</td></tr>
                  ) : (
                    cancelPg.pageItems.map(req => (
                      <tr key={req.id}>
                        <td data-label="Req #" className="mono cell-title">{req.id}<div className="cell-sub date-nowrap">{fmtStamp(req.created_at)}</div></td>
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
                              <button
                                type="button"
                                className="btn btn-tint btn--xs"
                                disabled={!canApprove}
                                title={canApprove ? 'Approve cancellation' : 'View only — approval disabled by Super Admin'}
                                onClick={() => onReviewCancelRequest(req.id, true)}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger-tint btn--xs"
                                disabled={!canApprove}
                                title={canApprove ? 'Reject cancellation' : 'View only — approval disabled by Super Admin'}
                                onClick={() => onReviewCancelRequest(req.id, false)}
                              >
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
            <div style={{ padding: '0 14px 12px' }}>
              <PaginationBar
                page={cancelPg.page}
                totalPages={cancelPg.totalPages}
                totalItems={cancelPg.totalItems}
                pageSize={cancelPg.pageSize}
                onPageChange={cancelPg.setPage}
              />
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
                    <th className="num">Qty (Strips)</th>
                    <th className="num">Credit Hold</th>
                    <th>Status</th>
                    <th className="num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {qrnPg.pageItems.length === 0 ? (
                    <tr><td colSpan={7} className="empty-cell">No quarantine returns awaiting inspection.</td></tr>
                  ) : (
                    qrnPg.pageItems.map(q => {
                      const med = db.medicines.find(m => m.id === q.medicine_id);
                      const qtyStr = med ? toStrips(q.qty_base, med) : round2(q.qty_base / 10);
                      return (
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
                        <td data-label="Qty" className="num cell-title">{qtyStr} Str</td>
                        <td data-label="Credit" className="num">{fmtMoney(q.credit_amount)}</td>
                        <td data-label="Status">
                          <span className={`badge ${q.status === 'QUARANTINE' ? 'badge--warn' : q.status === 'APPROVED_RESTOCK' ? 'badge--ok' : 'badge--danger'}`}>
                            {q.status === 'QUARANTINE' ? 'Pending Approval' : q.status === 'APPROVED_RESTOCK' ? 'Approved & Credited' : 'Scrapped'}
                          </span>
                        </td>
                        <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                          {q.status === 'QUARANTINE' ? (
                            <div style={{ display: 'inline-flex', gap: 6 }}>
                              <button
                                type="button"
                                className="btn btn-tint btn--xs"
                                disabled={!canApprove}
                                title={canApprove ? 'Approve restock and credit' : 'View only — approval disabled by Super Admin'}
                                onClick={() => onInspectQuarantine && onInspectQuarantine(q.id, true)}
                              >
                                Approve &amp; Credit
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger-tint btn--xs"
                                disabled={!canApprove}
                                title={canApprove ? 'Reject and scrap' : 'View only — approval disabled by Super Admin'}
                                onClick={() => onInspectQuarantine && onInspectQuarantine(q.id, false)}
                              >
                                Scrap
                              </button>
                            </div>
                          ) : (
                            <span className="muted">Reviewed</span>
                          )}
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
                page={qrnPg.page}
                totalPages={qrnPg.totalPages}
                totalItems={qrnPg.totalItems}
                pageSize={qrnPg.pageSize}
                onPageChange={qrnPg.setPage}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
