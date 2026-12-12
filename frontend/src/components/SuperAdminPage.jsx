import React, { useEffect, useState } from 'react';
import { apiRequest } from '../utils/api';
import { fmtINR } from '../utils/pharmaMath';
import { PERMISSION_CATALOG } from '../utils/permissions';

const ACTION_LABELS = {
  SALES_BILL_POSTED: 'Sales Bill Created',
  OVERDUE_REMINDER_SENT: '15-Day Payment Reminder Sent',
  PURCHASE_INWARD: 'Purchase Entry Saved',
  PO_RECEIVED: 'Pending PO Received',
  SALES_RETURN_QUARANTINE: 'Sales Return Logged',
  QUARANTINE_APPROVED: 'Quarantine Approved to Stock',
  QUARANTINE_SCRAPPED: 'Quarantine Marked as Scrap',
  CANCEL_REQUEST_SUBMITTED: 'Invoice Cancel Request Submitted',
  REVERSAL_APPROVED: 'Invoice Cancellation Approved',
  REVERSAL_REJECTED: 'Invoice Cancellation Rejected',
  BLIND_AUDIT_TRIGGERED: 'Stock Audit Started',
  AUDIT_VERIFIED: 'Stock Audit Completed',
  AUDIT_SHORTAGE_ALERT: 'Stock Shortage Detected',
  DAY_END_SUBMITTED: 'Day-End Cash & UPI Submitted',
  DAY_END_MISMATCH_LOCK: 'Day-End Cash/UPI Mismatch',
  DAY_END_ADMIN_APPROVED: 'Day-End Closing Approved',
  DAY_END_ADMIN_UNLOCK: 'Day-End Closing Unlocked',
  DAY_END_RETURNED_FOR_REENTRY: 'Day-End Returned for Re-entry',
  PARTY_ADDED: 'Customer / Supplier Added',
  PARTY_UPDATED: 'Customer / Supplier Updated',
  PAYMENT_RECEIVED: 'Payment Received',
  PAYMENT_PAID: 'Supplier Payment Made',
  CATEGORY_ADDED: 'Medicine Category Added',
  MEDICINE_ADDED: 'New Medicine Added',
  MEDICINE_UPDATED: 'Medicine Details Updated',
  MEDICINE_CSV_BATCH_ADDED: 'Medicines Imported (CSV)',
  BATCH_STOCK_ADDED: 'Stock Batch & Expiry Added',
  EXPIRED_STOCK_DISPOSED: 'Expired Stock Disposed',
  CENTRAL_INVENTORY_DEDUCT: 'Stock Deducted',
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
  mrp_per_strip: 'MRP / Strip',
  ptr_per_strip: 'PTR Rate / Strip',
  min_base_qty: 'Low Stock Alert (Units)',
  tabs_per_strip: 'Tabs / Strip',
  strips_per_box: 'Strips / Carton',
  opening_base: 'Opening Stock Added',
  added_base: 'Quantity Added (Units)',
  removed_base: 'Disposed Quantity',
  medicine: 'Medicine',
  batch_no: 'Batch No.',
  expiry_date: 'Expiry Date',
  business_date: 'Closing Date',
  status: 'Status',
  sysCash: 'Expected Cash',
  sysUpi: 'Expected UPI',
  actualCash: 'Actual Cash',
  actualUpi: 'Actual UPI',
  expected_cash: 'Expected Cash',
  expected_upi: 'Expected UPI',
  actual_cash: 'Actual Cash',
  actual_upi: 'Actual UPI',
  reviewed_by: 'Approved / Reviewed By',
  party: 'Party Name',
  party_name: 'Customer / Supplier',
  invoice_id: 'Invoice No.',
  doc_id: 'Document No.',
  cr_id: 'Request No.',
  audit_id: 'Audit No.',
  ref: 'Reference No.',
  ref_doc: 'Reference Doc',
  direction: 'Payment Type',
  amount: 'Amount',
  total: 'Total Amount',
  due_amount: 'Overdue Amount',
  creditAmount: 'Credit Value',
  total_loss_value: 'Shortage Loss Value',
  qtyBase: 'Quantity (Units)',
  qty_base: 'Quantity (Units)',
  mode: 'Payment Mode',
  reason: 'Reason',
  sent_date: 'Sent Date',
  dlNo: 'Drug Licence No.',
  dl_no: 'Drug Licence No.',
  dlExpiry: 'DL Expiry Date',
  dl_expiry: 'DL Expiry Date',
  current_balance: 'Balance',
  opening_balance: 'Opening Balance',
  username: 'Username',
  title: 'Role Title',
  is_active: 'Account Active',
  password_changed: 'Password Changed',
  permissions: 'Enabled Permissions'
};

