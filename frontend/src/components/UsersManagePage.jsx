import React, { useState } from 'react';
import { apiRequest } from '../utils/api';

export default function UsersManagePage({ db, user, onRefresh, onToast }) {
  const isSuper = user.role === 'SUPERADMIN';
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('OPERATOR');
  const [panelScope, setPanelScope] = useState('WHOLESALE');
  const [busy, setBusy] = useState(false);

  async function handleCreateUser(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/users', {
        method: 'POST',
        body: JSON.stringify({ name, username, password, role, panel_scope: panelScope })
      });
      onToast(`User ${username} created.`, 'ok');
      setShowAdd(false);
      setName('');
      setUsername('');
      setPassword('');
      await onRefresh();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(u) {
    try {
      await apiRequest(`/users/${u.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: !u.is_active })
      });
      onToast(`${u.username} ${u.is_active ? 'disabled' : 'enabled'}.`, 'info');
      await onRefresh();
    } catch (err) {
      onToast(err.message, 'err');
    }
  }

  const users = db.users || [];

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div>
          <h2 className="panel-title">User &amp; Role Management</h2>
          <div className="cell-sub">
            {isSuper
              ? 'Manage Super Admin, Admin, Operator & Retail Panel access.'
              : 'Manage Operator / Sales Manager accounts. All user changes are logged for Super Admin.'}
          </div>
        </div>
        <button type="button" className="btn btn-primary btn--sm" onClick={() => setShowAdd(true)}>
          + Add User
        </button>
      </div>

      <div className="glass-panel">
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Name</th>
                <th>Username</th>
                <th>Role</th>
                <th>Panel Scope</th>
                <th>Status</th>
                <th className="num">Action</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 ? (
                <tr><td colSpan={6} className="empty-cell">No manageable users found.</td></tr>
              ) : (
                users.map(u => (
                  <tr key={u.id}>
                    <td data-label="Name" className="cell-title">{u.name}</td>
                    <td data-label="Username" className="mono">{u.username}</td>
                    <td data-label="Role">
                      <span className={`badge ${u.role === 'SUPERADMIN' ? 'badge--danger' : u.role === 'ADMIN' ? 'badge--accent' : 'badge--neutral'}`}>
                        {u.role}
                      </span>
                    </td>
                    <td data-label="Panel" className="mono">{u.panel_scope}</td>
                    <td data-label="Status">
                      <span className={`badge ${u.is_active ? 'badge--ok' : 'badge--danger'}`}>
                        {u.is_active ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td data-label="Action" className="num">
                      {u.id !== user.id && u.role !== 'SUPERADMIN' ? (
                        <button type="button" className="btn btn-glass btn--xs" onClick={() => toggleActive(u)}>
                          {u.is_active ? 'Disable' : 'Enable'}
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

      {showAdd && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setShowAdd(false); }}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-head">
              <h3 className="panel-title">Create Staff Account</h3>
              <button type="button" className="btn btn-glass btn--xs" onClick={() => setShowAdd(false)}>Close</button>
            </div>
            <form onSubmit={handleCreateUser}>
              <div className="modal-body stack-sm">
                <div className="field">
                  <label className="label">Full Name</label>
                  <input className="input" required value={name} onChange={e => setName(e.target.value)} />
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Username</label>
                    <input className="input mono" required value={username} onChange={e => setUsername(e.target.value)} />
                  </div>
                  <div className="field">
                    <label className="label">Password</label>
                    <input type="password" className="input" required minLength={5} value={password} onChange={e => setPassword(e.target.value)} />
                  </div>
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Role</label>
                    <select className="select" value={role} onChange={e => setRole(e.target.value)}>
                      <option value="OPERATOR">Operator (Sales Manager)</option>
                      {isSuper && <option value="ADMIN">Admin</option>}
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">Panel Isolation</label>
                    <select className="select" value={panelScope} onChange={e => setPanelScope(e.target.value)}>
                      <option value="WHOLESALE">Wholesale Panel</option>
                      {isSuper && <option value="RETAIL">Retail Shop Panel</option>}
                    </select>
                  </div>
                </div>
              </div>
              <div className="modal-foot">
                <button type="button" className="btn btn-glass" onClick={() => setShowAdd(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Create Account</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
