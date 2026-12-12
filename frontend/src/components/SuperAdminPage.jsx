import React, { useEffect, useState } from 'react';
import { apiRequest } from '../utils/api';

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
    return !q ||
      l.actor_name?.toLowerCase().includes(q) ||
      l.action_type?.toLowerCase().includes(q) ||
      l.before_state?.toLowerCase().includes(q) ||
      l.after_state?.toLowerCase().includes(q);
  });

  const sensitiveCount = logs.filter(l => l.severity !== 'INFO').length;

  return (
    <div className="container stack-md">
      <div className="notice notice--info" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <strong>Private Activity Audit (Super Admin Only):</strong> Admin &amp; Operator cannot see audit logs. Login/logout events are excluded. Use <strong>Users &amp; Permissions</strong> to edit staff names or untick module access.
        </div>
        {onNavigate && (
          <button type="button" className="btn btn-primary btn--sm" onClick={() => onNavigate('users')} style={{ whiteSpace: 'nowrap' }}>
            Manage Users &amp; Permissions
          </button>
        )}
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Logged Actions</div>
          <div className="kpi-val">{logs.length}</div>
          <div className="kpi-sub">Immutable Postgres audit log</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Edits &amp; Sensitive Changes</div>
          <div className="kpi-val text-danger">{sensitiveCount}</div>
          <div className="kpi-sub">Price, DL, Reversal &amp; EOD changes</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Centralized Stock Pool</div>
          <div className="kpi-val text-accent">{db.batches.length} Batches</div>
          <div className="kpi-sub">Shared across Wholesale &amp; Retail API</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Isolated Staff Accounts</div>
          <div className="kpi-val">{(db.users || []).length}</div>
          <div className="kpi-sub">Role &amp; Panel authority enforced</div>
        </div>
      </div>

      {/* Staff Activity & Anti-Theft Summary */}
      {actorSummary.length > 0 && (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Staff Activity Monitor (Admin &amp; Operator)</h2>
            <span className="badge badge--accent">Tamper-Proof</span>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Staff Member</th>
                  <th>Role</th>
                  <th className="num">Total Actions</th>
                  <th className="num">Sensitive Edits / Alerts</th>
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
                    <td data-label="Total Actions" className="num">{a.total_actions}</td>
                    <td data-label="Sensitive Edits" className={`num ${a.sensitive_edits > 0 ? 'text-danger' : ''}`} style={{ fontWeight: 700 }}>
                      {a.sensitive_edits}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Immutable Audit Diff Table */}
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
            placeholder="Filter by user, action..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor &amp; Role</th>
                <th>Action</th>
                <th>Before → After</th>
                <th className="num">Details</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.length === 0 ? (
                <tr><td colSpan={5} className="empty-cell">No activity logs matching filter.</td></tr>
              ) : (
                filteredLogs.map(log => (
                  <tr key={log.id}>
                    <td data-label="Time" className="mono secondary">{log.timestamp}</td>
                    <td data-label="Actor">
                      <div className="cell-title">{log.actor_name}</div>
                      <div className="cell-sub mono">{log.actor_role} · {log.channel}</div>
                    </td>
                    <td data-label="Action">
                      <span className={`badge ${log.severity === 'CRITICAL' ? 'badge--danger' : log.severity === 'WARN' ? 'badge--warn' : 'badge--neutral'}`}>
                        {log.action_type}
                      </span>
                    </td>
                    <td data-label="Change">
                      <div className="secondary" style={{ fontSize: 11.5 }}>{log.before_state}</div>
                      <div className="cell-title" style={{ fontSize: 12 }}>→ {log.after_state}</div>
                    </td>
                    <td data-label="Diff" className="num">
                      {(log.before_json || log.after_json) ? (
                        <button type="button" className="btn btn-tint btn--xs" onClick={() => setInspectLog(log)}>
                          Inspect Diff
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

      {/* Centralized Multi-Panel Inventory API Box */}
      <div className="glass-panel panel-pad stack-sm">
        <h3 className="panel-title">Centralized Inventory API (Wholesale &amp; Future Retail Isolation)</h3>
        <p className="cell-sub">
          Future Retail Shop panels connect directly to these PostgreSQL-transactional endpoints with a <code>RETAIL</code> panel token. Stock deducts from the shared <code>batches</code> pool while wholesale costs, vendors, and bills stay isolated.
        </p>
        <div className="mono" style={{ fontSize: 11.5, display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <span>GET /api/v1/inventory/catalog</span>
          <span>GET /api/v1/inventory/batches?only_valid=true</span>
          <span>POST /api/v1/inventory/deduct</span>
        </div>
      </div>

      {inspectLog && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setInspectLog(null); }}>
          <div className="modal">
            <div className="modal-head">
              <h3 className="panel-title">Audit Snapshot — {inspectLog.action_type}</h3>
              <button type="button" className="btn btn-glass btn--xs" onClick={() => setInspectLog(null)}>Close</button>
            </div>
            <div className="modal-body stack-md">
              <div className="cell-sub">
                By <strong>{inspectLog.actor_name}</strong> ({inspectLog.actor_role}) at {inspectLog.timestamp}
              </div>
              <div className="grid-2">
                <div>
                  <div className="label">Before State</div>
                  <pre className="glass-well mono" style={{ padding: 10, fontSize: 11, overflow: 'auto', maxHeight: 240 }}>
                    {JSON.stringify(inspectLog.before_json || inspectLog.before_state, null, 2)}
                  </pre>
                </div>
                <div>
                  <div className="label">After State</div>
                  <pre className="glass-well mono" style={{ padding: 10, fontSize: 11, overflow: 'auto', maxHeight: 240 }}>
                    {JSON.stringify(inspectLog.after_json || inspectLog.after_state, null, 2)}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