const HIDDEN_KEYS = new Set([
  'id', 'shop_id', 'batch_id', 'medicine_id', 'party_id', 'created_at', 'updated_at', 'password_hash', 'panel_scope', 'state_code'
]);

const MONEY_KEYS = new Set([
  'mrp_per_strip', 'ptr_per_strip', 'sysCash', 'sysUpi', 'actualCash', 'actualUpi',
  'expected_cash', 'expected_upi', 'actual_cash', 'actual_upi', 'amount', 'total',
  'due_amount', 'creditAmount', 'total_loss_value', 'current_balance', 'opening_balance'
]);

const STATUS_LABELS = {
  PENDING: 'Waiting for Admin Approval',
  MISMATCHED: 'Cash/UPI Mismatch Lock',
  RECONCILED: 'Approved & Tallied',
  REJECTED: 'Returned / Rejected',
  APPROVED: 'Approved',
  APPROVED_RESTOCK: 'Approved Back to Stock',
  REJECTED_SCRAP: 'Marked as Scrap',
  QUARANTINE: 'In Quarantine'
};

function formatActionTitle(actionType) {
  if (!actionType) return 'Activity';
  return ACTION_LABELS[actionType] || actionType.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function formatReadableValue(key, val, users = []) {
  if (val === null || val === undefined || val === '') return '—';
  if (key === 'reviewed_by') {
    const found = users.find(u => u.id === val);
    return found ? `${found.name} (${found.title})` : String(val);
  }
  if (key === 'permissions' && typeof val === 'object') {
    const enabled = PERMISSION_CATALOG.filter(p => val[p.key]).map(p => p.label);
    if (enabled.length === PERMISSION_CATALOG.length) return 'All Permissions Enabled';
    if (enabled.length === 0) return 'No Permissions Enabled';
    return `${enabled.length} Enabled: ${enabled.join(', ')}`;
  }
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (key === 'is_active') return val ? 'Active' : 'Disabled';
  if (key === 'status') return STATUS_LABELS[val] || String(val);
  if (key === 'gst_rate') return `${Number(val)}%`;
  if (MONEY_KEYS.has(key) && !Number.isNaN(Number(val))) return fmtINR(Number(val));
  if (Array.isArray(val)) return val.map(v => v?.name || v?.medicine_name || JSON.stringify(v)).join(', ');
  if (typeof val === 'object') {
    return Object.entries(val)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => `${FIELD_LABELS[k] || k}: ${v}`)
      .join(', ');
  }
  return String(val);
}

function buildDetailRows(beforeObj, afterObj, users) {
  const b = beforeObj && typeof beforeObj === 'object' && !Array.isArray(beforeObj) ? beforeObj : {};
  const a = afterObj && typeof afterObj === 'object' && !Array.isArray(afterObj) ? afterObj : {};
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter(k => !HIDDEN_KEYS.has(k));

  return keys
    .map(k => ({
      key: k,
      label: FIELD_LABELS[k] || k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
      beforeVal: k in b ? formatReadableValue(k, b[k], users) : '—',
      afterVal: k in a ? formatReadableValue(k, a[k], users) : '—',
      changed: JSON.stringify(b[k]) !== JSON.stringify(a[k])
    }))
    .filter(r => r.beforeVal !== '—' || r.afterVal !== '—');
}

