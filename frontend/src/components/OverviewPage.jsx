import React, { useState } from 'react';
import { getTodayStr, daysUntil, fmtDate, fmtINR, getBatchTotalBase, getExpiryStatus, isDLExpired, round2, toStrips } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';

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

  return (
    <div className="container stack-lg">
      {/* KPI Cards */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Stock Available</div>
          <div className="kpi-val">{totalMedicines} <span style={{ fontSize: 12, fontWeight: 500 }} className="muted">Medicines</span></div>
          <div className="kpi-sub">
            {isAdmin
              ? `Total Cost: ${fmtINR(totalCostValue)}`
              : `${totalSaleableStrips.toLocaleString('en-IN')} Strips in stock`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Today's Sales</div>
          <div className="kpi-val text-accent">{fmtINR(todaySalesVal)}</div>
          <div className="kpi-sub date-nowrap">{todaySalesCount} bill{todaySalesCount === 1 ? '' : 's'} today ({fmtDate(today)})</div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Receivable / Payable</div>
          <div className="kpi-val">{fmtINR(totalReceivable)}</div>
          <div className="kpi-sub">Supplier Payable: {fmtINR(totalPayable)}</div>
        </div>

        <div className="kpi-card">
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
                        <tr key={inv.id}>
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
                        <tr key={p.id}>
                          <td data-label="Pur #">
                            <div className="mono cell-title">{p.id}</div>
                            <div className="cell-sub mono date-nowrap">{fmtDate(p.date)}</div>
                          </td>
                          <td data-label="Supplier">
                            <div className="cell-title">{p.supplier_name}</div>
                            <div className="cell-sub">{summary}</div>
                          </td>
                          <td data-label="Total" className="num cell-title">{fmtINR(p.total)}</td>
                          <td data-label="Voucher" className="num">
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
                      <tr key={batch.id}>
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
                      <tr key={med.id}>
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
    </div>
  );
}
