import React from 'react';

export const EMPTY_PAY_DETAILS = {
  utr: '',
  bankName: '',
  chequeNo: '',
  chequeDate: ''
};

export const PAYMENT_MODE_OPTIONS = [
  { value: 'UPI', label: 'UPI' },
  { value: 'Cash', label: 'Cash' },
  { value: 'Bank', label: 'Bank Transfer' },
  { value: 'Cheque', label: 'Cheque' }
];

export default function PaymentModeDetails({ mode, details = EMPTY_PAY_DETAILS, onChange, compact = false }) {
  if (!mode || mode === 'Cash') return null;

  const d = details || EMPTY_PAY_DETAILS;
  const inputCls = compact ? 'input input--sm' : 'input';
  const patch = field => e => onChange({ ...d, [field]: e.target.value });

  if (mode === 'UPI') {
    return (
      <div style={{ marginTop: 8 }}>
        <label className="label">UTR / UPI Transaction ID (Optional)</label>
        <input
          type="text"
          className={`${inputCls} mono`}
          maxLength={60}
          placeholder="e.g. 434819204512"
          value={d.utr || ''}
          onChange={patch('utr')}
        />
      </div>
    );
  }

  if (mode === 'Bank') {
    return (
      <div className="grid-2" style={{ gap: 8, marginTop: 8 }}>
        <div>
          <label className="label">Transaction / UTR Ref (Optional)</label>
          <input
            type="text"
            className={`${inputCls} mono`}
            maxLength={60}
            placeholder="NEFT / RTGS / IMPS Ref"
            value={d.utr || ''}
            onChange={patch('utr')}
          />
        </div>
        <div>
          <label className="label">Bank / Account Name (Optional)</label>
          <input
            type="text"
            className={inputCls}
            maxLength={60}
            placeholder="e.g. SBI Current / HDFC"
            value={d.bankName || ''}
            onChange={patch('bankName')}
          />
        </div>
      </div>
    );
  }

  if (mode === 'Cheque') {
    return (
      <div className="grid-3" style={{ gap: 8, marginTop: 8 }}>
        <div>
          <label className="label">Cheque No. (Optional)</label>
          <input
            type="text"
            className={`${inputCls} mono`}
            maxLength={30}
            placeholder="e.g. 554421"
            value={d.chequeNo || ''}
            onChange={patch('chequeNo')}
          />
        </div>
        <div>
          <label className="label">Bank Name (Optional)</label>
          <input
            type="text"
            className={inputCls}
            maxLength={60}
            placeholder="e.g. HDFC Bank"
            value={d.bankName || ''}
            onChange={patch('bankName')}
          />
        </div>
        <div>
          <label className="label">Cheque Date (Optional)</label>
          <input
            type="date"
            className={inputCls}
            value={d.chequeDate || ''}
            onChange={patch('chequeDate')}
          />
        </div>
      </div>
    );
  }

  return null;
}
