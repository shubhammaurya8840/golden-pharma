import React, { useState } from 'react';
import { USERS } from '../data/seedData';

export default function LoginView({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [error, setError] = useState('');

  function submit(u, p) {
    const clean = u.trim().toLowerCase();
    const match = USERS.find(x => x.username === clean && x.password === p);
    if (!match) {
      setError('Invalid credentials. Use admin / admin123 or operator / operator123.');
      return;
    }
    setError('');
    onLogin({ id: match.id, username: match.username, role: match.role, name: match.name, title: match.title });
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
            <div className="brand-sub">Wholesale &amp; Inventory Suite</div>
          </div>
        </div>

        <h1 className="login-title">Sign in</h1>
        <p className="login-desc">Wholesale billing, stock management &amp; party khata.</p>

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
              placeholder="admin or operator"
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

          <button type="submit" className="btn btn-primary btn--full" style={{ marginTop: 6 }}>
            Sign In
          </button>
        </form>

        <div className="demo-strip">
          <div className="demo-strip-label">Quick Demo Access</div>
          <div className="demo-grid">
            <button
              type="button"
              className="demo-btn"
              onClick={() => submit('admin', 'admin123')}
            >
              <div style={{ fontWeight: 600, fontSize: 12.5 }}>Admin</div>
              <div className="mono muted" style={{ fontSize: 11 }}>admin / admin123</div>
            </button>
            <button
              type="button"
              className="demo-btn"
              onClick={() => submit('operator', 'operator123')}
            >
              <div style={{ fontWeight: 600, fontSize: 12.5 }}>Operator</div>
              <div className="mono muted" style={{ fontSize: 11 }}>operator / operator123</div>
            </button>
          </div>
        </div>

        <div className="muted" style={{ textAlign: 'center', fontSize: 11, marginTop: 18 }}>
          Golden Pharma • Medical Wholesale
        </div>
      </div>
    </div>
  );
}
