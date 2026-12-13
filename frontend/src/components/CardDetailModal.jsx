import React, { useEffect } from 'react';
import { RedCloseButton } from './ActionIcons';

export default function CardDetailModal({
  open,
  title,
  subtitle = '',
  loading = false,
  onClose,
  footerAction = null,
  wide = true,
  children
}) {
  useEffect(() => {
    if (!open) return undefined;
    function onKey(e) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="backdrop backdrop--detail no-print"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`modal ${wide ? 'modal--wide' : ''}`}>
        <div className="modal-head">
          <div>
            <h3 className="panel-title">{title}</h3>
            {subtitle && <div className="cell-sub">{subtitle}</div>}
          </div>
          <RedCloseButton onClick={onClose} size="xs" />
        </div>

        <div className="modal-body stack-md" style={{ maxHeight: '72vh', overflowY: 'auto' }}>
          {loading ? (
            <div className="empty-cell">Loading details...</div>
          ) : (
            children
          )}
        </div>

        <div className="modal-foot">
          <RedCloseButton onClick={onClose} size="sm" />
          {footerAction && (
            <button type="button" className="btn btn-primary btn--sm" onClick={footerAction.onClick}>
              {footerAction.label}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
