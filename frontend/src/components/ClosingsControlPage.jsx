import React, { useEffect, useState } from 'react';
import { fmtDate, fmtStamp, getTodayStr, fmtINR, round2, toStrips } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';
import { blockNonNumericKey } from '../utils/validation';
import { apiRequest } from '../utils/api';
import PaginationBar, { usePagination } from './PaginationBar';
import CardDetailModal from './CardDetailModal';
import { RedCloseButton } from './ActionIcons';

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
  );

  useEffect(() => {
    if (initialSubTab === 'approvals' && canSeeApprovalsTab) {
      setSubTab('approvals');
    } else if (!canSeeApprovalsTab && subTab === 'approvals') {
      setSubTab('closing');
    }
  }, [initialSubTab, canSeeApprovalsTab, subTab]);

  const cs = db.closingSummary;
  const shopClosings = db.day_closings.filter(c => c.shop_id === activeShop.shop_id);
  const todayClosing = cs
    ? (cs.targetClosing && cs.targetClosing.business_date === today ? cs.targetClosing : null)
    : shopClosings.find(c => c.business_date === today);

  const isTodayReconciled = todayClosing?.business_date === today && todayClosing?.status === 'RECONCILED';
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

  const expectedCash = cs ? cs.expectedCash : Math.max(0, round2(todayCashSys));
  const expectedUpi = cs ? cs.expectedUpi : Math.max(0, round2(todayUpiSys));

  const [actualCash, setActualCash] = useState(expectedCash > 0 ? expectedCash : '');
  const [actualUpi, setActualUpi] = useState(expectedUpi > 0 ? expectedUpi : '');
  const [expenseAmount, setExpenseAmount] = useState('');
  const [note, setNote] = useState('');

  // Modal Popups: Resubmit Closing + Admin Send Back + KPI Card Detail
  const [resubmitModal, setResubmitModal] = useState(null); // { closing, actualCash, actualUpi, expenseAmount, note }
  const [rejectDraft, setRejectDraft] = useState(null); // { id, business_date, reason }
  const [cardModal, setCardModal] = useState(null); // { key, title, subtitle, loading, data }

  useEffect(() => {
    setActualCash(expectedCash > 0 ? expectedCash : '');
    setActualUpi(expectedUpi > 0 ? expectedUpi : '');
    setExpenseAmount('');
    setNote('');
  }, [expectedCash, expectedUpi, todayClosing?.id, todayClosing?.status]);

  useEffect(() => {
    if (!resubmitModal && !rejectDraft) return undefined;
    function onKey(e) {
      if (e.key !== 'Escape') return;
      if (rejectDraft) setRejectDraft(null);
      else if (resubmitModal) setResubmitModal(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [resubmitModal, rejectDraft]);

  async function openClosingCard(key, title, subtitle, localDc = null) {
    if (key === 'closing_status') {
      setCardModal({ key, title, subtitle, loading: false, data: { closing: localDc || todayClosing } });
      return;
    }
    setCardModal({ key, title, subtitle, loading: true, data: null });
    try {
      const data = await apiRequest(`/closings/card/${key}`);
      setCardModal(prev => (prev && prev.key === key ? { ...prev, loading: false, data } : prev));
    } catch (_) {
      let items = [];
      if (key === 'cash' || key === 'upi') {
        const m = key === 'cash' ? 'Cash' : 'UPI';
        items = db.party_ledger.filter(l => l.date === today && l.mode === m && (!cutoffTime || (l.created_at && new Date(l.created_at).getTime() > cutoffTime)));
      } else if (key === 'credit_sales') {
        items = todaySales.filter(i => i.total - (i.paid || 0) > 0).map(i => ({ ...i, credit_due: round2(i.total - (i.paid || 0)) }));
      }
      setCardModal(prev => (prev && prev.key === key ? { ...prev, loading: false, data: { items } } : prev));
    }
  }

  const hasNewCollectionsSinceApproval =
    todayClosing?.status === 'RECONCILED' &&
    (expectedCash >= 0.01 || expectedUpi >= 0.01);

  const isTodayPending = todayClosing?.status === 'PENDING';
  const isTodayMismatched = todayClosing?.status === 'MISMATCHED';
  const isTodayDone = todayClosing?.status === 'RECONCILED' && !hasNewCollectionsSinceApproval;
  const isTodayReturned = todayClosing?.status === 'REJECTED';

  const cashVariance = round2((Number(actualCash) || 0) + (Number(expenseAmount) || 0) - expectedCash);
  const upiVariance = round2((Number(actualUpi) || 0) - expectedUpi);
  const hasLiveVariance = Math.abs(cashVariance) >= 0.01 || Math.abs(upiVariance) >= 0.01;

  const shopCancelReqs = db.cancel_requests.filter(c => c.shop_id === activeShop.shop_id);
  const shopQuarantine = db.quarantine_items.filter(q => q.shop_id === activeShop.shop_id);
  const pendingQuarantine = shopQuarantine.filter(q => q.status === 'QUARANTINE');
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
    const cleanNote = note.trim();
    onSubmitDayClosing({
      closingId: todayClosing?.id || null,
      shop_id: activeShop.shop_id,
      business_date: today,
      expected_cash: expectedCash,
      expected_upi: expectedUpi,
      actual_cash: round2(Number(actualCash) || 0),
      actual_upi: round2(Number(actualUpi) || 0),
      expense_amount: round2(Number(expenseAmount) || 0),
      expense_note: Number(expenseAmount) > 0 ? cleanNote : '',
      note: cleanNote
    });
    setExpenseAmount('');
    setNote('');
  }

  function openResubmitPopup(dc) {
    if (!dc || !canSubmitEod) return;
    const initCash = dc.actual_cash !== null && dc.actual_cash !== undefined ? Number(dc.actual_cash) : Number(dc.expected_cash || 0);
    const initUpi = dc.actual_upi !== null && dc.actual_upi !== undefined ? Number(dc.actual_upi) : Number(dc.expected_upi || 0);
    const initExp = Number(dc.expense_amount || 0);
    setResubmitModal({
      closing: dc,
      actualCash: initCash > 0 ? initCash : '',
      actualUpi: initUpi > 0 ? initUpi : '',
      expenseAmount: initExp > 0 ? initExp : '',
      note: dc.expense_note || ''
    });
  }

  function handleResubmitSubmit(e) {
    e.preventDefault();
    if (!resubmitModal || !canSubmitEod) return;
    const dc = resubmitModal.closing;
    const expAmt = round2(Number(resubmitModal.expenseAmount) || 0);
    const cleanNote = String(resubmitModal.note || '').trim();
    onSubmitDayClosing({
      closingId: dc.id,
      shop_id: activeShop.shop_id,
      business_date: dc.business_date,
      expected_cash: Number(dc.expected_cash || 0),
      expected_upi: Number(dc.expected_upi || 0),
      actual_cash: round2(Number(resubmitModal.actualCash) || 0),
      actual_upi: round2(Number(resubmitModal.actualUpi) || 0),
      expense_amount: expAmt,
      expense_note: expAmt > 0 ? cleanNote : '',
      note: cleanNote
    });
    setResubmitModal(null);
  }

  function openSendBackPrompt(dc) {
    setRejectDraft({ id: dc.id, business_date: dc.business_date, reason: '' });
  }

  function confirmSendBack(e) {
    if (e) e.preventDefault();
    if (!rejectDraft) return;
    onResolveClosingMismatch(rejectDraft.id, 'REJECT', rejectDraft.reason.trim());
    setRejectDraft(null);
  }

  function badgeClassForStatus(status) {
    if (status === 'RECONCILED') return 'badge--ok';
    if (status === 'MISMATCHED' || status === 'REJECTED') return 'badge--danger';
    return 'badge--warn';
  }

  function statusLabel(status) {
    if (status === 'RECONCILED') return 'Approved';
    if (status === 'PENDING') return 'Pending';
    if (status === 'MISMATCHED') return 'Mismatch';
    if (status === 'REJECTED') return 'Returned';
    return 'Open';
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

      {subTab === 'closing' && (
        <div className="stack-md">
          {/* 1. Today's Day-End Tally Card */}
          <div className="glass-panel panel-pad stack-md">
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h2 className="panel-title">Day-End Tally</h2>
                <span className="badge badge--neutral mono date-nowrap">{fmtDate(today)}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {cs?.nextDayBillsCount > 0 && (
                  <span className="badge badge--accent num">
                    Next Day: {cs.nextDayBillsCount} · {fmtINR(cs.nextDayBillsTotal)}
                  </span>
                )}
                <span className="badge badge--neutral num">
                  {todaySalesCount} Bill{todaySalesCount === 1 ? '' : 's'} · {fmtINR(todayBilledTotal)}
                </span>
              </div>
            </div>

            <div className="grid-4">
              <div
                role="button"
                tabIndex={0}
                className="glass-well well-clickable"
                style={{ padding: '10px 12px' }}
                onClick={() => openClosingCard('cash', `System Cash (${fmtDate(today)})`, 'Cash payments recorded today')}
              >
                <div className="cell-sub">System Cash</div>
                <strong style={{ fontSize: 15.5 }}>{fmtINR(expectedCash)}</strong>
              </div>
              <div
                role="button"
                tabIndex={0}
                className="glass-well well-clickable"
                style={{ padding: '10px 12px' }}
                onClick={() => openClosingCard('upi', `System UPI (${fmtDate(today)})`, 'UPI payments recorded today')}
              >
                <div className="cell-sub">System UPI</div>
                <strong style={{ fontSize: 15.5 }}>{fmtINR(expectedUpi)}</strong>
              </div>
              <div
                role="button"
                tabIndex={0}
                className="glass-well well-clickable"
                style={{ padding: '10px 12px' }}
                onClick={() => openClosingCard('credit_sales', `Credit Sales (${fmtDate(today)})`, 'Pending customer credit bills')}
              >
                <div className="cell-sub">Credit Sales</div>
                <strong style={{ fontSize: 15.5 }}>{fmtINR(todayCreditSales)}</strong>
              </div>
              <div
                role="button"
                tabIndex={0}
                className="glass-well well-clickable"
                style={{ padding: '10px 12px' }}
                onClick={() => openClosingCard('closing_status', `Closing Summary (${fmtDate(todayClosing?.business_date || today)})`, 'Declared vs System Cash/UPI', todayClosing)}
              >
                <div className="cell-sub">Status</div>
                <div style={{ marginTop: 3 }}>
                  <span className={`badge ${badgeClassForStatus(todayClosing?.status || 'OPEN')}`}>
                    {statusLabel(todayClosing?.status || 'OPEN')}
                  </span>
                </div>
              </div>
            </div>

            {isSuper ? null : isTodayDone ? (
              <div className="glass-well" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="text-ok" style={{ fontWeight: 600, fontSize: 13 }}>
                  Approved for {fmtDate(todayClosing.business_date)}
                </span>
                <span className="mono secondary" style={{ fontSize: 12.5 }}>
                  Cash {fmtINR(todayClosing.actual_cash)} · UPI {fmtINR(todayClosing.actual_upi)}
                  {Number(todayClosing.expense_amount || 0) > 0 && ` · Exp ${fmtINR(todayClosing.expense_amount)}`}
                </span>
              </div>
            ) : isTodayPending ? (
              <div className="glass-well" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="text-warn" style={{ fontWeight: 600, fontSize: 13 }}>
                  Submitted — Waiting Admin Approval
                </span>
                <span className="mono secondary" style={{ fontSize: 12.5 }}>
                  Cash {fmtINR(todayClosing.actual_cash)} · UPI {fmtINR(todayClosing.actual_upi)}
                  {Number(todayClosing.expense_amount || 0) > 0 && ` · Exp ${fmtINR(todayClosing.expense_amount)}`}
                </span>
              </div>
            ) : isTodayMismatched ? (
              <div className="glass-well" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="text-danger" style={{ fontWeight: 600, fontSize: 13 }}>
                  Mismatch — Under Admin Review
                </span>
                {todayClosing.note && <span className="secondary" style={{ fontSize: 12.5 }}>{todayClosing.note}</span>}
              </div>
            ) : isTodayReturned ? (
              <div className="glass-well" style={{ padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <span className="text-danger" style={{ fontWeight: 600, fontSize: 13 }}>
                    Returned by Admin
                  </span>
                  {todayClosing.note && <div className="cell-sub" style={{ marginTop: 2 }}>{todayClosing.note}</div>}
                </div>
                {canSubmitEod && (
                  <button
                    type="button"
                    className="btn btn-primary btn--sm"
                    onClick={() => openResubmitPopup(todayClosing)}
                  >
                    Resubmit Closing
                  </button>
                )}
              </div>
            ) : (
              <form onSubmit={handleClosingSubmit} className="stack-sm">
                <div className="grid-3">
                  <div>
                    <label className="label">Physical Cash (₹)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="input num"
                      placeholder="0"
                      value={actualCash}
                      disabled={!canSubmitEod}
                      onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                      onChange={e => setActualCash(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label">UPI Settled (₹)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="input num"
                      placeholder="0"
                      value={actualUpi}
                      disabled={!canSubmitEod}
                      onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                      onChange={e => setActualUpi(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="label">Expense / Kharch (₹, Optional)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="input num"
                      placeholder="0"
                      value={expenseAmount}
                      disabled={!canSubmitEod}
                      onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                      onChange={e => setExpenseAmount(e.target.value)}
                    />
                  </div>
                </div>

                {(Number(expenseAmount) > 0 || hasLiveVariance) && (
                  <div className={`cell-sub ${hasLiveVariance ? 'text-danger' : 'text-ok'}`} style={{ fontWeight: 600 }}>
                    {hasLiveVariance
                      ? `Difference: Cash ${cashVariance >= 0 ? '+' : ''}${fmtINR(cashVariance)} · UPI ${upiVariance >= 0 ? '+' : ''}${fmtINR(upiVariance)}`
                      : `Balanced with Expense (${fmtINR(Number(actualCash) + Number(expenseAmount))})`}
                  </div>
                )}

                <div className="grid-2" style={{ alignItems: 'end' }}>
                  <div>
                    <label className="label">
                      Note / Expense Remark{Number(expenseAmount) > 0 ? ' *' : ' (Optional)'}
                    </label>
                    <input
                      type="text"
                      className="input"
                      required={Number(expenseAmount) > 0}
                      placeholder="e.g. Snacks / Misc expense or cash recount note"
                      value={note}
                      disabled={!canSubmitEod}
                      onChange={e => setNote(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={!canSubmitEod}
                      title={canSubmitEod ? 'Submit Day-End Tally' : 'View only — permission disabled'}
                    >
                      Submit Day-End Tally
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>

          {/* 2. Day-End Closing History */}
          <div className="glass-panel">
            <div className="panel-head">
              <h3 className="panel-title">Closing History</h3>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th className="num">System</th>
                    <th className="num">Declared</th>
                    <th>Status</th>
                    <th>Remark</th>
                    {(canSeeApprovalsTab || canSubmitEod) && <th className="num">Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {closingsPg.pageItems.length === 0 ? (
                    <tr><td colSpan={(canSeeApprovalsTab || canSubmitEod) ? 6 : 5} className="empty-cell">No closing records yet.</td></tr>
                  ) : (
                    closingsPg.pageItems.map(dc => (
                      <tr
                        key={dc.id}
                        style={{ cursor: 'pointer' }}
                        onClick={() => openClosingCard('closing_status', `Closing Summary (${fmtDate(dc.business_date)})`, dc.id, dc)}
                      >
                        <td data-label="Date" className="mono cell-title date-nowrap">{fmtDate(dc.business_date)}</td>
                        <td data-label="System" className="num">{fmtINR(dc.expected_cash + dc.expected_upi)}</td>
                        <td data-label="Declared" className="num">
                          {dc.actual_cash === null ? '—' : fmtINR(dc.actual_cash + dc.actual_upi)}
                          {Number(dc.expense_amount || 0) > 0 && (
                            <div className="cell-sub text-warn">+ Exp {fmtINR(dc.expense_amount)}</div>
                          )}
                        </td>
                        <td data-label="Status">
                          <span className={`badge ${badgeClassForStatus(dc.status)}`}>
                            {statusLabel(dc.status)}
                          </span>
                        </td>
                        <td data-label="Remark" className="secondary">
                          {Number(dc.expense_amount || 0) > 0 && (
                            <div className="cell-sub text-warn" style={{ fontWeight: 600 }}>
                              Exp {fmtINR(dc.expense_amount)}{dc.expense_note ? ` — ${dc.expense_note}` : ''}
                            </div>
                          )}
                          {dc.note || '—'}
                        </td>
                        {(canSeeApprovalsTab || canSubmitEod) && (
                          <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                            {canSeeApprovalsTab && (dc.status === 'PENDING' || dc.status === 'MISMATCHED') ? (
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Approve closing' : 'View only — permission disabled'}
                                  onClick={() => onResolveClosingMismatch(dc.id, 'APPROVE')}
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Send back for re-entry' : 'View only — permission disabled'}
                                  onClick={() => openSendBackPrompt(dc)}
                                >
                                  Send Back
                                </button>
                              </div>
                            ) : !isSuper && canSubmitEod && dc.status === 'REJECTED' ? (
                              <button
                                type="button"
                                className="btn btn-primary btn--xs"
                                onClick={() => openResubmitPopup(dc)}
                              >
                                Resubmit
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
                <h2 className="panel-title">Closing Approvals ({reviewClosings.length})</h2>
                <span className="badge badge--warn">Pending Review</span>
              </div>
              <div className="table-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th className="num">System Cash / UPI</th>
                      <th className="num">Declared</th>
                      <th>Status</th>
                      <th>Remark</th>
                      <th className="num">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviewClosings.map(c => (
                      <tr key={c.id}>
                        <td data-label="Date" className="mono cell-title date-nowrap">{fmtDate(c.business_date)}</td>
                        <td data-label="System" className="num mono">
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
                            {statusLabel(c.status)}
                          </span>
                        </td>
                        <td data-label="Remark" className="secondary">
                          {Number(c.expense_amount || 0) > 0 && (
                            <div className="cell-sub text-warn" style={{ fontWeight: 600 }}>
                              Exp {fmtMoney(c.expense_amount)}{c.expense_note ? ` — ${c.expense_note}` : ''}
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
                              title={canApprove ? 'Approve closing' : 'View only — permission disabled'}
                              onClick={() => onResolveClosingMismatch(c.id, 'APPROVE')}
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-tint btn--xs"
                              disabled={!canApprove}
                              title={canApprove ? 'Send back for re-entry' : 'View only — permission disabled'}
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
              <h2 className="panel-title">Invoice Reversal Requests ({pendingCancelsCount} Pending)</h2>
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
                                title={canApprove ? 'Approve cancellation' : 'View only — permission disabled'}
                                onClick={() => onReviewCancelRequest(req.id, true)}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger-tint btn--xs"
                                disabled={!canApprove}
                                title={canApprove ? 'Reject cancellation' : 'View only — permission disabled'}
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
              <h2 className="panel-title">Quarantine Returns ({pendingQuarantine.length} Pending)</h2>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Return / Invoice</th>
                    <th>Customer</th>
                    <th>Medicine &amp; Batch</th>
                    <th className="num">Qty</th>
                    <th className="num">Credit</th>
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
                              {q.status === 'QUARANTINE' ? 'Pending' : q.status === 'APPROVED_RESTOCK' ? 'Approved' : 'Scrapped'}
                            </span>
                          </td>
                          <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                            {q.status === 'QUARANTINE' ? (
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Approve restock and credit' : 'View only — permission disabled'}
                                  onClick={() => onInspectQuarantine && onInspectQuarantine(q.id, true)}
                                >
                                  Approve &amp; Credit
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Reject and scrap' : 'View only — permission disabled'}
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

      {/* Resubmit Closing Popup Modal */}
      {resubmitModal && (() => {
        const dc = resubmitModal.closing;
        const sysCash = Number(dc.expected_cash || 0);
        const sysUpi = Number(dc.expected_upi || 0);
        const diffC = round2((Number(resubmitModal.actualCash) || 0) + (Number(resubmitModal.expenseAmount) || 0) - sysCash);
        const diffU = round2((Number(resubmitModal.actualUpi) || 0) - sysUpi);
        const hasVar = Math.abs(diffC) >= 0.01 || Math.abs(diffU) >= 0.01;
        return (
          <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setResubmitModal(null); }}>
            <div className="modal" style={{ maxWidth: 520 }}>
              <div className="modal-head">
                <div>
                  <h3 className="panel-title">Resubmit Closing ({fmtDate(dc.business_date)})</h3>
                  {dc.note && <div className="cell-sub text-danger">{dc.note}</div>}
                </div>
                <RedCloseButton onClick={() => setResubmitModal(null)} size="xs" />
              </div>
              <form onSubmit={handleResubmitSubmit}>
                <div className="modal-body stack-sm">
                  <div className="grid-2">
                    <div className="glass-well" style={{ padding: '8px 12px' }}>
                      <div className="cell-sub">System Cash</div>
                      <strong>{fmtINR(sysCash)}</strong>
                    </div>
                    <div className="glass-well" style={{ padding: '8px 12px' }}>
                      <div className="cell-sub">System UPI</div>
                      <strong>{fmtINR(sysUpi)}</strong>
                    </div>
                  </div>
                  <div className="grid-3">
                    <div className="field">
                      <label className="label">Physical Cash (₹)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0"
                        className="input num"
                        value={resubmitModal.actualCash}
                        onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                        onChange={e => setResubmitModal(prev => ({ ...prev, actualCash: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label className="label">UPI Settled (₹)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0"
                        className="input num"
                        value={resubmitModal.actualUpi}
                        onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                        onChange={e => setResubmitModal(prev => ({ ...prev, actualUpi: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label className="label">Expense / Kharch (₹)</label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="0"
                        className="input num"
                        value={resubmitModal.expenseAmount}
                        onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                        onChange={e => setResubmitModal(prev => ({ ...prev, expenseAmount: e.target.value }))}
                      />
                    </div>
                  </div>
                  {(Number(resubmitModal.expenseAmount) > 0 || hasVar) && (
                    <div className={`cell-sub ${hasVar ? 'text-danger' : 'text-ok'}`} style={{ fontWeight: 600 }}>
                      {hasVar
                        ? `Difference: Cash ${diffC >= 0 ? '+' : ''}${fmtINR(diffC)} · UPI ${diffU >= 0 ? '+' : ''}${fmtINR(diffU)}`
                        : 'Balanced with Expense'}
                    </div>
                  )}
                  <div className="field">
                    <label className="label">
                      Note / Expense Remark{Number(resubmitModal.expenseAmount) > 0 ? ' *' : ' (Optional)'}
                    </label>
                    <input
                      type="text"
                      className="input"
                      required={Number(resubmitModal.expenseAmount) > 0}
                      placeholder="Explain recount or petty expense"
                      value={resubmitModal.note}
                      onChange={e => setResubmitModal(prev => ({ ...prev, note: e.target.value }))}
                    />
                  </div>
                </div>
                <div className="modal-foot">
                  <button type="submit" className="btn btn-primary">Submit for Approval</button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* Admin Send Back Modal */}
      {rejectDraft && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setRejectDraft(null); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head">
              <h3 className="panel-title">Send Back Closing ({fmtDate(rejectDraft.business_date)})</h3>
              <RedCloseButton onClick={() => setRejectDraft(null)} size="xs" />
            </div>
            <form onSubmit={confirmSendBack}>
              <div className="modal-body stack-sm">
                <div className="field">
                  <label className="label">Instruction for Operator (Optional)</label>
                  <input
                    type="text"
                    className="input"
                    placeholder="e.g. Recount cash drawer or mention expense bill"
                    value={rejectDraft.reason}
                    onChange={e => setRejectDraft(prev => ({ ...prev, reason: e.target.value }))}
                  />
                </div>
              </div>
              <div className="modal-foot">
                <button type="submit" className="btn btn-close-danger">Send Back to Operator</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Closings KPI Card Detail Popup */}
      <CardDetailModal
        open={Boolean(cardModal)}
        title={cardModal?.title || ''}
        subtitle={cardModal?.subtitle || ''}
        loading={Boolean(cardModal?.loading)}
        onClose={() => setCardModal(null)}
      >
        {(cardModal?.key === 'cash' || cardModal?.key === 'upi') && (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Date &amp; Ref</th>
                  <th>Party</th>
                  <th>Mode &amp; Details</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {!(cardModal.data?.items?.length) ? (
                  <tr><td colSpan={4} className="empty-cell">No entries found for this counter.</td></tr>
                ) : (
                  cardModal.data.items.map(l => {
                    const netAmt = l.credit - l.debit;
                    return (
                      <tr key={l.id}>
                        <td data-label="Ref"><div className="mono cell-title">{l.ref_doc}</div><div className="cell-sub date-nowrap">{fmtDate(l.date)}</div></td>
                        <td data-label="Party" className="cell-title">{l.party_name || l.type}</td>
                        <td data-label="Details"><span className="badge badge--neutral">{l.mode}</span> {l.note && <span className="cell-sub">{l.note}</span>}</td>
                        <td data-label="Amount" className={`num cell-title ${netAmt >= 0 ? 'text-ok' : 'text-danger'}`}>{fmtINR(Math.abs(netAmt))}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {cardModal?.key === 'credit_sales' && (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Customer</th>
                  <th className="num">Total</th>
                  <th className="num">Credit Due</th>
                  <th className="num">View</th>
                </tr>
              </thead>
              <tbody>
                {!(cardModal.data?.items?.length) ? (
                  <tr><td colSpan={5} className="empty-cell">No credit invoices pending.</td></tr>
                ) : (
                  cardModal.data.items.map(inv => (
                    <tr key={inv.id}>
                      <td data-label="Invoice #" className="mono cell-title">{inv.id}<div className="cell-sub date-nowrap">{fmtDate(inv.date)}</div></td>
                      <td data-label="Customer" className="cell-title">{inv.party_name}</td>
                      <td data-label="Total" className="num">{fmtINR(inv.total)}</td>
                      <td data-label="Due" className="num cell-title text-warn">{fmtINR(inv.credit_due)}</td>
                      <td data-label="View" className="num">
                        <button type="button" className="btn btn-tint btn--xs" onClick={() => { setCardModal(null); openRelatedDoc('SALE', inv.id); }}>
                          View
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {cardModal?.key === 'closing_status' && (() => {
          const dc = cardModal.data?.closing;
          if (!dc) return <div className="empty-cell">Day closing is currently Open (not yet submitted).</div>;
          return (
            <div className="stack-md">
              <div className="grid-3">
                <div className="glass-well" style={{ padding: '10px 12px' }}>
                  <div className="cell-sub">System Cash / UPI</div>
                  <strong>{fmtMoney(dc.expected_cash)} / {fmtMoney(dc.expected_upi)}</strong>
                </div>
                <div className="glass-well" style={{ padding: '10px 12px' }}>
                  <div className="cell-sub">Declared Cash / UPI</div>
                  <strong>{dc.actual_cash === null ? '—' : `${fmtMoney(dc.actual_cash)} / ${fmtMoney(dc.actual_upi)}`}</strong>
                </div>
                <div className="glass-well" style={{ padding: '10px 12px' }}>
                  <div className="cell-sub">Expense Claimed</div>
                  <strong className={Number(dc.expense_amount || 0) > 0 ? 'text-warn' : ''}>{fmtMoney(dc.expense_amount || 0)}</strong>
                </div>
              </div>
              {(dc.expense_note || dc.note) && (
                <div className="glass-well" style={{ padding: '10px 14px' }}>
                  {dc.expense_note && <div style={{ fontSize: 13 }}><strong>Expense:</strong> {dc.expense_note}</div>}
                  {dc.note && <div style={{ fontSize: 12.5, marginTop: dc.expense_note ? 4 : 0 }} className="secondary">{dc.note}</div>}
                </div>
              )}
            </div>
          );
        })()}
      </CardDetailModal>
    </div>
  );
}
