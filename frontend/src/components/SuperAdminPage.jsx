import React, { useEffect, useState } from 'react';
import { apiRequest } from '../utils/api';
import { fmtDate, fmtINR, fmtStamp } from '../utils/pharmaMath';
import { PERMISSION_CATALOG } from '../utils/permissions';
import PaginationBar, { usePagination } from './PaginationBar';
import { RedCloseButton } from './ActionIcons';
import CardDetailModal from './CardDetailModal';

const ACTION_LABELS = {
  SALE_INVOICE_POSTED: 'Sales Bill Created',
  SALES_BILL_POSTED: 'Sales Bill Created',
  OVERDUE_REMINDER_SENT: '15-Day Payment Reminder Sent',
  PURCHASE_INWARD: 'Purchase Entry Saved',
  PENDING_PO_RECEIVED: 'Pending PO Received',
  PO_RECEIVED: 'Pending PO Received',
  SALES_RETURN_QUARANTINE: 'Sales Return Submitted',
  QUARANTINE_APPROVED: 'Quarantine Approved & Restocked',
  QUARANTINE_SCRAPPED: 'Quarantine Return Rejected',
  CANCEL_REQUEST_SUBMITTED: 'Invoice Cancel Request Submitted',
  REVERSAL_APPROVED: 'Invoice Cancellation Approved',
  REVERSAL_REJECTED: 'Invoice Cancellation Rejected',
  BLIND_AUDIT_TRIGGERED: 'Stock Check Started',
  AUDIT_VERIFIED: 'Stock Check Completed',
  AUDIT_SHORTAGE_ALERT: 'Stock Shortage Alert',
  DAY_END_SUBMITTED: 'Day-End Cash & UPI Submitted',
  DAY_END_MISMATCH_LOCK: 'Day-End Cash/UPI Mismatch',
  DAY_END_ADMIN_APPROVED: 'Day-End Closing Approved',
  DAY_END_ADMIN_UNLOCK: 'Day-End Closing Unlocked',
  DAY_END_RETURNED_FOR_REENTRY: 'Day-End Returned for Re-entry',
  PARTY_ADDED: 'Customer / Supplier Added',
  PARTY_UPDATED: 'Customer / Supplier Updated',
  PAYMENT_RECEIVED: 'Payment Received',
  PAYMENT_PAID: 'Supplier Payment Paid',
  CATEGORY_ADDED: 'Medicine Category Added',
  MEDICINE_ADDED: 'New Medicine Added',
  MEDICINE_UPDATED: 'Medicine Details Updated',
  MEDICINE_CSV_BATCH_ADDED: 'Medicines Imported (CSV)',
  BATCH_STOCK_ADDED: 'Stock Batch & Expiry Added',
  EXPIRED_STOCK_DISPOSED: 'Expired Stock Disposed',
  CENTRAL_INVENTORY_DEDUCT: 'Stock Deducted on Billing',
  USER_CREATED: 'Staff Account Created',
  USER_UPDATED: 'Staff Info / Permissions Updated'
};