export default function SuperAdminPage({ db, onToast, onNavigate }) {
  const [logs, setLogs] = useState(db.audit_logs || []);
  const [actorSummary, setActorSummary] = useState([]);
  const [filterSeverity, setFilterSeverity] = useState('all'); // 'all' | 'sensitive'
  const [search, setSearch] = useState('');
  const [inspectLog, setInspectLog] = useState(null);

  useEffect(() => {
    apiRequest('/superadmin/oversight')
      .then(data => {
        if (Array.isArray(data.logs)) setLogs(data.logs);
        if (Array.isArray(data.actorSummary)) setActorSummary(data.actorSummary);
      })
      .catch(err => onToast(err.message, 'err'));
  }, []);

  const filteredLogs = logs.filter(l => {
    if (filterSeverity === 'sensitive' && l.severity === 'INFO') return false;
    const q = search.trim().toLowerCase();
    const readableAction = formatActionTitle(l.action_type).toLowerCase();
    return !q ||
      l.actor_name?.toLowerCase().includes(q) ||
      readableAction.includes(q) ||
      l.before_state?.toLowerCase().includes(q) ||
      l.after_state?.toLowerCase().includes(q);
  });

  const sensitiveCount = logs.filter(l => l.severity !== 'INFO').length;
  const usersList = db.users || [];

  return (
    <div className="container stack-md">
      <div className="notice notice--info" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <strong>Private Activity Audit (Super Admin Only):</strong> Admin &amp; Staff cannot view this log. Login/logout entries are hidden. Use <strong>Users &amp; Permissions</strong> to edit staff info or toggle access.
        </div>
        {onNavigate && (
          <button type="button" className="btn btn-primary btn--sm" onClick={() => onNavigate('users')} style={{ whiteSpace: 'nowrap' }}>
            Users &amp; Permissions
          </button>
        )}
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Recorded Activities</div>
          <div className="kpi-val">{logs.length}</div>
          <div className="kpi-sub">All business &amp; stock actions</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Important Edits &amp; Alerts</div>
          <div className="kpi-val text-danger">{sensitiveCount}</div>
          <div className="kpi-sub">Price, DL, Reversal &amp; EOD updates</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Active Medicine Batches</div>
          <div className="kpi-val text-accent">{(db.batches || []).length} Batches</div>
          <div className="kpi-sub">Tracked across central inventory</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Staff Accounts</div>
          <div className="kpi-val">{usersList.length}</div>
          <div className="kpi-sub">Manage roles &amp; module access</div>
        </div>
      </div>

      {/* Staff Activity Summary */}
      {actorSummary.length > 0 && (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Staff Activity Summary (Admin &amp; Operator)</h2>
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
                  <tr key={a.actor_id}>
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

      {/* Clean Activity Log Table */}
      <div className="glass-panel">
        <div className="panel-head">
          <div className="pill-group">
            <button type="button" className={`pill-btn ${filterSeverity === 'all' ? 'active' : ''}`} onClick={() => setFilterSeverity('all')}>
              All Activity ({logs.length})
            </button>
            <button type="button" className={`pill-btn ${filterSeverity === 'sensitive' ? 'active' : ''}`} onClick={() => setFilterSeverity('sensitive')}>
              Edits &amp; Alerts ({sensitiveCount})
            </button>
          </div>
          <input
            type="text"
            className="input input--sm"
            style={{ maxWidth: 240 }}
            placeholder="Search by staff or activity..."
            value={search}
            onChange={e => setSearch(e.target.value)}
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
              {filteredLogs.length === 0 ? (
                <tr><td colSpan={5} className="empty-cell">No activity records matching filter.</td></tr>
              ) : (
                filteredLogs.map(log => (
                  <tr key={log.id}>
                    <td data-label="Time" className="mono secondary">{log.timestamp}</td>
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
                      <div className="secondary" style={{ fontSize: 11.5 }}>{log.before_state}</div>
                      <div className="cell-title" style={{ fontSize: 12 }}>→ {log.after_state}</div>
                    </td>
                    <td data-label="Details" className="num">
                      {(log.before_json || log.after_json) ? (
                        <button type="button" className="btn btn-tint btn--xs" onClick={() => setInspectLog(log)}>
                          View Details
                        </button>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Human-Readable Record Details Modal (No Raw JSON) */}
      {inspectLog && (() => {
        const rows = buildDetailRows(inspectLog.before_json, inspectLog.after_json, usersList);
        const hasBefore = Boolean(inspectLog.before_json && Object.keys(inspectLog.before_json).length > 0);
        return (
          <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setInspectLog(null); }}>
            <div className="modal" style={{ maxWidth: 640 }}>
              <div className="modal-head">
                <div>
                  <h3 className="panel-title">{formatActionTitle(inspectLog.action_type)}</h3>
                  <div className="cell-sub">
                    By <strong>{inspectLog.actor_name}</strong> ({inspectLog.actor_role}) · {inspectLog.timestamp}
                  </div>
                </div>
                <button type="button" className="btn btn-glass btn--xs" onClick={() => setInspectLog(null)}>Close</button>
              </div>
              <div className="modal-body stack-md">
                <div className="glass-well" style={{ padding: '10px 14px' }}>
                  <div className="cell-sub">Summary</div>
                  <div style={{ fontSize: 13, marginTop: 2 }}>
                    <span className="secondary">{inspectLog.before_state}</span>{' '}
                    <strong className="text-accent">→ {inspectLog.after_state}</strong>
                  </div>
                </div>

                {rows.length > 0 && (
                  <div className="table-wrap">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>Field</th>
                          {hasBefore && <th>Previous Value</th>}
                          <th>{hasBefore ? 'Updated Value' : 'Recorded Value'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map(r => (
                          <tr key={r.key}>
                            <td data-label="Field" className="cell-title">{r.label}</td>
                            {hasBefore && (
                              <td data-label="Previous" className="secondary">{r.beforeVal}</td>
                            )}
                            <td data-label={hasBefore ? 'Updated' : 'Value'} className={hasBefore && r.changed ? 'cell-title text-accent' : ''}>
                              {r.afterVal !== '—' ? r.afterVal : r.beforeVal}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className="modal-foot">
                <button type="button" className="btn btn-primary btn--sm" onClick={() => setInspectLog(null)}>Close</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
