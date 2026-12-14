import React from 'react';
import { createRoot } from 'react-dom/client';
import './styles/liquidGlass.css';
import App from './App';

// Global numeric input UX fix: whenever an <input type="number"> holds "0",
// highlight it on focus/click and overwrite "0" on first digit typed instead of inserting to the left ("50").
if (typeof document !== 'undefined') {
  const nativeValueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

  const selectZero = el => {
    if (el && el.tagName === 'INPUT' && el.type === 'number' && !el.readOnly && !el.disabled && el.value === '0') {
      requestAnimationFrame(() => {
        try {
          if (document.activeElement === el && el.value === '0') el.select();
        } catch (_) {}
      });
    }
  };

  document.addEventListener('focusin', e => selectZero(e.target));
  document.addEventListener('mouseup', e => selectZero(e.target));

  document.addEventListener(
    'keydown',
    e => {
      const el = e.target;
      if (
        el &&
        el.tagName === 'INPUT' &&
        el.type === 'number' &&
        !el.readOnly &&
        !el.disabled &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        /^[0-9]$/.test(e.key) &&
        el.value === '0'
      ) {
        e.preventDefault();
        if (nativeValueSetter) {
          nativeValueSetter.call(el, e.key);
        } else {
          el.value = e.key;
        }
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    },
    true
  );
}

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="login-page">
          <div className="login-box" style={{ maxWidth: 460 }}>
            <h2 className="panel-title">Something went wrong</h2>
            <p className="muted" style={{ marginTop: 8, fontSize: 13 }}>
              {this.state.error?.message || 'Unexpected application error.'}
            </p>
            <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  try {
                    localStorage.removeItem('golden_pharma_db_v2');
                    localStorage.removeItem('golden_pharma_session_v2');
                  } catch (_) {}
                  window.location.reload();
                }}
              >
                Reset Data &amp; Reload
              </button>
              <button type="button" className="btn btn-glass" onClick={() => window.location.reload()}>
                Retry
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>
);
