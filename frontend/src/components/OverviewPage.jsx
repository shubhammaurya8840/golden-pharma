import React, { useState } from 'react';
import { getTodayStr, daysUntil, fmtDate, fmtINR, getBatchTotalBase, getExpiryStatus, isDLExpired, round2, toStrips } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';
import { apiRequest } from '../utils/api';
import CardDetailModal from './CardDetailModal';

export default function OverviewPage({
  db,
  activeShop,
  user,
  isDayEndLocked,
  pendingLockReason,
  onNavigate,
  onOpenDoc,
  onOpenPayment,
  onMarkNotifRead
}) {
  const isSuper = user.role === 'SUPERADMIN';
  const isAdmin = isSuper || hasPerm(user, 'view_purchase_cost');
  const canApprove = !isSuper && hasPerm(user, 'approve_requests');
  const canSendReminder = !isSuper && (hasPerm(user, 'create_sales') || hasPerm(user, 'manage_parties'));
  const today = getTodayStr();
  const [histMode, setHistMode] = useState('sales'); // 'sales' | 'purchases'
  const [cardModal, setCardModal] = useState(null); // { key, title, subtitle, loading, data }
  const ov = db.overview;
  const shopBatches = db.batches.filter(b => b.shop_id === activeShop.shop_id);
  const shopInvoices = db.sales_invoices.filter(i => i.shop_id === activeShop.shop_id && i.status !== 'REVERSED');
  const shopPurchases = db.purchases.filter(p => p.shop_id === activeShop.shop_id);

  let totalMedicines = ov ? ov.totalMedicines : db.medicines.length;
  let totalSaleableStrips = ov ? ov.totalSaleableStrips : 0;
  let totalCostValue = ov ? (ov.totalCostValue ?? 0) : 0;
  let expiryAlerts = [];
  let lowStockCount = ov ? ov.lowStockCount : 0;
  let lowStockMeds = [];

  if (ov) {
    expiryAlerts = (ov.expiryWatch || []).map(b => {
      const medObj = {
        id: b.medicine_id,
        name: b.medicine_name,
        rack_id: b.rack_id,
        tabs_per_strip: b.tabs_per_strip,
        strips_per_box: b.strips_per_box
      };
      return {
        batch: b,
        med: medObj,
        strips: toStrips(getBatchTotalBase(b, medObj), medObj),
        st: getExpiryStatus(b.expiry_date)
      };
    });
  } else {
    shopBatches.forEach(b => {
      const med = db.medicines.find(m => m.id === b.medicine_id);
      if (!med) return;
      const base = getBatchTotalBase(b, med);
      const st = getExpiryStatus(b.expiry_date);

      if (base > 0 && (st.code === 'EXPIRED' || st.code === 'NEAR')) {
        expiryAlerts.push({ batch: b, med, strips: toStrips(base, med), st });
      }
      if (st.code !== 'EXPIRED' && base > 0) {
        totalSaleableStrips = round2(totalSaleableStrips + toStrips(base, med));
        totalCostValue = round2(totalCostValue + base * (b.cost_per_base || 0));
      }
    });

    lowStockMeds = db.medicines.filter(med => {
      const validBase = shopBatches
        .filter(b => b.medicine_id === med.id && getExpiryStatus(b.expiry_date).code !== 'EXPIRED')
        .reduce((s, b) => s + getBatchTotalBase(b, med), 0);
      return validBase < med.min_base_qty;
    });
    lowStockCount = lowStockMeds.length;
  }

  const todaySales = shopInvoices.filter(i => i.date === today);
  const todaySalesCount = ov ? ov.todaySalesCount : todaySales.length;
  const todaySalesVal = ov ? ov.todaySalesVal : todaySales.reduce((s, i) => s + i.total, 0);

  const totalReceivable = ov
    ? ov.totalReceivable
    : db.parties.filter(p => p.type === 'Customer' && p.currentBalance > 0).reduce((s, p) => s + p.currentBalance, 0);
  const totalPayable = ov
    ? ov.totalPayable
    : db.parties.filter(p => p.type === 'Supplier' && p.currentBalance > 0).reduce((s, p) => s + p.currentBalance, 0);
  const expiredDlCount = ov
    ? ov.expiredDlCount
    : db.parties.filter(p => p.type === 'Customer' && isDLExpired(p.dlExpiry)).length;

  // Only un-reminded overdue invoices need action; disappears immediately once reminded!
  const overdueInvoicesCount = ov
    ? ov.overdueInvoicesCount
    : shopInvoices.filter(inv => (inv.total - (inv.paid || 0)) > 0 && daysUntil(inv.due_date) < 0 && !inv.reminder_sent_at).length;

  const pendingQuarantineCount = ov
    ? ov.pendingQuarantineCount
    : db.quarantine_items.filter(q => q.shop_id === activeShop.shop_id && q.status === 'QUARANTINE').length;
  const pendingCancelsCount = ov
    ? ov.pendingCancelsCount
    : db.cancel_requests.filter(c => c.shop_id === activeShop.shop_id && c.status === 'PENDING').length;
  const mismatchClosingsCount = ov
    ? ov.mismatchClosingsCount
    : db.day_closings.filter(c => c.shop_id === activeShop.shop_id && c.status === 'MISMATCHED').length;
  const pendingEodsCount = ov
    ? ov.pendingEodsCount
    : db.day_closings.filter(c => c.shop_id === activeShop.shop_id && c.status === 'PENDING').length;
  const unreadReminderNotifs = (db.notifications || []).filter(
    n => n.type === 'REMINDER' && (!Array.isArray(n.read_by) || !n.read_by.includes(user.id))
  );

  const redFlags = [];
  if (isDayEndLocked && !isSuper) {
    redFlags.push({ label: 'Day-End Lock Active', detail: pendingLockReason, action: () => onNavigate('closings', { subTab: 'closing' }), btn: 'Resolve Closing' });
  }
  if (mismatchClosingsCount > 0 && canApprove) {
    redFlags.push({ label: 'Cash / UPI Mismatch', detail: `${mismatchClosingsCount} day closing requires Admin review.`, action: () => onNavigate('closings', { subTab: 'approvals' }), btn: 'Review' });
  }
  if (pendingEodsCount > 0 && canApprove) {
    redFlags.push({ label: 'Day-End Approval Pending', detail: `${pendingEodsCount} day closing tally awaiting your approval.`, action: () => onNavigate('closings', { subTab: 'approvals' }), btn: 'Review EOD' });
  }
  if (pendingCancelsCount > 0 && canApprove) {
    redFlags.push({ label: 'Cancel / Reversal Queue', detail: `${pendingCancelsCount} pending request(s) awaiting Admin approval.`, action: () => onNavigate('closings', { subTab: 'approvals' }), btn: 'Approval Queue' });
  }
  if (pendingQuarantineCount > 0 && canApprove) {
    redFlags.push({ label: 'Quarantine Stock', detail: `${pendingQuarantineCount} returned batch item(s) awaiting inspection.`, action: () => onNavigate('inventory', { subTab: 'quarantine' }), btn: 'Inspect' });
  }
  if (overdueInvoicesCount > 0 && canSendReminder) {
    redFlags.push({ label: '15-Day Payment Overdue', detail: `${overdueInvoicesCount} customer invoice(s) past credit term.`, action: () => onNavigate('parties', { filter: 'overdue' }), btn: 'Send Reminder' });
  }
  unreadReminderNotifs.forEach(n => {
    redFlags.push({
      label: n.title || 'Payment Reminder',
      detail: n.message,
      action: () => onMarkNotifRead && onMarkNotifRead(n.id),
      btn: 'Acknowledge'
    });
  });

  async function openOverviewCard(key, title, subtitle) {
    setCardModal({ key, title, subtitle, loading: true, data: null });
    try {
      const data = await apiRequest(`/overview/card/${key}`);
      setCardModal(prev => (prev && prev.key === key ? { ...prev, loading: false, data } : prev));
    } catch (_) {
      // Smooth local fallback when offline / mock state
      let fallback = {};
      if (key === 'stock') {
        fallback = {
          items: db.medicines.map(m => {
            const mBatches = shopBatches.filter(b => b.medicine_id === m.id && getExpiryStatus(b.expiry_date).code !== 'EXPIRED');
            const base = mBatches.reduce((s, b) => s + getBatchTotalBase(b, m), 0);
            return { id: m.id, name: m.name, brand: m.brand, rack_id: m.rack_id, batch_count: mBatches.length, valid_strips: toStrips(base, m), ptr_per_strip: m.ptr_per_strip, cost_value: null };
          })
        };
      } else if (key === 'today_sales') {
        fallback = { items: todaySales };
      } else if (key === 'parties_due') {
        fallback = {
          customers: db.parties.filter(p => p.type === 'Customer' && p.currentBalance !== 0).map(p => ({ ...p, current_balance: p.currentBalance })),
          suppliers: isAdmin ? db.parties.filter(p => p.type === 'Supplier' && p.currentBalance !== 0).map(p => ({ ...p, current_balance: p.currentBalance })) : []
        };
      } else if (key === 'alerts') {
        fallback = {
          expiryBatches: expiryAlerts.map(a => ({ ...a.batch, medicine_name: a.med.name, rack_id: a.med.rack_id, tabs_per_strip: a.med.tabs_per_strip, strips_per_box: a.med.strips_per_box })),
          lowStockMeds: lowStockMeds.map(m => ({ ...m, valid_strips: 0, min_strips: toStrips(m.min_base_qty, m) })),
          expiredDls: db.parties.filter(p => p.type === 'Customer' && isDLExpired(p.dlExpiry)).map(p => ({ id: p.id, name: p.name, mobile: p.mobile, dl_no: p.dlNo, dl_expiry: p.dlExpiry }))
        };
      }
      setCardModal(prev => (prev && prev.key === key ? { ...prev, loading: false, data: fallback } : prev));
    }
  }

  function cardKeyProps(key, title, subtitle) {
    return {
      role: 'button',
      tabIndex: 0,
      className: 'kpi-card kpi-card--clickable',
      onClick: () => openOverviewCard(key, title, subtitle),
      onKeyDown: e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openOverviewCard(key, title, subtitle);
        }
      }
    };
  }

  return (
    <div className="container stack-lg">
      {/* KPI Cards (All Clickable -> Detail Popup) */}
      <div className="kpi-grid">
        <div {...cardKeyProps('stock', 'Stock Available — Medicine Breakdown', `${totalMedicines} Active Medicines in Central Inventory`)}>
          <div className="kpi-label">Stock Available</div>
          <div className="kpi-val">{totalMedicines} <span style={{ fontSize: 12, fontWeight: 500 }} className="muted">Medicines</span></div>
          <div className="kpi-sub">
            {isAdmin
              ? `Total Cost: ${fmtINR(totalCostValue)}`
              : `${totalSaleableStrips.toLocaleString('en-IN')} Strips in stock`}
          </div>
        </div>

        <div {...cardKeyProps('today_sales', `Today's Sales Bills (${fmtDate(today)})`, `${todaySalesCount} Posted Bill(s) · Total ${fmtINR(todaySalesVal)}`)}>
          <div className="kpi-label">Today's Sales</div>
          <div className="kpi-val text-accent">{fmtINR(todaySalesVal)}</div>
          <div className="kpi-sub date-nowrap">{todaySalesCount} bill{todaySalesCount === 1 ? '' : 's'} today ({fmtDate(today)})</div>
        </div>

        <div {...cardKeyProps('parties_due', 'Customer Receivables & Supplier Payables', `Customer Receivable ${fmtINR(totalReceivable)} · Supplier Payable ${fmtINR(totalPayable)}`)}>
          <div className="kpi-label">Customer Receivable</div>
          <div className="kpi-val">{fmtINR(totalReceivable)}</div>
          <div className="kpi-sub">Supplier Payable: {fmtINR(totalPayable)}</div>
        </div>

        <div {...cardKeyProps('alerts', 'Stock, Expiry & Drug Licence Alerts', `${expiryAlerts.length} Expiring/Expired · ${lowStockCount} Low Stock · ${expiredDlCount} Expired DL`)}>
          <div className="kpi-label">Stock &amp; Expiry Alerts</div>
          <div className="kpi-val text-danger">{expiryAlerts.length} <span style={{ fontSize: 12, fontWeight: 500 }} className="muted">Batches</span></div>
          <div className="kpi-sub">
            {lowStockCount} Low Stock · {expiredDlCount} Expired DL
          </div>
        </div>
      </div>

      {/* Alerts */}
      {redFlags.length > 0 && (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Alerts &amp; Pending Actions</h2>
            <span className="badge badge--danger">{redFlags.length} Active</span>
          </div>
          <div className="panel-pad stack-sm">
            {redFlags.map((flag, i) => (
              <div key={i} className="notice notice--warn">
                <div>
                  <strong>{flag.label}:</strong> {flag.detail}
                </div>
                <button type="button" className="btn btn-glass btn--xs" onClick={flag.action}>
                  {flag.btn}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Two Tables */}
      <div className="grid-2">
        <div className="glass-panel">
          <div className="panel-head" style={{ flexWrap: 'wrap' }}>
            <div className="seg-group">
              <button type="button" className={`seg-btn ${histMode === 'sales' ? 'active' : ''}`} onClick={() => setHistMode('sales')}>
                Sales History ({shopInvoices.length})
              </button>
              {isAdmin && (
                <button type="button" className={`seg-btn ${histMode === 'purchases' ? 'active' : ''}`} onClick={() => setHistMode('purchases')}>
                  Purchase History ({shopPurchases.length})
                </button>
              )}
            </div>
            {(histMode === 'sales' || (!isSuper && hasPerm(user, 'create_purchase'))) && (
              <button type="button" className="btn-link" onClick={() => onNavigate(histMode === 'sales' ? 'sales' : 'purchase')}>
                {histMode === 'sales' ? 'All Sales →' : 'All Purchases →'}
              </button>
            )}
          </div>
          <div className="table-wrap">
            {histMode === 'sales' ? (
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Bill #</th>
                    <th>Customer &amp; Medicines Sold</th>
                    <th>Status</th>
                    <th className="num">Amount</th>
                    <th className="num">Invoice</th>
                  </tr>
                </thead>
                <tbody>
                  {shopInvoices.length === 0 ? (
                    <tr><td colSpan={5} className="empty-cell">No sales bills recorded yet.</td></tr>
                  ) : (
                    shopInvoices.slice(0, 6).map(inv => {
                      const overdue = inv.total - (inv.paid || 0) > 0 && daysUntil(inv.due_date) < 0;
                      const summary = inv.items.length === 1
                        ? inv.items[0].medicine_name
                        : `${inv.items[0]?.medicine_name || 'Item'} +${inv.items.length - 1} more`;
                      return (
                        <tr key={inv.id} style={{ cursor: 'pointer' }} onClick={() => onOpenDoc({ ...inv, docType: 'SALE' })}>
                          <td data-label="Bill #">
                            <div className="mono cell-title">{inv.id}</div>
                            <div className="cell-sub date-nowrap">{fmtDate(inv.date)}</div>
                          </td>
                          <td data-label="Customer">
                            <div className="cell-title">{inv.party_name}</div>
                            <div className="cell-sub">{summary}</div>
                          </td>
                          <td data-label="Status">
                            {overdue
                              ? <span className="badge badge--danger">Overdue</span>
                              : <span className="badge badge--ok">{inv.paid >= inv.total ? 'Paid' : 'Credit'}</span>}
                          </td>
                          <td data-label="Amount" className="num cell-title">{fmtINR(inv.total)}</td>
                          <td data-label="Invoice" className="num" onClick={e => e.stopPropagation()}>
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
            ) : (
              <table className="tbl">
                <thead>
                  <tr>
                    <th>Pur # / Sup Inv</th>
                    <th>Supplier &amp; Medicines Bought</th>
                    <th className="num">Total</th>
                    <th className="num">Voucher</th>
                  </tr>
                </thead>
                <tbody>
                  {shopPurchases.length === 0 ? (
                    <tr><td colSpan={4} className="empty-cell">No supplier purchases yet.</td></tr>
                  ) : (
                    shopPurchases.slice(0, 6).map(p => {
                      const summary = p.items.length === 1
                        ? p.items[0].medicine_name
                        : `${p.items[0]?.medicine_name || 'Item'} +${p.items.length - 1} more`;
                      return (
                        <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => onOpenDoc({ ...p, docType: 'PURCHASE' })}>
                          <td data-label="Pur #">
                            <div className="mono cell-title">{p.id}</div>
                            <div className="cell-sub mono date-nowrap">{fmtDate(p.date)}</div>
                          </td>
                          <td data-label="Supplier">
                            <div className="cell-title">{p.supplier_name}</div>
                            <div className="cell-sub">{summary}</div>
                          </td>
                          <td data-label="Total" className="num cell-title">{fmtINR(p.total)}</td>
                          <td data-label="Voucher" className="num" onClick={e => e.stopPropagation()}>
                            <button type="button" className="btn btn-tint btn--xs" onClick={() => onOpenDoc({ ...p, docType: 'PURCHASE' })}>
                              View
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>

        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Expiry &amp; Low Stock Watch</h2>
            <button type="button" className="btn-link" onClick={() => onNavigate('inventory')}>Open Inventory</button>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Medicine / Rack</th>
                  <th>Batch</th>
                  <th>Stock</th>
                  <th className="num">Status</th>
                </tr>
              </thead>
              <tbody>
                {expiryAlerts.length === 0 && lowStockMeds.length === 0 ? (
                  <tr><td colSpan={4} className="empty-cell">All batches and stock levels are healthy.</td></tr>
                ) : (
                  <>
                    {expiryAlerts.map(({ batch, med, strips, st }) => (
                      <tr key={batch.id} style={{ cursor: 'pointer' }} onClick={() => openOverviewCard('alerts', 'Stock, Expiry & Drug Licence Alerts', `${expiryAlerts.length} Expiring/Expired · ${lowStockCount} Low Stock · ${expiredDlCount} Expired DL`)}>
                        <td data-label="Medicine">
                          <div className="cell-title">{med.name}</div>
                          <div className="cell-sub mono date-nowrap">{med.rack_id} · Exp {fmtDate(batch.expiry_date)}</div>
                        </td>
                        <td data-label="Batch" className="mono">{batch.batch_no}</td>
                        <td data-label="Stock" className="num">{strips} Str</td>
                        <td data-label="Status" className="num"><span className={`badge ${st.badge}`}>{st.label}</span></td>
                      </tr>
                    ))}
                    {lowStockMeds.map(med => (
                      <tr key={med.id} style={{ cursor: 'pointer' }} onClick={() => openOverviewCard('alerts', 'Stock, Expiry & Drug Licence Alerts', `${expiryAlerts.length} Expiring/Expired · ${lowStockCount} Low Stock · ${expiredDlCount} Expired DL`)}>
                        <td data-label="Medicine">
                          <div className="cell-title">{med.name}</div>
                          <div className="cell-sub mono">{med.rack_id} · Min {toStrips(med.min_base_qty, med)} Str</div>
                        </td>
                        <td data-label="Batch" className="muted">All Batches</td>
                        <td data-label="Stock" className="num text-warn">Low</td>
                        <td data-label="Status" className="num"><span className="badge badge--warn">Low Stock</span></td>
                      </tr>
                    ))}
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Overview KPI Card Detail Popup */}
      <CardDetailModal
        open={Boolean(cardModal)}
        title={cardModal?.title || ''}
        subtitle={cardModal?.subtitle || ''}
        loading={Boolean(cardModal?.loading)}
        onClose={() => setCardModal(null)}
        footerAction={
          cardModal?.key === 'stock' || cardModal?.key === 'alerts'
            ? { label: 'Open Inventory →', onClick: () => { setCardModal(null); onNavigate('inventory'); } }
            : cardModal?.key === 'today_sales'
              ? { label: 'Open Sales Bill →', onClick: () => { setCardModal(null); onNavigate('sales'); } }
              : cardModal?.key === 'parties_due'
                ? { label: 'Open Parties & Khata →', onClick: () => { setCardModal(null); onNavigate('parties'); } }
                : null
        }
      >
        {cardModal?.key === 'stock' && (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Medicine &amp; Brand</th>
                  <th>Rack</th>
                  <th className="num">Batches</th>
                  <th className="num">Saleable Stock</th>
                  <th className="num">PTR / Str</th>
                  {isAdmin && <th className="num">Cost Value</th>}
                </tr>
              </thead>
              <tbody>
                {!(cardModal.data?.items?.length) ? (
                  <tr><td colSpan={isAdmin ? 6 : 5} className="empty-cell">No active stock found.</td></tr>
                ) : (
                  cardModal.data.items.map(m => (
                    <tr key={m.id}>
                      <td data-label="Medicine"><div className="cell-title">{m.name}</div><div className="cell-sub">{m.brand}</div></td>
                      <td data-label="Rack" className="mono">{m.rack_id}</td>
                      <td data-label="Batches" className="num">{m.batch_count}</td>
                      <td data-label="Stock" className="num cell-title">{m.valid_strips} Str</td>
                      <td data-label="PTR" className="num">{fmtINR(m.ptr_per_strip)}</td>
                      {isAdmin && <td data-label="Cost" className="num">{m.cost_value === null ? '—' : fmtINR(m.cost_value)}</td>}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {cardModal?.key === 'today_sales' && (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Customer</th>
                  <th>Status</th>
                  <th className="num">Paid</th>
                  <th className="num">Total</th>
                  <th className="num">Bill</th>
                </tr>
              </thead>
              <tbody>
                {!(cardModal.data?.items?.length) ? (
                  <tr><td colSpan={6} className="empty-cell">No posted sales bills for today yet.</td></tr>
                ) : (
                  cardModal.data.items.map(inv => (
                    <tr key={inv.id}>
                      <td data-label="Invoice #" className="mono cell-title">{inv.id}<div className="cell-sub date-nowrap">{fmtDate(inv.date)}</div></td>
                      <td data-label="Customer" className="cell-title">{inv.party_name}</td>
                      <td data-label="Status">
                        <span className={`badge ${inv.paid >= inv.total ? 'badge--ok' : 'badge--warn'}`}>
                          {inv.paid >= inv.total ? 'Paid' : 'Credit'}
                        </span>
                      </td>
                      <td data-label="Paid" className="num">{fmtINR(inv.paid)}</td>
                      <td data-label="Total" className="num cell-title">{fmtINR(inv.total)}</td>
                      <td data-label="Bill" className="num">
                        <button type="button" className="btn btn-tint btn--xs" onClick={() => { setCardModal(null); onOpenDoc({ ...inv, docType: 'SALE' }); }}>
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

        {cardModal?.key === 'parties_due' && (
          <div className="stack-md">
            <div>
              <h4 className="panel-title" style={{ marginBottom: 8 }}>Customer Receivables ({cardModal.data?.customers?.length || 0})</h4>
              <div className="table-wrap">
                <table className="tbl">
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Mobile &amp; State</th>
                      <th className="num">Receivable Balance</th>
                      <th className="num">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!(cardModal.data?.customers?.length) ? (
                      <tr><td colSpan={4} className="empty-cell">No outstanding customer receivables.</td></tr>
                    ) : (
                      cardModal.data.customers.map(c => (
                        <tr key={c.id}>
                          <td data-label="Customer" className="cell-title">{c.name}</td>
                          <td data-label="Contact" className="cell-sub">{c.mobile} · {c.state}</td>
                          <td data-label="Receivable" className="num text-ok cell-title">{fmtINR(c.current_balance)}</td>
                          <td data-label="Action" className="num">
                            {!isSuper && (
                              <button type="button" className="btn btn-tint btn--xs" onClick={() => { setCardModal(null); onOpenPayment && onOpenPayment(c.id); }}>
                                + Collect
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {isAdmin && (
              <div>
                <h4 className="panel-title" style={{ marginBottom: 8 }}>Supplier Payables ({cardModal.data?.suppliers?.length || 0})</h4>
                <div className="table-wrap">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th>Supplier</th>
                        <th>Mobile &amp; State</th>
                        <th className="num">Payable Balance</th>
                        <th className="num">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {!(cardModal.data?.suppliers?.length) ? (
                        <tr><td colSpan={4} className="empty-cell">No outstanding supplier payables.</td></tr>
                      ) : (
                        cardModal.data.suppliers.map(s => (
                          <tr key={s.id}>
                            <td data-label="Supplier" className="cell-title">{s.name}</td>
                            <td data-label="Contact" className="cell-sub">{s.mobile} · {s.state}</td>
                            <td data-label="Payable" className="num text-warn cell-title">{fmtINR(s.current_balance)}</td>
                            <td data-label="Action" className="num">
                              {!isSuper && (
                                <button type="button" className="btn btn-glass btn--xs" onClick={() => { setCardModal(null); onOpenPayment && onOpenPayment(s.id); }}>
                                  + Pay
                                </button>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {cardModal?.key === 'alerts' && (
          <div className="stack-md">
            <div>
              <h4 className="panel-title" style={{ marginBottom: 6 }}>Expiring / Expired Batches ({cardModal.data?.expiryBatches?.length || 0})</h4>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>Medicine &amp; Rack</th><th>Batch</th><th>Expiry</th><th className="num">Stock</th></tr></thead>
                  <tbody>
                    {!(cardModal.data?.expiryBatches?.length) ? (
                      <tr><td colSpan={4} className="empty-cell">No expired or near-expiry batches.</td></tr>
                    ) : (
                      cardModal.data.expiryBatches.map(b => {
                        const st = getExpiryStatus(b.expiry_date);
                        return (
                          <tr key={b.id}>
                            <td data-label="Medicine"><div className="cell-title">{b.medicine_name}</div><div className="cell-sub mono">{b.rack_id}</div></td>
                            <td data-label="Batch" className="mono">{b.batch_no}</td>
                            <td data-label="Expiry" className="date-nowrap"><span className={`badge ${st.badge}`}>{fmtDate(b.expiry_date)} · {st.label}</span></td>
                            <td data-label="Stock" className="num">{toStrips(getBatchTotalBase(b, b), b)} Str</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h4 className="panel-title" style={{ marginBottom: 6 }}>Low Stock Medicines ({cardModal.data?.lowStockMeds?.length || 0})</h4>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>Medicine</th><th>Rack</th><th className="num">Available</th><th className="num">Min Alert</th></tr></thead>
                  <tbody>
                    {!(cardModal.data?.lowStockMeds?.length) ? (
                      <tr><td colSpan={4} className="empty-cell">No low-stock medicines.</td></tr>
                    ) : (
                      cardModal.data.lowStockMeds.map(m => (
                        <tr key={m.id}>
                          <td data-label="Medicine" className="cell-title">{m.name}</td>
                          <td data-label="Rack" className="mono">{m.rack_id}</td>
                          <td data-label="Available" className="num text-danger cell-title">{m.valid_strips} Str</td>
                          <td data-label="Min" className="num">{m.min_strips} Str</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h4 className="panel-title" style={{ marginBottom: 6 }}>Expired Drug Licences ({cardModal.data?.expiredDls?.length || 0})</h4>
              <div className="table-wrap">
                <table className="tbl">
                  <thead><tr><th>Customer</th><th>DL No.</th><th>Expired On</th></tr></thead>
                  <tbody>
                    {!(cardModal.data?.expiredDls?.length) ? (
                      <tr><td colSpan={3} className="empty-cell">All customer Drug Licences are valid.</td></tr>
                    ) : (
                      cardModal.data.expiredDls.map(d => (
                        <tr key={d.id}>
                          <td data-label="Customer" className="cell-title">{d.name}<div className="cell-sub">{d.mobile}</div></td>
                          <td data-label="DL No." className="mono">{d.dl_no}</td>
                          <td data-label="Expired" className="date-nowrap"><span className="badge badge--danger">{fmtDate(d.dl_expiry)}</span></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </CardDetailModal>
    </div>
  );
}
