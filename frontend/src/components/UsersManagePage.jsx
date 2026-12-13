import React, { useState } from 'react';
import { apiRequest } from '../utils/api';
import { PERMISSION_CATALOG, defaultPermissionsForRole, resolvePermissions } from '../utils/permissions';
import {
  sanitizeBusinessName,
  sanitizePersonName,
  sanitizeUsername,
  validateBusinessName,
  validatePersonName,
  validateUsername
} from '../utils/validation';
import PaginationBar, { usePagination } from './PaginationBar';

export default function UsersManagePage({ db, user, onRefresh, onQueryChange, onToast }) {
  const isSuper = user.role === 'SUPERADMIN';
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmAddPassword, setConfirmAddPassword] = useState('');
  const [role, setRole] = useState('OPERATOR');
  const [panelScope, setPanelScope] = useState('WHOLESALE');
  const [busy, setBusy] = useState(false);

  // Track which user IDs have visible password toggled in the list
  const [revealedIds, setRevealedIds] = useState({});

  // Edit User Profile + Change Password + Granular Permissions Modal
  const [editUser, setEditUser] = useState(null);
  const [showCurrentPwModal, setShowCurrentPwModal] = useState(false);
  const [changePwOpen, setChangePwOpen] = useState(false);

  function toggleRevealRow(e, userId) {
    e.stopPropagation();
    setRevealedIds(prev => ({ ...prev, [userId]: !prev[userId] }));
  }

  function openEditModal(u) {
    if (!isSuper) return;
    setShowCurrentPwModal(false);
    setChangePwOpen(false);
    setEditUser({
      id: u.id,
      role: u.role,
      name: u.name,
      title: u.title || '',
      username: u.username,
      currentVisiblePassword: u.visible_password || '',
      newPassword: '',
      confirmPassword: '',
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
    if (!isSuper) return;
    const cleanName = name.trim().replace(/\s+/g, ' ');
    const cleanUsername = username.trim().toLowerCase();
    const err = validatePersonName(cleanName, 'Full name') || validateUsername(cleanUsername);
    if (err) return onToast(err, 'err');
    if (password.length < 5) {
      return onToast('Password must be at least 5 characters.', 'err');
    }
    if (password !== confirmAddPassword) {
      return onToast('Password and Confirm Password do not match.', 'err');
    }
    setBusy(true);
    try {
      await apiRequest('/users', {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          username: cleanUsername,
          password,
          role,
          panel_scope: panelScope,
          permissions: defaultPermissionsForRole(role)
        })
      });
      onToast(`Account ${cleanUsername} created.`, 'ok');
      setShowAdd(false);
      setName('');
      setUsername('');
      setPassword('');
      setConfirmAddPassword('');
      await onRefresh();
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEdit(e) {
    e.preventDefault();
    if (!editUser || !isSuper) return;

    const cleanName = editUser.name.trim().replace(/\s+/g, ' ');
    const cleanTitle = editUser.title.trim().replace(/\s+/g, ' ');
    const cleanUsername = editUser.username.trim().toLowerCase();
    const fieldErr =
      validatePersonName(cleanName, 'Full name') ||
      validateBusinessName(cleanTitle, 'Display title') ||
      validateUsername(cleanUsername);
    if (fieldErr) return onToast(fieldErr, 'err');

    const newPw = editUser.newPassword.trim();
    const confPw = editUser.confirmPassword.trim();
    if (changePwOpen && (newPw || confPw)) {
      if (newPw.length < 5) {
        return onToast('New password must be at least 5 characters.', 'err');
      }
      if (newPw !== confPw) {
        return onToast('New Password and Confirm Password must match.', 'err');
      }
    }

    setBusy(true);
    try {
      const payload = {
        name: cleanName,
        title: cleanTitle,
        username: cleanUsername,
        panel_scope: editUser.panel_scope,
        is_active: editUser.is_active
      };
      if (changePwOpen && newPw) payload.password = newPw;
      if (editUser.role !== 'SUPERADMIN') {
        payload.permissions = editUser.permissions;
      }

      await apiRequest(`/users/${editUser.id}`, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });
      onToast(
        changePwOpen && newPw
          ? `Updated ${editUser.name} & password changed successfully.`
          : `Saved changes for ${editUser.name}.`,
        'ok'
      );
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
      onToast(`${u.name} ${u.is_active ? 'disabled' : 'enabled'}.`, 'info');
      await onRefresh();
    } catch (err) {
      onToast(err.message, 'err');
    }
  }

  const users = db.users || [];
  const clientPg = usePagination(users, 10);
  const srvPg = db.pagination?.users;
  const pg = srvPg && onQueryChange
    ? {
        page: srvPg.page,
        totalPages: srvPg.totalPages,
        totalItems: srvPg.totalItems,
        pageSize: srvPg.limit,
        pageItems: users,
        setPage: p => onQueryChange({ page: p })
      }
    : clientPg;

  if (!isSuper) {
    return (
      <div className="container">
        <div className="glass-panel panel-pad empty-cell">
          Only Super Admin can manage user accounts and permissions.
        </div>
      </div>
    );
  }

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div>
          <h2 className="panel-title">Users, Passwords &amp; Access Permissions</h2>
          <div className="cell-sub">
            View or reset passwords and toggle individual permissions for any account.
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
                <th>Password</th>
                <th>Role</th>
                <th>Panel</th>
                <th>Permissions</th>
                <th>Status</th>
                <th className="num">Action</th>
              </tr>
            </thead>
            <tbody>
              {pg.pageItems.length === 0 ? (
                <tr><td colSpan={8} className="empty-cell">No accounts found.</td></tr>
              ) : (
                pg.pageItems.map(u => {
                  const perms = resolvePermissions(u);
                  const activePermCount = PERMISSION_CATALOG.filter(p => perms[p.key]).length;
                  const revealed = Boolean(revealedIds[u.id]);

                  return (
                    <tr
                      key={u.id}
                      onClick={() => openEditModal(u)}
                      style={{ cursor: 'pointer' }}
                    >
                      <td data-label="Name">
                        <div className="cell-title">{u.name}</div>
                        <div className="cell-sub">{u.title}</div>
                      </td>
                      <td data-label="Username" className="mono">{u.username}</td>
                      <td data-label="Password">
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span className="mono" style={{ fontSize: 12 }}>
                            {revealed ? (u.visible_password || 'Reset to view') : '••••••••'}
                          </span>
                          <button
                            type="button"
                            className="btn btn-glass btn--xs"
                            onClick={e => toggleRevealRow(e, u.id)}
                          >
                            {revealed ? 'Hide' : 'Show'}
                          </button>
                        </div>
                      </td>
                      <td data-label="Role">
                        <span className={`badge ${u.role === 'SUPERADMIN' ? 'badge--danger' : u.role === 'ADMIN' ? 'badge--accent' : 'badge--neutral'}`}>
                          {u.role}
                        </span>
                      </td>
                      <td data-label="Panel" className="mono">{u.panel_scope}</td>
                      <td data-label="Permissions">
                        <span className="badge badge--neutral">
                          {u.role === 'SUPERADMIN' ? 'Logs & Users' : `${activePermCount} / ${PERMISSION_CATALOG.length} Enabled`}
                        </span>
                      </td>
                      <td data-label="Status">
                        <span className={`badge ${u.is_active ? 'badge--ok' : 'badge--danger'}`}>
                          {u.is_active ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-tint btn--xs"
                            onClick={e => {
                              e.stopPropagation();
                              openEditModal(u);
                            }}
                          >
                            Edit / Permissions
                          </button>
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
        <div style={{ padding: '0 14px 12px' }}>
          <PaginationBar
            page={pg.page}
            totalPages={pg.totalPages}
            totalItems={pg.totalItems}
            pageSize={pg.pageSize}
            onPageChange={pg.setPage}
          />
        </div>
      </div>

      {showAdd && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setShowAdd(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head">
              <h3 className="panel-title">Create Staff Account</h3>
              <button type="button" className="btn btn-glass btn--xs" onClick={() => setShowAdd(false)}>Close</button>
            </div>
            <form onSubmit={handleCreateUser}>
              <div className="modal-body stack-sm">
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Full Name</label>
                    <input
                      className="input"
                      required
                      maxLength={80}
                      placeholder="Letters only (e.g. Suresh Verma)"
                      value={name}
                      onChange={e => setName(sanitizePersonName(e.target.value))}
                    />
                  </div>
                  <div className="field">
                    <label className="label">Username</label>
                    <input
                      className="input mono"
                      required
                      maxLength={30}
                      placeholder="e.g. suresh.staff"
                      value={username}
                      onChange={e => setUsername(sanitizeUsername(e.target.value))}
                    />
                  </div>
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Password</label>
                    <input type="password" className="input" required minLength={5} value={password} onChange={e => setPassword(e.target.value)} />
                  </div>
                  <div className="field">
                    <label className="label">Confirm Password</label>
                    <input type="password" className="input" required minLength={5} value={confirmAddPassword} onChange={e => setConfirmAddPassword(e.target.value)} />
                  </div>
                </div>
                <div className="grid-2">
                  <div className="field">
                    <label className="label">Role</label>
                    <select className="select" value={role} onChange={e => setRole(e.target.value)}>
                      <option value="OPERATOR">Operator (Sales Manager)</option>
                      <option value="ADMIN">Admin</option>
                    </select>
                  </div>
                  <div className="field">
                    <label className="label">Panel Scope</label>
                    <select className="select" value={panelScope} onChange={e => setPanelScope(e.target.value)}>
                      <option value="WHOLESALE">Wholesale Panel</option>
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
          <div className="modal" style={{ maxWidth: 680 }}>
            <div className="modal-head">
              <div>
                <h3 className="panel-title">Edit {editUser.name} ({editUser.role})</h3>
                <div className="cell-sub">Update profile, change password, or save module permissions</div>
              </div>
              <button type="button" className="btn btn-glass btn--xs" onClick={() => setEditUser(null)}>Close</button>
            </div>
            <form onSubmit={handleSaveEdit}>
              <div className="modal-body stack-md">
                <div className="grid-3">
                  <div className="field">
                    <label className="label">Full Name</label>
                    <input
                      className="input"
                      required
                      maxLength={80}
                      value={editUser.name}
                      onChange={e => setEditUser(prev => ({ ...prev, name: sanitizePersonName(e.target.value) }))}
                    />
                  </div>
                  <div className="field">
                    <label className="label">Display Title</label>
                    <input
                      className="input"
                      required
                      maxLength={60}
                      value={editUser.title}
                      onChange={e => setEditUser(prev => ({ ...prev, title: sanitizeBusinessName(e.target.value) }))}
                    />
                  </div>
                  <div className="field">
                    <label className="label">Username</label>
                    <input
                      className="input mono"
                      required
                      maxLength={30}
                      value={editUser.username}
                      onChange={e => setEditUser(prev => ({ ...prev, username: sanitizeUsername(e.target.value) }))}
                    />
                  </div>
                </div>

                {/* Current Password Viewer + Change Password Box */}
                <div className="glass-well stack-sm" style={{ padding: '10px 14px' }}>
                  <div className="toolbar" style={{ marginBottom: 0 }}>
                    <div>
                      <div className="label" style={{ marginBottom: 2 }}>Current Password</div>
                      <div className="mono" style={{ fontSize: 13 }}>
                        {showCurrentPwModal
                          ? (editUser.currentVisiblePassword || 'Not recorded (click Change Password)')
                          : '••••••••'}
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-glass btn--xs"
                        onClick={() => setShowCurrentPwModal(prev => !prev)}
                      >
                        {showCurrentPwModal ? 'Hide Password' : 'Show Password'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-tint btn--xs"
                        onClick={() => setChangePwOpen(prev => !prev)}
                      >
                        {changePwOpen ? 'Cancel Password Change' : 'Change Password'}
                      </button>
                    </div>
                  </div>

                  {changePwOpen && (
                    <div className="grid-2" style={{ paddingTop: 6 }}>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label className="label">New Password (min 5 chars)</label>
                        <input
                          type="password"
                          className="input"
                          minLength={5}
                          placeholder="Enter new password"
                          value={editUser.newPassword}
                          onChange={e => setEditUser(prev => ({ ...prev, newPassword: e.target.value }))}
                        />
                      </div>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label className="label">Confirm Password</label>
                        <input
                          type="password"
                          className="input"
                          minLength={5}
                          placeholder="Re-enter new password"
                          value={editUser.confirmPassword}
                          onChange={e => setEditUser(prev => ({ ...prev, confirmPassword: e.target.value }))}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {editUser.role !== 'SUPERADMIN' ? (
                  <>
                    <div className="grid-2" style={{ alignItems: 'center' }}>
                      <div className="field" style={{ marginBottom: 0 }}>
                        <label className="label">Panel Scope</label>
                        <select
                          className="select"
                          value={editUser.panel_scope === 'RETAIL' ? 'WHOLESALE' : editUser.panel_scope}
                          onChange={e => setEditUser(prev => ({ ...prev, panel_scope: e.target.value }))}
                        >
                          <option value="WHOLESALE">Wholesale Panel</option>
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
                        <strong style={{ fontSize: 13 }}>Access Permissions (Untick &amp; click Save Changes)</strong>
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
                ) : (
                  <div className="notice notice--info">
                    Super Admin updates profile name, title, username &amp; password here.
                  </div>
                )}
              </div>
              <div className="modal-foot">
                <button type="button" className="btn btn-glass" onClick={() => setEditUser(null)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
