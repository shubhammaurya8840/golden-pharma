import React, { useState } from 'react';
import { apiRequest } from '../utils/api';
import { PERMISSION_CATALOG, defaultPermissionsForRole, resolvePermissions } from '../utils/permissions';

export default function UsersManagePage({ db, user, onRefresh, onToast }) {
  const isSuper = user.role === 'SUPERADMIN';
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('OPERATOR');
  const [panelScope, setPanelScope] = useState('WHOLESALE');
  const [busy, setBusy] = useState(false);

  // Edit User Profile + Granular Permissions Modal
  const [editUser, setEditUser] = useState(null);

  function openEditModal(u) {
    if (!isSuper && u.role !== 'OPERATOR') return;
    setEditUser({
      id: u.id,
      role: u.role,
      name: u.name,
      title: u.title || '',
      username: u.username,
      password: '',
      panel_scope: u.panel_scope || 'WHOLESALE',
      is_active: Boolean(u.is_active),
      permissions: resolvePermissions(u)
    });
  }

  function togglePerm(key) {
    setEditUser(prev => ({
      ...prev,
      permissions: { ...prev.permissions, [key]: !prev.permissions[key] }
    }));
  }

  function setAllPerms(val) {
    if (!editUser) return;
    const next = {};
    for (const p of PERMISSION_CATALOG) next[p.key] = val;
    setEditUser(prev => ({ ...prev, permissions: next }));
  }

  async function handleCreateUser(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/users', {
        method: 'POST',
        body: JSON.stringify({
          name,
          username,
          password,
          role,
          panel_scope: panelScope,
          permissions: isSuper ? defaultPermissionsForRole(role) : undefined
        })
      });
      onToast(`Account ${username} created.`, 'ok');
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

  async function handleSaveEdit(e) {
    e.preventDefault();
    if (!editUser) return;
    setBusy(true);
    try {
      const payload = {
        name: editUser.name.trim(),
        is_active: editUser.is_active
      };
      if (editUser.password.trim()) payload.password = editUser.password.trim();
      if (isSuper) {
        payload.title = editUser.title.trim();
        payload.username = editUser.username.trim().toLowerCase();
        payload.panel_scope = editUser.panel_scope;
        if (editUser.role !== 'SUPERADMIN') {
          payload.permissions = editUser.permissions;
        }
      }
      await apiRequest(`/users/${editUser.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      onToast(`Updated ${editUser.name} successfully.`, 'ok');
      setEditUser(null);
      await onRefresh();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(e, u) {
    e.stopPropagation();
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
          <h2 className="panel-title">{isSuper ? 'Users & Access Permissions' : 'Staff Accounts'}</h2>
          <div className="cell-sub">
            {isSuper
              ? 'Click any Admin or Staff member to edit profile details or toggle individual permissions.'
              : 'Create and manage Operator / Sales Manager accounts.'}
          </div>
        </div>
        <button type="button" className="btn btn-primary btn--sm" onClick={() => setShowAdd(true)}>
          + Add {isSuper ? 'User' : 'Operator'}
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
                <th>Panel</th>
                {isSuper && <th>Permissions</th>}
                <th>Status</th>
                <th className="num">Action</th>
              </tr>
            </thead>
            <tbody>
              {users.length === 0 ? (
                <tr><td colSpan={isSuper ? 7 : 6} className="empty-cell">No accounts found.</td></tr>
              ) : (
                users.map(u => {
                  const perms = isSuper ? resolvePermissions(u) : {};
                  const activePermCount = isSuper
                    ? PERMISSION_CATALOG.filter(p => perms[p.key]).length
                    : 0;
                  const canEditRow = isSuper || u.role === 'OPERATOR';

                  return (
                    <tr
                      key={u.id}
                      onClick={() => canEditRow && openEditModal(u)}
                      style={{ cursor: canEditRow ? 'pointer' : 'default' }}
                    >
                      <td data-label="Name">
                        <div className="cell-title">{u.name}</div>
                        <div className="cell-sub">{u.title}</div>
                      </td>
                      <td data-label="Username" className="mono">{u.username}</td>
                      <td data-label="Role">
                        <span className={`badge ${u.role === 'SUPERADMIN' ? 'badge--danger' : u.role === 'ADMIN' ? 'badge--accent' : 'badge--neutral'}`}>
                          {u.role}
                        </span>
                      </td>
                      <td data-label="Panel" className="mono">{u.panel_scope}</td>
                      {isSuper && (
                        <td data-label="Permissions">
                          <span className="badge badge--neutral">
                            {u.role === 'SUPERADMIN' ? 'Logs & Users' : `${activePermCount} / ${PERMISSION_CATALOG.length} Enabled`}
                          </span>
                        </td>
                      )}
                      <td data-label="Status">
                        <span className={`badge ${u.is_active ? 'badge--ok' : 'badge--danger'}`}>
                          {u.is_active ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          {canEditRow && (
                            <button
                              type="button"
                              className="btn btn-tint btn--xs"
                              onClick={e => {
                                e.stopPropagation();
                                openEditModal(u);
                              }}
                            >
                              {isSuper ? 'Permissions' : 'Edit'}
                            </button>
                          )}
                          {u.id !== user.id && u.role !== 'SUPERADMIN' && (
                            <button type="button" className="btn btn-glass btn--xs" onClick={e => toggleActive(e, u)}>
                              {u.is_active ? 'Disable' : 'Enable'}
                            </button>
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
                    <label className="label">Panel Scope</label>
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

      {editUser && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setEditUser(null); }}>
          <div className="modal" style={{ maxWidth: isSuper ? 680 : 460 }}>
            <div className="modal-head">
              <div>
                <h3 className="panel-title">Edit {editUser.name} ({editUser.role})</h3>
                <div className="cell-sub">Update account info{isSuper && editUser.role !== 'SUPERADMIN' ? ' and toggle module access' : ''}</div>
              </div>
              <button type="button" className="btn btn-glass btn--xs" onClick={() => setEditUser(null)}>Close</button>
            </div>
            <form onSubmit={handleSaveEdit}>
              <div className="modal-body stack-md">
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Full Name</label>
                    <input
                      className="input"
                      required
                      value={editUser.name}
                      onChange={e => setEditUser(prev => ({ ...prev, name: e.target.value }))}
                    />
                  </div>
                  {isSuper && (
                    <div className="field">
                      <label className="label">Display Title</label>
                      <input
                        className="input"
                        required
                        value={editUser.title}
                        onChange={e => setEditUser(prev => ({ ...prev, title: e.target.value }))}
                      />
                    </div>
                  )}
                </div>

                <div className="grid-2">
                  {isSuper && (
                    <div className="field">
                      <label className="label">Username</label>
                      <input
                        className="input mono"
                        required
                        value={editUser.username}
                        onChange={e => setEditUser(prev => ({ ...prev, username: e.target.value }))}
                      />
                    </div>
                  )}
                  <div className="field">
                    <label className="label">New Password (leave blank to keep)</label>
                    <input
                      type="password"
                      className="input"
                      minLength={5}
                      placeholder="••••••"
                      value={editUser.password}
                      onChange={e => setEditUser(prev => ({ ...prev, password: e.target.value }))}
                    />
                  </div>
                </div>

                {isSuper && editUser.role !== 'SUPERADMIN' && (
                  <>
                    <div className="grid-2" style={{ alignItems: 'center' }}>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label className="label">Panel Isolation</label>
                        <select
                          className="select"
                          value={editUser.panel_scope}
                          onChange={e => setEditUser(prev => ({ ...prev, panel_scope: e.target.value }))}
                        >
                          <option value="WHOLESALE">Wholesale Panel</option>
                          <option value="RETAIL">Retail Shop Panel</option>
                          <option value="ALL">All Panels</option>
                        </select>
                      </div>
                      <label className="perm-item" style={{ marginTop: 14 }}>
                        <input
                          type="checkbox"
                          checked={editUser.is_active}
                          onChange={e => setEditUser(prev => ({ ...prev, is_active: e.target.checked }))}
                        />
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 12.5 }}>Account Active</div>
                          <div className="cell-sub">Uncheck to block sign-in immediately</div>
                        </div>
                      </label>
                    </div>

                    <div className="stack-xs">
                      <div className="toolbar">
                        <strong style={{ fontSize: 13 }}>Access Permissions (Untick to remove access)</strong>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <button type="button" className="btn btn-tint btn--xs" onClick={() => setAllPerms(true)}>
                            Tick All
                          </button>
                          <button type="button" className="btn btn-glass btn--xs" onClick={() => setAllPerms(false)}>
                            Untick All
                          </button>
                        </div>
                      </div>

                      <div className="perm-grid">
                        {PERMISSION_CATALOG.map(p => (
                          <label key={p.key} className="perm-item">
                            <input
                              type="checkbox"
                              checked={Boolean(editUser.permissions?.[p.key])}
                              onChange={() => togglePerm(p.key)}
                            />
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 12.5 }}>{p.label}</div>
                              <div className="cell-sub">{p.desc}</div>
                            </div>
                          </label>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {isSuper && editUser.role === 'SUPERADMIN' && (
                  <div className="notice notice--info">
                    Super Admin profile updates name, title, username &amp; password. Operational billing, inventory edits &amp; approvals remain reserved for Admin/Staff.
                  </div>
                )}
              </div>
              <div className="modal-foot">
                <button type="button" className="btn btn-glass" onClick={() => setEditUser(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>Save Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
