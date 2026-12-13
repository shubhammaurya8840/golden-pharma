import React, { useState } from 'react';
import { apiRequest } from '../utils/api';

export default function LoginView({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(u, p) {
    setError('');
    setLoading(true);
    try {
      const data = await apiRequest('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: u.trim().toLowerCase(), password: p })
      });
      onLogin(data.user, data.token, data);
    } catch (err) {
      setError(err.message || 'Invalid credentials.');
    } finally {
      setLoading(false);
    }
  }

  function handleForm(e) {
    e.preventDefault();
    submit(username, password);
  }

  return (
    <div className="login-page">
      <div className="login-box">
        <div className="brand-row">
          <div className="brand-monogram">GP</div>
          <div>
            <div className="brand-name">Golden Pharma</div>
            <div className="brand-sub">Wholesale Management Software</div>
          </div>
        </div>

        <h1 className="login-title">Sign in</h1>
        <p className="login-desc">PostgreSQL backed wholesale billing, centralized inventory &amp; audit control.</p>

        {error && (
          <div className="notice notice--danger" style={{ marginBottom: 14, padding: '8px 12px' }}>
            {error}
          </div>
        )}

        <form onSubmit={handleForm}>
          <div className="field">
            <label className="label" htmlFor="gp-user">Username</label>
            <input
              id="gp-user"
              type="text"
              className="input"
              placeholder="superadmin, admin, or operator"
              value={username}
              onChange={e => setUsername(e.target.value)}
              autoComplete="username"
              required
            />
          </div>

          <div className="field">
            <label className="label" htmlFor="gp-pass">Password</label>
            <div style={{ position: 'relative' }}>
              <input
                id="gp-pass"
                type={showPw ? 'text' : 'password'}
                className="input"
                placeholder="Enter password"
                style={{ paddingRight: 58 }}
                value={password}
                onChange={e => setPassword(e.target.value)}
                autoComplete="current-password"
                required
              />
              <button
                type="button"
                className="btn-link"
                onClick={() => setShowPw(v => !v)}
                style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--ink-3)' }}
              >
                {showPw ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          <button type="submit" className="btn btn-primary btn--full" style={{ marginTop: 6 }} disabled={loading}>
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>

        <div className="demo-strip">
          <div className="demo-strip-label">Quick Access</div>
          <div className="grid-3" style={{ gap: 6 }}>
            <button type="button" className="demo-btn" onClick={() => submit('superadmin', 'super123')} disabled={loading}>
              <div style={{ fontWeight: 600, fontSize: 12 }}>Super Admin</div>
              <div className="mono muted" style={{ fontSize: 10 }}>superadmin</div>
            </button>
            <button type="button" className="demo-btn" onClick={() => submit('admin', 'admin123')} disabled={loading}>
              <div style={{ fontWeight: 600, fontSize: 12 }}>Admin</div>
              <div className="mono muted" style={{ fontSize: 10 }}>admin</div>
            </button>
            <button type="button" className="demo-btn" onClick={() => submit('operator', 'operator123')} disabled={loading}>
              <div style={{ fontWeight: 600, fontSize: 12 }}>Operator</div>
              <div className="mono muted" style={{ fontSize: 10 }}>operator</div>
            </button>
          </div>
        </div>

        <div className="muted" style={{ textAlign: 'center', fontSize: 11, marginTop: 18 }}>
          Golden Pharma Wholesale Management Software
        </div>
      </div>
    </div>
  );
}
