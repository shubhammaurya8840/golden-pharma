import React, { useEffect, useRef, useState } from 'react';
import { fmtDate, getTodayStr, daysUntil, fmtINR, formatStripQty, isDLExpired, round2, toStrips } from '../utils/pharmaMath';
import { printElementNode } from '../utils/printDoc';
import { hasPerm } from '../utils/permissions';
import PrintHeader from './PrintHeader';
import PaginationBar, { usePagination } from './PaginationBar';
import { RedCloseButton } from './ActionIcons';

export default function PartiesKhataPage({
  db,
  user,
  initialFilter = 'all',
  onQueryChange,
  onFetchPartyDetail,
  onOpenAddParty,
  onOpenEditParty,
  onOpenPayment,
  onOpenDoc,
  onSendOverdueReminder,
  onToast
}) {
  const isSuper = user.role === 'SUPERADMIN';
  const canManageParties = !isSuper && hasPerm(user, 'manage_parties');
  const canSendReminder = !isSuper && (hasPerm(user, 'create_sales') || hasPerm(user, 'manage_parties'));
  const canSeeSuppliers = isSuper || hasPerm(user, 'manage_parties') || hasPerm(user, 'create_purchase');
  const [filter, setFilter] = useState(initialFilter || 'all'); // 'all' | 'Customer' | 'Supplier' | 'overdue'
  const [search, setSearch] = useState('');
  const [drawerPartyId, setDrawerPartyId] = useState(null);
  const [drawerDetail, setDrawerDetail] = useState(null);
  const [drawerTab, setDrawerTab] = useState('medicines'); // 'medicines' | 'bills' | 'payments' | 'khata'
  const drawerPrintRef = useRef(null);
  const searchTimerRef = useRef(null);
  const activeDrawerIdRef = useRef(null);
  const today = getTodayStr();

  useEffect(() => {
    if (initialFilter) setFilter(initialFilter);
  }, [initialFilter]);

  const overdueInvoices = db.sales_invoices.filter(inv => {
    const unpaid = inv.total - (inv.paid || 0);
    return inv.status !== 'REVERSED' && unpaid > 0 && daysUntil(inv.due_date) < 0;
  });
  const pendingReminderInvoices = overdueInvoices.filter(i => !i.reminder_sent_at);

  function getPartyStats(p) {
    const isCust = p.type === 'Customer';
    const docs = isCust
      ? db.sales_invoices.filter(i => i.party_id === p.id && i.status !== 'REVERSED')
      : db.purchases.filter(x => x.supplier_id === p.id);

    const ledgerEntries = db.party_ledger.filter(l => l.party_id === p.id);
    const paymentEntries = ledgerEntries.filter(
      l => l.mode || l.ref_doc.startsWith('PAY-') || l.ref_doc.includes('/RCPT') || l.ref_doc.includes('/PAY')
    );
    const totalBilledOrBought = docs.reduce((s, d) => s + Number(d.total || 0), 0);
    const totalPaidOrRec = paymentEntries.reduce((s, l) => s + (isCust ? Number(l.credit || 0) : Number(l.debit || 0)), 0);

    let totalStrips = 0;
    let totalFreeStrips = 0;
    let totalBaseUnits = 0;

    if (isCust) {
      docs.forEach(inv => {
        (inv.items || []).forEach(it => {
          const med = db.medicines.find(m => m.id === it.medicine_id);
          const tps = med?.tabs_per_strip || 10;
          totalBaseUnits += Number(it.base_qty || 0);
          totalStrips += round2(Number(it.base_qty || 0) / tps);
        });
      });
    } else {
      docs.forEach(pur => {
        (pur.items || []).forEach(it => {
          const med = db.medicines.find(m => m.id === it.medicine_id);
          const tps = med?.tabs_per_strip || 10;
          const rec = Number(it.received_strips || 0);
          const free = Number(it.free_strips || 0);
          totalStrips += rec;
          totalFreeStrips += free;
          totalBaseUnits += (rec + free) * tps;
        });
      });
    }

    return {
      isCust,
      docs,
      ledgerEntries,
      totalBilledOrBought: round2(totalBilledOrBought),
      totalPaidOrRec: round2(totalPaidOrRec),
      totalStrips: round2(totalStrips),
      totalFreeStrips,
      totalBaseUnits
    };
  }

  const srvMode = Boolean(onQueryChange && db.pagination?.parties);
  const filteredParties = srvMode
    ? db.parties
    : db.parties.filter(p => {
        const q = search.trim().toLowerCase();
        if (filter === 'Customer' && p.type !== 'Customer') return false;
        if (filter === 'Supplier' && p.type !== 'Supplier') return false;
        if (filter === 'overdue' && !pendingReminderInvoices.some(i => i.party_id === p.id)) return false;
        return !q || p.name.toLowerCase().includes(q) || p.mobile.includes(q) || p.gstin.toLowerCase().includes(q);
      });
  const clientPartiesPg = usePagination(filteredParties, 12);
  const partiesPg = srvMode
    ? {
        page: db.pagination.parties.page,
        totalPages: db.pagination.parties.totalPages,
        totalItems: db.pagination.parties.totalItems,
        pageSize: db.pagination.parties.limit,
        pageItems: filteredParties,
        setPage: p => onQueryChange({ filter, search, page: p, limit: db.pagination.parties.limit })
      }
    : clientPartiesPg;

  const drawerParty = drawerPartyId ? (drawerDetail?.party || db.parties.find(p => p.id === drawerPartyId)) : null;
  const drawerStats = drawerDetail?.stats
    ? { ...drawerDetail.stats, totalBilledOrBought: drawerDetail.stats.totalBilled }
    : (drawerParty ? getPartyStats(drawerParty) : null);
  const drawerPayRows = drawerStats
    ? drawerStats.ledgerEntries
        .filter(l => l.mode || l.ref_doc.startsWith('PAY-') || l.ref_doc.includes('/RCPT') || l.ref_doc.includes('/PAY'))
        .slice()
        .reverse()
    : [];
  const drawerKhataRows = drawerStats && drawerParty
    ? (() => {
        let run = Number(drawerParty.openingBalance || 0);
        return drawerStats.ledgerEntries
          .map(entry => {
            run = drawerParty.type === 'Customer'
              ? round2(run + entry.debit - entry.credit)
              : round2(run + entry.credit - entry.debit);
            return { ...entry, runBalance: run };
          })
          .slice()
          .reverse();
      })()
    : [];
  const drawerPayPg = usePagination(drawerPayRows, 10);
  const drawerKhataPg = usePagination(drawerKhataRows, 10);

  function buildMedicineBreakdown(party, stats) {
    if (stats?.medicineBreakdown) {
      return stats.medicineBreakdown.map(m => ({
        name: m.name,
        med: null,
        batches: new Set(m.batches || []),
        baseQty: m.strips * 10,
        strips: m.strips,
        freeStrips: m.freeStrips || 0,
        totalAmount: m.amount,
        billCount: 1
      }));
    }
    const map = new Map();
    if (stats.isCust) {
      stats.docs.forEach(inv => {
        (inv.items || []).forEach(it => {
          const key = it.medicine_id || it.medicine_name;
          const med = db.medicines.find(m => m.id === it.medicine_id);
          const cur = map.get(key) || {
            name: it.medicine_name,
            med,
            batches: new Set(),
            baseQty: 0,
            strips: 0,
            freeStrips: 0,
            totalAmount: 0,
            billCount: 0
          };
          cur.batches.add(it.batch_no);
          cur.baseQty += Number(it.base_qty || 0);
          cur.strips = round2(cur.strips + Number(it.base_qty || 0) / (med?.tabs_per_strip || 10));
          cur.totalAmount = round2(cur.totalAmount + Number(it.amount || 0));
          cur.billCount += 1;
          map.set(key, cur);
        });
      });
    } else {
      stats.docs.forEach(pur => {
        (pur.items || []).forEach(it => {
          const key = it.medicine_id || it.medicine_name;
          const med = db.medicines.find(m => m.id === it.medicine_id);
          const cur = map.get(key) || {
            name: it.medicine_name,
            med,
            batches: new Set(),
            baseQty: 0,
            strips: 0,
            freeStrips: 0,
            totalAmount: 0,
            billCount: 0
          };
          const rec = Number(it.received_strips || 0);
          const free = Number(it.free_strips || 0);
          cur.batches.add(it.batch_no);
          cur.strips += rec;
          cur.freeStrips += free;
          cur.baseQty += (rec + free) * (med?.tabs_per_strip || 10);
          cur.totalAmount = round2(cur.totalAmount + Number(it.amount || 0));
          cur.billCount += 1;
          map.set(key, cur);
        });
      });
    }
    return [...map.values()];
  }

  async function copyReminder(inv) {
    if (!canSendReminder) return onToast('View only — reminder permission disabled.', 'err');
    if (inv.reminder_sent_at) {
      return onToast(`Reminder already sent on ${fmtDate(inv.reminder_sent_at)}.`, 'info');
    }
    const due = round2(inv.total - (inv.paid || 0));
    const daysLate = Math.abs(daysUntil(inv.due_date));
    const msg = `Golden Pharma Payment Reminder: Invoice ${inv.id} dated ${fmtDate(inv.date)} for ${fmtINR(due)} is overdue by ${daysLate} days (15-day credit term). Please remit payment at the earliest.`;
    navigator.clipboard?.writeText(msg).catch(() => {});
    await onSendOverdueReminder(inv.id);
  }

  function closePartyDrawer() {
    activeDrawerIdRef.current = null;
    setDrawerPartyId(null);
    setDrawerDetail(null);
  }

  useEffect(() => {
    if (!drawerPartyId) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') closePartyDrawer();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerPartyId]);

  async function openPartyDrawer(partyId) {
    activeDrawerIdRef.current = partyId;
    setDrawerPartyId(partyId);
    setDrawerDetail(null);
    setDrawerTab('medicines');
    drawerPayPg.setPage(1);
    drawerKhataPg.setPage(1);
    if (onFetchPartyDetail) {
      try {
        const res = await onFetchPartyDetail(partyId);
        if (activeDrawerIdRef.current === partyId) {
          setDrawerDetail(res);
        }
      } catch (_) {}
    }
  }

  function applyFilter(nextFilter) {
    setFilter(nextFilter);
    if (onQueryChange) {
      onQueryChange({ filter: nextFilter, search, page: 1, limit: 12 });
    } else {
      clientPartiesPg.setPage(1);
    }
  }

  function handleSearchChange(val) {
    setSearch(val);
    if (!onQueryChange) {
      clientPartiesPg.setPage(1);
      return;
    }
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      onQueryChange({ filter, search: val, page: 1, limit: 12 });
    }, 250);
  }

  const allTabCnt = db.partyCounts ? db.partyCounts.all : db.parties.length;
  const custTabCnt = db.partyCounts ? db.partyCounts.Customer : db.parties.filter(p => p.type === 'Customer').length;
  const supTabCnt = db.partyCounts ? db.partyCounts.Supplier : db.parties.filter(p => p.type === 'Supplier').length;
  const ovTabCnt = db.partyCounts ? db.partyCounts.overduePending : overdueInvoices.filter(i => !i.reminder_sent_at).length;

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div className="pill-group">
          <button type="button" className={`pill-btn ${filter === 'all' ? 'active' : ''}`} onClick={() => applyFilter('all')}>
            All Parties ({allTabCnt})
          </button>
          <button type="button" className={`pill-btn ${filter === 'Customer' ? 'active' : ''}`} onClick={() => applyFilter('Customer')}>
            Customers ({custTabCnt})
          </button>
          {canSeeSuppliers && (
            <button type="button" className={`pill-btn ${filter === 'Supplier' ? 'active' : ''}`} onClick={() => applyFilter('Supplier')}>
              Suppliers ({supTabCnt})
            </button>
          )}
          <button type="button" className={`pill-btn ${filter === 'overdue' ? 'active' : ''}`} onClick={() => applyFilter('overdue')}>
            15-Day Overdue ({ovTabCnt})
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 240px', justifyContent: 'flex-end' }}>
          <input
            type="text"
            className="input input--sm"
            style={{ flex: '1 1 180px', maxWidth: 240 }}
            placeholder="Search party, mobile, GSTIN..."
            value={search}
            onChange={e => handleSearchChange(e.target.value)}
          />
          {!isSuper && (
            <>
              <button
                type="button"
                className={`btn btn--sm ${filter === 'Supplier' ? 'btn-glass' : 'btn-primary'}`}
                disabled={!canManageParties}
                title={canManageParties ? 'Add new customer' : 'View only — permission disabled by Super Admin'}
                onClick={() => onOpenAddParty('Customer')}
              >
                + Add Customer
              </button>
              {canSeeSuppliers && (
                <button
                  type="button"
                  className={`btn btn--sm ${filter === 'Supplier' ? 'btn-primary' : 'btn-tint'}`}
                  disabled={!canManageParties}
                  title={canManageParties ? 'Add new supplier' : 'View only — permission disabled by Super Admin'}
                  onClick={() => onOpenAddParty('Supplier')}
                >
                  + Add Supplier
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Party Directory */}
      <div className="glass-panel">
        <div className="panel-head">
          <h2 className="panel-title">Customers &amp; Suppliers</h2>
          <span className="cell-sub">Click any row for medicine, bill &amp; payment history</span>
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Party</th>
                <th className="num">Activity</th>
                <th className="num">Balance</th>
                <th className="num">Actions</th>
              </tr>
            </thead>
            <tbody>
              {partiesPg.pageItems.length === 0 ? (
                <tr><td colSpan={4} className="empty-cell">No matching parties found.</td></tr>
              ) : (
                partiesPg.pageItems.map(p => {
                  const dlExp = isDLExpired(p.dlExpiry);
                  const srvStat = db.partyStatsById?.[p.id];
                  const st = srvStat
                    ? {
                        isCust: p.type === 'Customer',
                        docCount: srvStat.docCount,
                        totalStrips: srvStat.totalStrips,
                        totalFreeStrips: srvStat.totalFreeStrips,
                        totalPaidOrRec: srvStat.totalPaidOrRec
                      }
                    : (() => {
                        const s = getPartyStats(p);
                        return { ...s, docCount: s.docs.length };
                      })();
                  const partyOverdue = srvMode
                    ? db.partyOverdueById?.[p.id]
                    : (pendingReminderInvoices.find(i => i.party_id === p.id) || overdueInvoices.find(i => i.party_id === p.id));
                  return (
                    <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => openPartyDrawer(p.id)}>
                      <td data-label="Party">
                        <div className="cell-title" style={{ color: 'var(--accent)' }}>
                          {p.name}{' '}
                          {partyOverdue && !partyOverdue.reminder_sent_at && <span className="badge badge--danger">15d Overdue</span>}
                          {dlExp && <span className="badge badge--danger" style={{ marginLeft: 4 }}>DL Expired</span>}
                        </div>
                        <div className="cell-sub">{p.type} · {p.mobile}</div>
                      </td>
                      <td data-label="Activity" className="num">
                        <div className="cell-title">{st.docCount} {st.isCust ? 'Bills' : 'Purchases'}</div>
                        <div className="cell-sub">
                          {st.totalStrips} Str{st.totalFreeStrips > 0 ? ` (+${st.totalFreeStrips}F)` : ''}
                        </div>
                      </td>
                      <td data-label="Balance" className="num">
                        <div className={`cell-title ${p.type === 'Customer' ? 'text-ok' : 'text-warn'}`}>
                          {fmtINR(Math.abs(p.currentBalance))}
                        </div>
                        <div className="cell-sub">
                          {p.currentBalance === 0 ? 'Settled' : p.type === 'Customer' ? 'Receivable' : 'Payable'} · {st.isCust ? 'Rec' : 'Paid'} {fmtINR(st.totalPaidOrRec)}
                        </div>
                      </td>
                      <td data-label="Actions" className="num" style={{ whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          {!isSuper && partyOverdue && (
                            partyOverdue.reminder_sent_at ? (
                              <span className="badge badge--ok date-nowrap">Reminded ({fmtDate(partyOverdue.reminder_sent_at)})</span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-tint btn--xs"
                                disabled={!canSendReminder}
                                title={canSendReminder ? 'Send overdue payment reminder' : 'View only — reminder permission disabled'}
                                onClick={() => copyReminder(partyOverdue)}
                              >
                                Send Reminder
                              </button>
                            )
                          )}
                          {!isSuper && (
                            <>
                              <button
                                type="button"
                                className="btn btn-glass btn--xs"
                                disabled={!canManageParties}
                                title={canManageParties ? 'Record payment' : 'View only — permission disabled by Super Admin'}
                                onClick={() => onOpenPayment(p.id)}
                              >
                                + Pay
                              </button>
                              <button
                                type="button"
                                className="btn btn-glass btn--xs"
                                disabled={!canManageParties}
                                title={canManageParties ? 'Edit party' : 'View only — permission disabled by Super Admin'}
                                onClick={() => onOpenEditParty(p)}
                              >
                                Edit
                              </button>
                            </>
                          )}
                        </div>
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
            page={partiesPg.page}
            totalPages={partiesPg.totalPages}
            totalItems={partiesPg.totalItems}
            pageSize={partiesPg.pageSize}
            onPageChange={partiesPg.setPage}
          />
        </div>
      </div>

      {/* Party 360° Record Slide-Over Drawer */}
      {drawerPartyId && drawerParty && drawerStats && (
        <>
          <div className="drawer-backdrop no-print" onClick={closePartyDrawer} />
          <aside className="drawer">
            <div className="panel-head no-print">
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <h3 className="panel-title">{drawerParty.name} — Complete {drawerParty.type} Record</h3>
                <div className="cell-sub mono" style={{ wordBreak: 'break-word' }}>
                  Ph: {drawerParty.mobile} · GSTIN: {drawerParty.gstin} · DL: {drawerParty.dlNo}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
                {!isSuper && (
                  <button
                    type="button"
                    className="btn btn-tint btn--sm"
                    disabled={!canManageParties}
                    title={canManageParties ? 'Record payment' : 'View only — permission disabled by Super Admin'}
                    onClick={() => onOpenPayment(drawerParty.id)}
                  >
                    + Payment
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-glass btn--sm"
                  onClick={() => printElementNode(drawerPrintRef.current)}
                >
                  Print
                </button>
                <RedCloseButton onClick={closePartyDrawer} size="sm" />
              </div>
            </div>

            <div className="modal-body stack-md">
              {/* 4 Summary Metrics (Clickable -> jump to breakdown tab) */}
              <div className="grid-4">
                <div role="button" tabIndex={0} className="glass-well well-clickable" style={{ padding: '10px 12px' }} onClick={() => setDrawerTab('bills')}>
                  <div className="cell-sub">{drawerStats.isCust ? 'Total Billed' : 'Total Purchased'}</div>
                  <strong>{fmtINR(drawerStats.totalBilledOrBought)}</strong>
                </div>
                <div role="button" tabIndex={0} className="glass-well well-clickable" style={{ padding: '10px 12px' }} onClick={() => setDrawerTab('payments')}>
                  <div className="cell-sub">{drawerStats.isCust ? 'Total Received' : 'Total Paid'}</div>
                  <strong className="text-ok">{fmtINR(drawerStats.totalPaidOrRec)}</strong>
                </div>
                <div role="button" tabIndex={0} className="glass-well well-clickable" style={{ padding: '10px 12px' }} onClick={() => setDrawerTab('medicines')}>
                  <div className="cell-sub">{drawerStats.isCust ? 'Strips Sold' : 'Strips Bought'}</div>
                  <strong>
                    {drawerStats.totalStrips} Str{drawerStats.totalFreeStrips > 0 ? ` (+${drawerStats.totalFreeStrips}F)` : ''}
                  </strong>
                </div>
                <div role="button" tabIndex={0} className="glass-well well-clickable" style={{ padding: '10px 12px' }} onClick={() => setDrawerTab('khata')}>
                  <div className="cell-sub">Net {drawerStats.isCust ? 'Receivable' : 'Payable'}</div>
                  <strong className={drawerStats.isCust ? 'text-ok' : 'text-warn'}>
                    {fmtINR(drawerParty.currentBalance)}
                  </strong>
                </div>
              </div>

              {/* Drawer Sub-Tabs */}
              <div className="seg-group no-print" style={{ alignSelf: 'flex-start', flexWrap: 'wrap' }}>
                <button type="button" className={`seg-btn ${drawerTab === 'medicines' ? 'active' : ''}`} onClick={() => setDrawerTab('medicines')}>
                  Medicine Breakdown
                </button>
                <button type="button" className={`seg-btn ${drawerTab === 'bills' ? 'active' : ''}`} onClick={() => setDrawerTab('bills')}>
                  {drawerStats.isCust ? `Sales Bills (${drawerStats.docs.length})` : `Purchases (${drawerStats.docs.length})`}
                </button>
                <button type="button" className={`seg-btn ${drawerTab === 'payments' ? 'active' : ''}`} onClick={() => setDrawerTab('payments')}>
                  Payments
                </button>
                <button type="button" className={`seg-btn ${drawerTab === 'khata' ? 'active' : ''}`} onClick={() => setDrawerTab('khata')}>
                  Khata Statement
                </button>
              </div>

              {/* TAB 1: Medicine-Wise Strip & Amount Breakdown */}
              {drawerTab === 'medicines' && (
                <div className="table-well">
                  <table className="tbl">
                      <thead>
                        <tr>
                          <th>Medicine</th>
                          <th>Batches</th>
                          <th className="num">{drawerStats.isCust ? 'Quantity' : 'Paid + Free Str'}</th>
                          <th className="num">Total Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(() => {
                          const meds = buildMedicineBreakdown(drawerParty, drawerStats);
                          if (meds.length === 0) {
                            return <tr><td colSpan={4} className="empty-cell">No medicines transacted with this party yet.</td></tr>;
                          }
                          return meds.map((m, idx) => (
                            <tr key={idx}>
                              <td data-label="Medicine" className="cell-title">{m.name}<div className="cell-sub">{m.billCount} line(s)</div></td>
                              <td data-label="Batches" className="mono secondary">{[...m.batches].join(', ')}</td>
                              <td data-label="Qty" className="num mono">
                                {drawerStats.isCust
                                  ? `${toStrips(m.baseQty, m.med)} Str (${m.med ? formatStripQty(m.baseQty, m.med) : `${m.strips} Str`})`
                                  : `${m.strips} Paid${m.freeStrips > 0 ? ` + ${m.freeStrips} Free` : ''} Str`}
                              </td>
                              <td data-label="Total" className="num cell-title">{fmtINR(m.totalAmount)}</td>
                            </tr>
                          ));
                        })()}
                      </tbody>
                  </table>
                </div>
              )}

              {/* TAB 2: All Bills / Purchases with Item Details */}
              {drawerTab === 'bills' && (
                <div className="table-well">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th>{drawerStats.isCust ? 'Bill #' : 'Purchase #'}</th>
                        <th>Date</th>
                        <th>Medicines &amp; Strips</th>
                        <th className="num">Total</th>
                        <th className="num">Open</th>
                      </tr>
                    </thead>
                    <tbody>
                      {drawerStats.docs.length === 0 ? (
                        <tr><td colSpan={5} className="empty-cell">No bills recorded for this party.</td></tr>
                      ) : (
                        drawerStats.docs.map(doc => (
                          <tr key={doc.id}>
                            <td data-label={drawerStats.isCust ? 'Bill #' : 'Purchase #'} className="mono cell-title">
                              {doc.id}
                              {doc.supplier_inv_no && <div className="cell-sub">Sup: {doc.supplier_inv_no}</div>}
                            </td>
                            <td data-label="Date" className="secondary date-nowrap">{fmtDate(doc.date)}</td>
                            <td data-label="Medicines">
                              {doc.items.map((it, i) => (
                                <div key={i} style={{ fontSize: 12 }}>
                                  <strong>{it.medicine_name}</strong>{' '}
                                  <span className="mono secondary">
                                    {drawerStats.isCust
                                      ? `${it.cartons}C·${it.strips}S · ${it.batch_no}`
                                      : `${it.received_strips}+${it.free_strips || 0}F Str · ${it.batch_no}`}
                                  </span>
                                </div>
                              ))}
                            </td>
                            <td data-label="Total" className="num cell-title">{fmtINR(doc.total)}</td>
                            <td data-label="Open" className="num">
                              <button
                                type="button"
                                className="btn btn-tint btn--xs"
                                onClick={() => onOpenDoc({ ...doc, docType: drawerStats.isCust ? 'SALE' : 'PURCHASE' })}
                              >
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

              {/* TAB 3: Payment History (Newest First + Paginated) */}
              {drawerTab === 'payments' && (
                <div className="stack-xs">
                  <div className="table-well">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Ref</th>
                          <th>Mode &amp; Particulars</th>
                          <th>Note</th>
                          <th className="num">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {drawerPayPg.pageItems.length === 0 ? (
                          <tr><td colSpan={5} className="empty-cell">No payments recorded yet.</td></tr>
                        ) : (
                          drawerPayPg.pageItems.map(p => (
                            <tr key={p.id}>
                              <td data-label="Date" className="secondary date-nowrap">{fmtDate(p.date)}</td>
                              <td data-label="Ref" className="mono cell-title">{p.ref_doc}</td>
                              <td data-label="Particulars">
                                {p.type}
                                {p.mode && <span className="badge badge--accent" style={{ marginLeft: 6 }}>{p.mode}</span>}
                              </td>
                              <td data-label="Note" className="secondary">{p.note || '—'}</td>
                              <td data-label="Amount" className="num cell-title text-ok">
                                {fmtINR(drawerStats.isCust ? p.credit : p.debit)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    page={drawerPayPg.page}
                    totalPages={drawerPayPg.totalPages}
                    totalItems={drawerPayPg.totalItems}
                    pageSize={drawerPayPg.pageSize}
                    onPageChange={drawerPayPg.setPage}
                  />
                </div>
              )}

              {/* TAB 4: Full Running Khata Statement (Newest Entries Top + Paginated) */}
              {drawerTab === 'khata' && (
                <div className="stack-xs">
                  <div className="table-well">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Ref</th>
                          <th>Particulars &amp; Medicines</th>
                          <th className="num">Debit</th>
                          <th className="num">Credit</th>
                          <th className="num">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {drawerKhataPg.pageItems.map(entry => {
                          const linkedSale = db.sales_invoices.find(i => i.id === entry.ref_doc);
                          const linkedPurchase = db.purchases.find(p => entry.ref_doc === p.id || entry.ref_doc.startsWith(`${p.id} `));
                          const linkedDoc = linkedSale
                            ? { ...linkedSale, docType: 'SALE' }
                            : linkedPurchase
                              ? { ...linkedPurchase, docType: 'PURCHASE' }
                              : null;
                          const itemSummary = linkedSale
                            ? linkedSale.items.map(it => `${it.medicine_name} (${it.cartons}C·${it.strips}S · ${it.batch_no})`).join(', ')
                            : linkedPurchase
                              ? linkedPurchase.items.map(it => `${it.medicine_name} (${it.received_strips}+${it.free_strips || 0}F Str · ${it.batch_no})`).join(', ')
                              : '';

                          return (
                            <tr key={entry.id}>
                              <td data-label="Date" className="secondary date-nowrap">{fmtDate(entry.date)}</td>
                              <td data-label="Ref" className="mono">
                                {linkedDoc ? (
                                  <button type="button" className="btn-link mono" onClick={() => onOpenDoc(linkedDoc)}>
                                    {entry.ref_doc}
                                  </button>
                                ) : entry.ref_doc}
                              </td>
                              <td data-label="Particulars">
                                <div>{entry.type}</div>
                                {itemSummary && <div className="cell-sub" style={{ color: 'var(--ink-2)' }}>{itemSummary}</div>}
                                {entry.note && <div className="cell-sub">{entry.note}</div>}
                              </td>
                              <td data-label="Debit" className="num">{entry.debit ? fmtINR(entry.debit) : '—'}</td>
                              <td data-label="Credit" className="num">{entry.credit ? fmtINR(entry.credit) : '—'}</td>
                              <td data-label="Balance" className="num cell-title">{fmtINR(entry.runBalance)}</td>
                            </tr>
                          );
                        })}
                        <tr>
                          <td data-label="Date">—</td>
                          <td data-label="Ref" className="mono">OPENING</td>
                          <td data-label="Particulars">Opening Balance</td>
                          <td data-label="Debit" className="num">—</td>
                          <td data-label="Credit" className="num">—</td>
                          <td data-label="Balance" className="num cell-title">{fmtINR(drawerParty.openingBalance)}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <PaginationBar
                    page={drawerKhataPg.page}
                    totalPages={drawerKhataPg.totalPages}
                    totalItems={drawerKhataPg.totalItems}
                    pageSize={drawerKhataPg.pageSize}
                    onPageChange={drawerKhataPg.setPage}
                  />
                </div>
              )}
            </div>

            {/* Unified A4 Print Sheet for Party Statement / Khata */}
            <div ref={drawerPrintRef} className="print-only-sheet invoice-sheet">
              <PrintHeader
                title={`${drawerParty.type} Statement`}
                docNo={drawerParty.id}
                date={today}
                extraLines={[
                  `View: ${
                    drawerTab === 'medicines'
                      ? 'Medicine Breakdown'
                      : drawerTab === 'bills'
                        ? drawerStats.isCust ? 'Sales Bills' : 'Purchases'
                        : drawerTab === 'payments'
                          ? 'Payments'
                          : 'Khata Statement'
                  }`
                ]}
              />

              <div className="inv-party-box">
                <div>
                  <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#64748B' }}>
                    {drawerParty.type} Details
                  </div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>{drawerParty.name}</div>
                  <div style={{ color: '#475569' }}>{drawerParty.state} · Ph: {drawerParty.mobile}</div>
                  <div className="mono" style={{ fontSize: 11 }}>
                    GSTIN: {drawerParty.gstin} · DL: {drawerParty.dlNo}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#64748B' }}>
                    Net {drawerStats.isCust ? 'Receivable' : 'Payable'}
                  </div>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>{fmtINR(drawerParty.currentBalance)}</div>
                </div>
              </div>

              <div className="inv-summary-strip">
                <div className="inv-summary-box">
                  <div style={{ fontSize: 10, color: '#64748B' }}>{drawerStats.isCust ? 'Total Billed' : 'Total Purchased'}</div>
                  <strong>{fmtINR(drawerStats.totalBilledOrBought)}</strong>
                </div>
                <div className="inv-summary-box">
                  <div style={{ fontSize: 10, color: '#64748B' }}>{drawerStats.isCust ? 'Total Received' : 'Total Paid'}</div>
                  <strong>{fmtINR(drawerStats.totalPaidOrRec)}</strong>
                </div>
                <div className="inv-summary-box">
                  <div style={{ fontSize: 10, color: '#64748B' }}>{drawerStats.isCust ? 'Strips Sold' : 'Strips Bought'}</div>
                  <strong>{drawerStats.totalStrips} Str{drawerStats.totalFreeStrips > 0 ? ` (+${drawerStats.totalFreeStrips}F)` : ''}</strong>
                </div>
                <div className="inv-summary-box">
                  <div style={{ fontSize: 10, color: '#64748B' }}>Opening Balance</div>
                  <strong>{fmtINR(drawerParty.openingBalance)}</strong>
                </div>
              </div>

              {drawerTab === 'medicines' && (() => {
                const meds = buildMedicineBreakdown(drawerParty, drawerStats);
                return (
                  <table className="inv-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>Medicine</th>
                          <th>Batches</th>
                          <th className="num">Quantity</th>
                          <th className="num">Total Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {meds.length === 0 ? (
                          <tr><td colSpan={5} style={{ textAlign: 'center' }}>No medicine records.</td></tr>
                        ) : (
                          meds.map((m, idx) => (
                            <tr key={idx}>
                              <td>{idx + 1}</td>
                              <td style={{ fontWeight: 600 }}>{m.name}</td>
                              <td className="mono">{[...m.batches].join(', ')}</td>
                              <td className="num mono">
                                {drawerStats.isCust
                                  ? `${toStrips(m.baseQty, m.med)} Str (${m.med ? formatStripQty(m.baseQty, m.med) : `${m.strips} Str`})`
                                  : `${m.strips} Paid${m.freeStrips > 0 ? ` + ${m.freeStrips} Free` : ''} Str`}
                              </td>
                              <td className="num" style={{ fontWeight: 700 }}>{fmtINR(m.totalAmount)}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                  </table>
                );
              })()}

              {drawerTab === 'bills' && (
                <table className="inv-table">
                  <thead>
                    <tr>
                      <th>Doc #</th>
                      <th>Date</th>
                      <th>Medicines &amp; Batches</th>
                      <th className="num">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {drawerStats.docs.length === 0 ? (
                      <tr><td colSpan={4} style={{ textAlign: 'center' }}>No bills found.</td></tr>
                    ) : (
                      drawerStats.docs.map(doc => (
                        <tr key={doc.id}>
                          <td className="mono" style={{ fontWeight: 600 }}>{doc.id}</td>
                          <td className="date-nowrap">{fmtDate(doc.date)}</td>
                          <td>
                            {doc.items.map((it, i) => (
                              <div key={i}>
                                {it.medicine_name}{' '}
                                <span className="mono">
                                  ({drawerStats.isCust
                                    ? `${it.cartons}C·${it.strips}S · ${it.batch_no}`
                                    : `${it.received_strips}+${it.free_strips || 0}F Str · ${it.batch_no}`})
                                </span>
                              </div>
                            ))}
                          </td>
                          <td className="num" style={{ fontWeight: 700 }}>{fmtINR(doc.total)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              )}

              {drawerTab === 'payments' && (() => {
                const pays = drawerStats.ledgerEntries.filter(
                  l => l.mode || l.ref_doc.startsWith('PAY-') || l.ref_doc.includes('/RCPT') || l.ref_doc.includes('/PAY')
                );
                return (
                  <table className="inv-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Ref</th>
                        <th>Particulars</th>
                        <th>Note</th>
                        <th className="num">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pays.length === 0 ? (
                        <tr><td colSpan={5} style={{ textAlign: 'center' }}>No payments recorded.</td></tr>
                      ) : (
                        pays.map(p => (
                          <tr key={p.id}>
                            <td className="date-nowrap">{fmtDate(p.date)}</td>
                            <td className="mono">{p.ref_doc}</td>
                            <td>{p.type}</td>
                            <td>{p.note || '—'}</td>
                            <td className="num" style={{ fontWeight: 700 }}>{fmtINR(drawerStats.isCust ? p.credit : p.debit)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                );
              })()}

              {drawerTab === 'khata' && (() => {
                let run = Number(drawerParty.openingBalance || 0);
                return (
                  <table className="inv-table">
                    <thead>
                      <tr>
                        <th>Date</th>
                        <th>Ref</th>
                        <th>Particulars</th>
                        <th className="num">Debit</th>
                        <th className="num">Credit</th>
                        <th className="num">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>—</td>
                        <td className="mono">OPENING</td>
                        <td>Opening Balance</td>
                        <td className="num">—</td>
                        <td className="num">—</td>
                        <td className="num" style={{ fontWeight: 700 }}>{fmtINR(drawerParty.openingBalance)}</td>
                      </tr>
                      {drawerStats.ledgerEntries.map(entry => {
                        run = drawerParty.type === 'Customer'
                          ? round2(run + entry.debit - entry.credit)
                          : round2(run + entry.credit - entry.debit);
                        return (
                          <tr key={entry.id}>
                            <td className="date-nowrap">{fmtDate(entry.date)}</td>
                            <td className="mono">{entry.ref_doc}</td>
                            <td>{entry.type}{entry.note ? ` — ${entry.note}` : ''}</td>
                            <td className="num">{entry.debit ? fmtINR(entry.debit) : '—'}</td>
                            <td className="num">{entry.credit ? fmtINR(entry.credit) : '—'}</td>
                            <td className="num" style={{ fontWeight: 700 }}>{fmtINR(run)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                );
              })()}

              <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 18, fontSize: 11, color: '#475569' }}>
                <div>Printed from Golden Pharma Management System</div>
                <div style={{ fontWeight: 600, color: '#0F172A' }}>For Golden Pharma — Authorized Signatory</div>
              </div>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