const FIELD_LABELS = {
  name: 'Name',
  brand: 'Brand / Manufacturer',
  category: 'Category',
  rack_id: 'Rack Location',
  hsn: 'HSN Code',
  gst_rate: 'GST %',
  mrp_per_strip: 'MRP per Strip',
  ptr_per_strip: 'PTR Rate per Strip',
  min_base_qty: 'Low Stock Alert (Units)',
  tabs_per_strip: 'Tabs per Strip',
  strips_per_box: 'Strips per Carton',
  opening_base: 'Initial Stock Added',
  added_base: 'Quantity Added',
  added_strips: 'Strips Added',
  removed_base: 'Disposed Quantity',
  medicine: 'Medicine',
  batch_no: 'Batch No.',
  expiry_date: 'Expiry Date',
  business_date: 'Closing Date',
  status: 'Status',
  sysCash: 'Expected Cash',
  sysUpi: 'Expected UPI',
  actualCash: 'Counted Cash',
  actualUpi: 'Counted UPI',
  expected_cash: 'Expected Cash',
  expected_upi: 'Expected UPI',
  actual_cash: 'Counted Cash',
  actual_upi: 'Counted UPI',
  reviewed_by: 'Reviewed By',
  party: 'Party Name',
  party_name: 'Customer / Supplier',
  invoice_id: 'Invoice No.',
  doc_id: 'Document No.',
  cr_id: 'Request No.',
  po_id: 'PO No.',
  purchase_id: 'Purchase Voucher',
  retId: 'Return No.',
  qrnId: 'Quarantine No.',
  supplier: 'Supplier',
  received_strips: 'Received Strips',
  lines: 'Billed Items',
  paid: 'Amount Paid',
  pendingCount: 'Pending Items',
  ref: 'Reference No.',
  ref_doc: 'Reference Doc',
  direction: 'Payment Type',
  amount: 'Amount',
  total: 'Total Amount',
  due_amount: 'Overdue Amount',
  creditAmount: 'Credit Value',
  total_loss_value: 'Shortage Value',
  qtyBase: 'Quantity (Tabs)',
  qty_base: 'Quantity (Tabs)',
  mode: 'Payment Mode',
  reason: 'Reason',
  sent_date: 'Sent Date',
  dlNo: 'Drug Licence No.',
  dl_no: 'Drug Licence No.',
  dlExpiry: 'DL Expiry Date',
  dl_expiry: 'DL Expiry Date',
  openingBalance: 'Opening Balance',
  current_balance: 'Current Balance',
  opening_balance: 'Opening Balance',
  username: 'Username',
  title: 'Role Title',
  is_active: 'Account Status',
  permissions: 'Permissions'
};

const HIDDEN_KEYS = new Set([
  'id', 'shop_id', 'batch_id', 'medicine_id', 'party_id', 'created_at', 'updated_at',
  'password_hash', 'password_enc', 'panel_scope', 'state_code'
]);

const MONEY_KEYS = new Set([
  'mrp_per_strip', 'ptr_per_strip', 'sysCash', 'sysUpi', 'actualCash', 'actualUpi',
  'expected_cash', 'expected_upi', 'actual_cash', 'actual_upi', 'amount', 'total', 'paid',
  'due_amount', 'creditAmount', 'total_loss_value', 'current_balance', 'opening_balance', 'openingBalance'
]);

const STATUS_LABELS = {
  PENDING: 'Waiting for Admin Approval',
  MISMATCHED: 'Cash/UPI Mismatch',
  RECONCILED: 'Approved & Tallied',
  REJECTED: 'Returned for Re-entry',
  APPROVED: 'Approved',
  APPROVED_RESTOCK: 'Approved Back to Stock',
  REJECTED_SCRAP: 'Marked as Scrap',
  QUARANTINE: 'In Quarantine'
};

