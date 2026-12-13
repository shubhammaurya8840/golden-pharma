import React, { useEffect } from 'react';

export default function SweetAlertModal({ alert, onClose }) {
  useEffect(() => {
    if (!alert) return undefined;
    function onKey(e) {
      if (e.key === 'Escape' || e.key === 'Enter') {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [alert, onClose]);

  if (!alert) return null;
  const kind = alert.type === 'err' ? 'err' : alert.type === 'info' ? 'info' : 'ok';
  const heading = alert.title || (kind === 'err' ? 'Action Required' : kind === 'info' ? 'Notice' : 'Success');

  return (
    <div
      className="backdrop backdrop--sweet no-print"
      role="dialog"
      aria-modal="true"
      aria-live="assertive"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sweet-alert-card">
        <div className={`sweet-icon-ring sweet-icon-ring--${kind}`}>
          {kind === 'ok' ? (
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : kind === 'err' ? (
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          ) : (
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="16" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12.01" y2="8" />
            </svg>
          )}
        </div>

        <h3 className="sweet-title">{heading}</h3>
        <p className="sweet-msg">{alert.msg}</p>

        <button
          type="button"
          className={`btn ${kind === 'err' ? 'btn-close-danger' : 'btn-primary'} sweet-ok-btn`}
          onClick={onClose}
        >
          OK
        </button>
      </div>
    </div>
  );
}
