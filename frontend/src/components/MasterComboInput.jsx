import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RedCrossSvg } from './ActionIcons';

export default function MasterComboInput({
  value = '',
  onChange,
  options = [],
  onDeleteOption,
  placeholder = 'Select or type manually',
  inputClassName = '',
  name,
  required = false,
  maxLength = 60,
  inputMode,
  transformInput,
  suffix = '',
  numericCompare = false
}) {
  const wrapRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [filterActive, setFilterActive] = useState(false);
  const [deletingId, setDeletingId] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    function onDocClick(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false);
        setFilterActive(false);
      }
    }
    function onKey(e) {
      if (e.key === 'Escape') {
        setOpen(false);
        setFilterActive(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const rawText = String(value ?? '');
  const trimmed = rawText.trim();

  const exactExists = useMemo(() => {
    if (!trimmed) return true;
    if (numericCompare) {
      const n = Number(trimmed);
      return Number.isFinite(n) && options.some(o => Number(o.value) === n);
    }
    return options.some(o => String(o.value).trim().toLowerCase() === trimmed.toLowerCase());
  }, [options, trimmed, numericCompare]);

  const filtered = useMemo(() => {
    if (!filterActive || !trimmed) return options;
    const q = trimmed.toLowerCase();
    return options.filter(
      o => String(o.label).toLowerCase().includes(q) || String(o.value).toLowerCase().includes(q)
    );
  }, [options, filterActive, trimmed]);

  function handleInputChange(e) {
    const raw = e.target.value;
    const next = transformInput ? transformInput(raw) : raw;
    setFilterActive(true);
    setOpen(true);
    onChange(next);
  }

  function handleSelect(opt) {
    onChange(opt.value);
    setFilterActive(false);
    setOpen(false);
  }

  async function handleDelete(e, opt) {
    e.preventDefault();
    e.stopPropagation();
    if (!onDeleteOption || deletingId) return;
    setDeletingId(opt.id);
    try {
      await onDeleteOption(opt);
    } finally {
      setDeletingId('');
    }
  }

  return (
    <div ref={wrapRef} className={`master-combo ${open ? 'is-open' : ''}`}>
      <div className="master-combo-control">
        <input
          type="text"
          name={name}
          required={required}
          maxLength={maxLength}
          inputMode={inputMode}
          autoComplete="off"
          placeholder={placeholder}
          className={`input master-combo-input ${suffix ? 'has-suffix' : ''} ${inputClassName}`.trim()}
          value={rawText}
          onFocus={() => {
            setFilterActive(false);
            setOpen(true);
          }}
          onChange={handleInputChange}
        />
        {suffix && <span className="master-combo-suffix">{suffix}</span>}
        <button
          type="button"
          className="master-combo-arrow"
          tabIndex={-1}
          aria-label="Toggle options"
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            setFilterActive(false);
            setOpen(prev => !prev);
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
      </div>

      {open && (
        <div className="master-combo-menu" role="listbox">
          {filtered.length === 0 ? (
            <div className="master-combo-empty">
              {trimmed
                ? `"${trimmed}" will auto-save on submit`
                : 'No entries — type manually to add'}
            </div>
          ) : (
            filtered.map(opt => {
              const isSelected = numericCompare
                ? Number(opt.value) === Number(trimmed) && trimmed !== ''
                : String(opt.value).trim().toLowerCase() === trimmed.toLowerCase();
              return (
                <div
                  key={opt.id}
                  role="option"
                  aria-selected={isSelected}
                  className={`master-combo-item ${isSelected ? 'is-selected' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => handleSelect(opt)}
                >
                  <span className="master-combo-item-label">{opt.label}</span>
                  {onDeleteOption && (
                    <button
                      type="button"
                      className="master-opt-del"
                      title={`Delete ${opt.label}`}
                      aria-label={`Delete ${opt.label}`}
                      disabled={deletingId === opt.id}
                      onMouseDown={e => e.preventDefault()}
                      onClick={e => handleDelete(e, opt)}
                    >
                      <RedCrossSvg size={11} />
                    </button>
                  )}
                </div>
              );
            })
          )}
          {!exactExists && trimmed && filtered.length > 0 && (
            <div className="master-combo-new-hint" onMouseDown={e => e.preventDefault()} onClick={() => setOpen(false)}>
              + Use &quot;{trimmed}&quot; (auto-saves)
            </div>
          )}
        </div>
      )}
    </div>
  );
}
