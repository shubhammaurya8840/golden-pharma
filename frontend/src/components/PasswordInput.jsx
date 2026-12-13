import React, { useRef, useState } from 'react';

export default function PasswordInput({ value, onChange, className = 'input', ...rest }) {
  const [visible, setVisible] = useState(false);
  const inputRef = useRef(null);

  function toggleVisibility() {
    const el = inputRef.current;
    const isFocused = Boolean(el && document.activeElement === el);
    const start = el ? el.selectionStart : null;
    const end = el ? el.selectionEnd : null;

    setVisible(v => !v);

    if (el) {
      requestAnimationFrame(() => {
        if (isFocused) el.focus({ preventScroll: true });
        if (start !== null && end !== null) {
          try {
            el.setSelectionRange(start, end);
          } catch (_) {}
        }
      });
    }
  }

  return (
    <div className="pw-input-wrap">
      <input
        ref={inputRef}
        type={visible ? 'text' : 'password'}
        className={`${className} pw-input`}
        value={value}
        onChange={onChange}
        {...rest}
      />
      <button
        type="button"
        className="pw-eye-btn"
        tabIndex={-1}
        onMouseDown={e => e.preventDefault()}
        onClick={toggleVisibility}
        aria-label={visible ? 'Hide password' : 'Show password'}
        title={visible ? 'Hide password' : 'Show password'}
      >
        {visible ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
            <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
            <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
            <line x1="1" y1="1" x2="23" y2="23" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        )}
      </button>
    </div>
  );
}