function formatActionTitle(actionType) {
  if (!actionType) return 'Activity';
  return ACTION_LABELS[actionType] || actionType.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function cleanLogText(text) {
  if (!text) return '';
  return String(text)
    .replace(/@([a-zA-Z0-9_]+)/g, '$1')
    .replace(/,\s*active=true/gi, ' · Active')
    .replace(/,\s*active=false/gi, ' · Disabled')
    .replace(/\(QUARANTINE\)/gi, 'in Quarantine');
}

function formatReadableValue(key, val, users = []) {
  if (val === null || val === undefined || val === '') return null;
  if (key === 'reviewed_by') {
    const found = users.find(u => u.id === val);
    return found ? `${found.name} (${found.title})` : String(val);
  }
  if (key === 'is_active') return val ? 'Active' : 'Disabled';
  if (key === 'direction') return val === 'pay' ? 'Paid to Supplier' : 'Received from Customer';
  if (key === 'status') return STATUS_LABELS[val] || String(val);
  if (key === 'gst_rate') return `${Number(val)}%`;
  if (key === 'date' || key === 'expiry_date' || key === 'business_date' || key === 'due_date') {
    return fmtDate(val);
  }
  if (key === 'permissions' && typeof val === 'object') {
    const enabled = PERMISSION_CATALOG.filter(p => val[p.key]).map(p => p.label);
    if (enabled.length === PERMISSION_CATALOG.length) return 'All Permissions Enabled';
    if (enabled.length === 0) return 'No Permissions Enabled';
    return `${enabled.length} Permissions Enabled (${enabled.join(', ')})`;
  }
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (MONEY_KEYS.has(key) && !Number.isNaN(Number(val))) return fmtINR(Number(val));
  if (Array.isArray(val)) return `${val.length} item(s)`;
  if (typeof val === 'object') {
    const parts = Object.entries(val)
      .filter(([k, v]) => !HIDDEN_KEYS.has(k) && v !== null && v !== undefined && v !== '')
      .map(([k, v]) => `${FIELD_LABELS[k] || k}: ${String(v)}`);
    return parts.join(', ') || null;
  }
  return String(val);
}

function buildHumanLogStories(beforeObj, afterObj, users = []) {
  const b = beforeObj && typeof beforeObj === 'object' && !Array.isArray(beforeObj) ? beforeObj : null;
  const a = afterObj && typeof afterObj === 'object' && !Array.isArray(afterObj) ? afterObj : null;
  if (!b && !a) return [];

  // Special clean comparison for permission edits so it reads like plain English
  const stories = [];
  if (b && a && b.permissions && a.permissions) {
    const enabledNow = PERMISSION_CATALOG.filter(p => !b.permissions[p.key] && a.permissions[p.key]).map(p => p.label);
    const removedNow = PERMISSION_CATALOG.filter(p => b.permissions[p.key] && !a.permissions[p.key]).map(p => p.label);
    if (enabledNow.length) {
      stories.push({ label: 'Access Granted', text: enabledNow.join(', '), highlight: true });
    }
    if (removedNow.length) {
      stories.push({ label: 'Access Removed', text: removedNow.join(', '), highlight: true });
    }
  }

  const keys = [...new Set([...(b ? Object.keys(b) : []), ...(a ? Object.keys(a) : [])])].filter(
    k => !HIDDEN_KEYS.has(k) && !(b && a && k === 'permissions')
  );

  for (const k of keys) {
    const label = FIELD_LABELS[k] || k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
    const bVal = b && k in b ? formatReadableValue(k, b[k], users) : null;
    const aVal = a && k in a ? formatReadableValue(k, a[k], users) : null;
    if (bVal === null && aVal === null) continue;

    if (b && a) {
      if (bVal !== aVal && bVal !== null && aVal !== null) {
        stories.push({
          label,
          text: `Changed from "${bVal}" to "${aVal}"`,
          highlight: true
        });
      } else if (bVal === null && aVal !== null) {
        stories.push({ label, text: aVal, highlight: true });
      }
    } else {
      const single = aVal ?? bVal;
      if (single !== null) stories.push({ label, text: single, highlight: false });
    }
  }

  if (b && a && stories.length === 0) {
    stories.push({ label: 'Update', text: 'Record reviewed with no field value changes.', highlight: false });
  }
  return stories;
}

export default function SuperAdminPage({ db, onToast }) {
  const [logs, setLogs] = useState(db.audit_logs || []);
  const [actorSummary, setActorSummary] = useState([]);
  const [filterSeverity, setFilterSeverity] = useState('all'); // 'all' | 'sensitive'
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [srvPg, setSrvPg] = useState(null);
  const [inspectLog, setInspectLog] = useState(null);
  const [cardModal, setCardModal] = useState(null); // { key, title, subtitle, actorId? }

  useEffect(() => {
    if (!inspectLog) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') setInspectLog(null);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectLog]);

  useEffect(() => {
    const timer = setTimeout(() => {
      const qs = new URLSearchParams({
        page: String(page),
        limit: '15',
        severity: filterSeverity === 'sensitive' ? 'SENSITIVE' : 'ALL'
      });
      if (search.trim()) qs.set('search', search.trim());
      apiRequest(`/superadmin/oversight?${qs.toString()}`)
        .then(data => {
          if (Array.isArray(data.logs)) setLogs(data.logs);
          if (Array.isArray(data.actorSummary)) setActorSummary(data.actorSummary);
          if (data.pagination) setSrvPg(data.pagination);
        })
        .catch(err => onToast(err.message, 'err'));
    }, search ? 200 : 0);
    return () => clearTimeout(timer);
  }, [page, filterSeverity, search]);

  const clientLogsPg = usePagination(logs, 15);
  const logsPg = srvPg
    ? { page: srvPg.page, totalPages: srvPg.totalPages, totalItems: srvPg.totalItems, pageSize: srvPg.limit, pageItems: logs, setPage }
    : clientLogsPg;
  const totalActionsSum = actorSummary.reduce((s, a) => s + Number(a.total_actions || 0), 0) || logsPg.totalItems;
  const sensitiveCount = actorSummary.reduce((s, a) => s + Number(a.sensitive_edits || 0), 0) || logs.filter(l => l.severity !== 'INFO').length;
  const usersList = db.users || [];

  return (
    <div className="container stack-md">
      <div className="kpi-grid">
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => setCardModal({ key: 'all', title: 'All Recorded Activities', subtitle: `${totalActionsSum} actions tracked across Golden Pharma` })}>
          <div className="kpi-label">Total Recorded Activities</div>
          <div className="kpi-val">{totalActionsSum}</div>
          <div className="kpi-sub">All business &amp; stock actions</div>
        </div>
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => setCardModal({ key: 'sensitive', title: 'Important Edits & Security Alerts', subtitle: `${sensitiveCount} price, DL, reversal, EOD & user edits` })}>
          <div className="kpi-label">Important Edits &amp; Alerts</div>
          <div className="kpi-val text-danger">{sensitiveCount}</div>
          <div className="kpi-sub">Price, DL, Reversal &amp; EOD updates</div>
        </div>
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => setCardModal({ key: 'staff', title: 'Staff Activity Summary', subtitle: `${actorSummary.length} staff member(s) tracked` })}>
          <div className="kpi-label">Active Staff Tracked</div>
          <div className="kpi-val text-accent">{actorSummary.length}</div>
          <div className="kpi-sub">Across Wholesale operations</div>
        </div>
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => setCardModal({ key: 'all', title: 'Current View Activity List', subtitle: `${logsPg.totalItems} matching entries` })}>
          <div className="kpi-label">Filter Scope</div>
          <div className="kpi-val">{logsPg.totalItems}</div>
          <div className="kpi-sub">{filterSeverity === 'sensitive' ? 'Sensitive Edits' : 'Matching Entries'}</div>
        </div>
      </div>

      {/* Staff Activity Summary */}
      {actorSummary.length > 0 && (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Staff Activity Summary</h2>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Staff Member</th>
                  <th>Role</th>
                  <th className="num">Total Activities</th>
                  <th className="num">Edits / Sensitive Changes</th>
                </tr>
              </thead>
              <tbody>
                {actorSummary.map(a => (
                  <tr
                    key={a.actor_id}
                    style={{ cursor: 'pointer' }}
                    onClick={() => setCardModal({ key: 'actor', actorId: a.actor_id, title: `${a.actor_name} — Activity History`, subtitle: `${a.actor_role} · ${a.total_actions} actions · ${a.sensitive_edits} edits` })}
                  >
                    <td data-label="Staff" className="cell-title">{a.actor_name}</td>
                    <td data-label="Role">
                      <span className={`badge ${a.actor_role === 'SUPERADMIN' ? 'badge--danger' : a.actor_role === 'ADMIN' ? 'badge--accent' : 'badge--neutral'}`}>
                        {a.actor_role}
                      </span>
                    </td>
                    <td data-label="Total Activities" className="num">{a.total_actions}</td>
                    <td data-label="Edits / Alerts" className={`num ${a.sensitive_edits > 0 ? 'text-danger' : ''}`} style={{ fontWeight: 700 }}>
                      {a.sensitive_edits}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Clean Activity Log Timeline */}
      <div className="glass-panel">
        <div className="panel-head">
          <div className="pill-group">
            <button type="button" className={`pill-btn ${filterSeverity === 'all' ? 'active' : ''}`} onClick={() => { setFilterSeverity('all'); setPage(1); }}>
              All Activity ({totalActionsSum})
            </button>
            <button type="button" className={`pill-btn ${filterSeverity === 'sensitive' ? 'active' : ''}`} onClick={() => { setFilterSeverity('sensitive'); setPage(1); }}>
              Edits &amp; Alerts ({sensitiveCount})
            </button>
          </div>
          <input
            type="text"
            className="input input--sm"
            style={{ maxWidth: 250 }}
            placeholder="Search by staff or activity..."
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Time</th>
                <th>Staff Member</th>
                <th>Activity</th>
                <th>What Changed</th>
                <th className="num">Details</th>
              </tr>
            </thead>
            <tbody>
              {logsPg.pageItems.length === 0 ? (
                <tr><td colSpan={5} className="empty-cell">No activity logs matching filter.</td></tr>
              ) : (
                logsPg.pageItems.map(log => {
                  const beforeStr = cleanLogText(log.before_state);
                  const afterStr = cleanLogText(log.after_state);
                  return (
                    <tr
                      key={log.id}
                      onClick={() => setInspectLog(log)}
                      style={{ cursor: 'pointer' }}
                    >
                      <td data-label="Time" className="mono secondary date-nowrap">{fmtStamp(log.timestamp)}</td>
                      <td data-label="Staff">
                        <div className="cell-title">{log.actor_name}</div>
                        <div className="cell-sub">{log.actor_role}</div>
                      </td>
                      <td data-label="Activity">
                        <span className={`badge ${log.severity === 'CRITICAL' ? 'badge--danger' : log.severity === 'WARN' ? 'badge--warn' : 'badge--neutral'}`}>
                          {formatActionTitle(log.action_type)}
                        </span>
                      </td>
                      <td data-label="What Changed">
                        {beforeStr && <div className="secondary" style={{ fontSize: 11.5 }}>{beforeStr}</div>}
                        <div className="cell-title" style={{ fontSize: 12.5 }}>{afterStr || 'Activity recorded'}</div>
                      </td>
                      <td data-label="Details" className="num">
                        <button
                          type="button"
                          className="btn btn-tint btn--xs"
                          onClick={e => { e.stopPropagation(); setInspectLog(log); }}
                        >
                          View Log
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
            page={logsPg.page}
            totalPages={logsPg.totalPages}
            totalItems={logsPg.totalItems}
            pageSize={logsPg.pageSize}
            onPageChange={logsPg.setPage}
          />
        </div>
      </div>

      {/* Plain-English Change Log Modal */}
      {inspectLog && (() => {
        const stories = buildHumanLogStories(inspectLog.before_json, inspectLog.after_json, usersList);
        const beforeStr = cleanLogText(inspectLog.before_state);
        const afterStr = cleanLogText(inspectLog.after_state);
        return (
          <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setInspectLog(null); }}>
            <div className="modal" style={{ maxWidth: 620 }}>
              <div className="modal-head">
                <div>
                  <h3 className="panel-title">{formatActionTitle(inspectLog.action_type)}</h3>
                  <div className="cell-sub">
                    Done by <strong>{inspectLog.actor_name}</strong> ({inspectLog.actor_role}) at <span className="date-nowrap">{fmtStamp(inspectLog.timestamp)}</span>
                  </div>
                </div>
                <RedCloseButton onClick={() => setInspectLog(null)} size="xs" />
              </div>
              <div className="modal-body stack-md">
                <div className="glass-well stack-xs" style={{ padding: '12px 14px' }}>
                  <div className="label" style={{ marginBottom: 0 }}>Activity Summary</div>
                  {beforeStr && <div className="secondary" style={{ fontSize: 12.5 }}>Previous: {beforeStr}</div>}
                  <div className="cell-title" style={{ fontSize: 13.5 }}>{afterStr || formatActionTitle(inspectLog.action_type)}</div>
                </div>

                {stories.length > 0 && (
                  <div className="stack-xs">
                    <div className="label">Exact Change Log</div>
                    {stories.map((st, idx) => (
                      <div
                        key={idx}
                        className="glass-well"
                        style={{
                          padding: '9px 12px',
                          borderLeft: st.highlight ? '3px solid var(--accent)' : '3px solid var(--line-subtle)'
                        }}
                      >
                        <div className="cell-sub" style={{ fontWeight: 700 }}>{st.label}</div>
                        <div style={{ fontSize: 13, marginTop: 2 }}>{st.text}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="modal-foot">
                <RedCloseButton onClick={() => setInspectLog(null)} size="sm" />
              </div>
            </div>
          </div>
        );
      })()}

      {/* SuperAdmin Card Drilldown Popup */}
      <CardDetailModal
        open={Boolean(cardModal)}
        title={cardModal?.title || ''}
        subtitle={cardModal?.subtitle || ''}
        onClose={() => setCardModal(null)}
      >
        {cardModal?.key === 'staff' ? (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Staff Member</th><th>Role</th><th className="num">Total</th><th className="num">Sensitive Edits</th></tr></thead>
              <tbody>
                {actorSummary.map(a => (
                  <tr key={a.actor_id} style={{ cursor: 'pointer' }} onClick={() => setCardModal({ key: 'actor', actorId: a.actor_id, title: `${a.actor_name} — Activity History`, subtitle: `${a.actor_role} · ${a.total_actions} actions` })}>
                    <td data-label="Staff" className="cell-title">{a.actor_name}</td>
                    <td data-label="Role">{a.actor_role}</td>
                    <td data-label="Total" className="num">{a.total_actions}</td>
                    <td data-label="Sensitive" className="num text-danger cell-title">{a.sensitive_edits}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Time</th><th>Staff</th><th>Activity</th><th>Summary</th><th className="num">Inspect</th></tr></thead>
              <tbody>
                {logs
                  .filter(l => {
                    if (cardModal?.key === 'sensitive') return l.severity !== 'INFO';
                    if (cardModal?.key === 'actor') return l.actor_id === cardModal.actorId;
                    return true;
                  })
                  .slice(0, 30)
                  .map(log => (
                    <tr key={log.id}>
                      <td data-label="Time" className="mono secondary date-nowrap">{fmtStamp(log.timestamp)}</td>
                      <td data-label="Staff" className="cell-title">{log.actor_name}</td>
                      <td data-label="Activity"><span className={`badge ${log.severity === 'CRITICAL' ? 'badge--danger' : log.severity === 'WARN' ? 'badge--warn' : 'badge--neutral'}`}>{formatActionTitle(log.action_type)}</span></td>
                      <td data-label="Summary" className="secondary">{cleanLogText(log.after_state)}</td>
                      <td data-label="Inspect" className="num">
                        <button type="button" className="btn btn-tint btn--xs" onClick={() => { setCardModal(null); setInspectLog(log); }}>View Log</button>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </CardDetailModal>
    </div>
  );
}
