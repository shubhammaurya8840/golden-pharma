import React from 'react';

export function RedCrossSvg({ size = 13 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

export function CrossDeleteButton({ onClick, title = 'Remove line', disabled = false }) {
  return (
    <button
      type="button"
      className="btn btn-cross-danger"
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-label={title}
    >
      <RedCrossSvg size={13} />
    </button>
  );
}

export function RedCloseButton({ onClick, label = 'Close', size = 'xs', className = '' }) {
  return (
    <button
      type="button"
      className={`btn btn-close-danger btn--${size} ${className}`.trim()}
      onClick={onClick}
      aria-label={label}
    >
      <RedCrossSvg size={size === 'xs' ? 11 : 12} />
      <span>{label}</span>
    </button>
  );
}
