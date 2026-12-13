// Shared Frontend Input Sanitizers & Field Validators (Golden Pharma)

export function sanitizePersonName(val) {
  return String(val || '').replace(/[^A-Za-z\s.'-]/g, '');
}

export function sanitizeBusinessName(val) {
  return String(val || '').replace(/[^A-Za-z\s.&'()/-]/g, '');
}

export function sanitizeDigits(val, maxLen = 10) {
  return String(val || '').replace(/\D/g, '').slice(0, maxLen);
}

export function sanitizeGstin(val) {
  return String(val || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 15);
}

export function sanitizeUsername(val) {
  return String(val || '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30);
}

export function blockNonNumericKey(e, { allowDecimal = false, allowNegative = false } = {}) {
  const blocked = ['e', 'E', '+'];
  if (!allowNegative) blocked.push('-');
  if (!allowDecimal) blocked.push('.');
  if (blocked.includes(e.key)) {
    e.preventDefault();
  }
}

export function validatePersonName(raw, label = 'Full name') {
  const s = String(raw || '').trim().replace(/\s+/g, ' ');
  if (s.length < 2 || s.length > 80) {
    return `${label} must be between 2 and 80 characters.`;
  }
  if (/\d/.test(s) || !/^[A-Za-z\s.'-]+$/.test(s)) {
    return `${label} cannot contain numbers or invalid symbols.`;
  }
  if ((s.match(/[A-Za-z]/g) || []).length < 2) {
    return `${label} must contain at least 2 letters.`;
  }
  return '';
}

export function validateBusinessName(raw, label = 'Name') {
  const s = String(raw || '').trim().replace(/\s+/g, ' ');
  if (s.length < 2 || s.length > 100) {
    return `${label} must be between 2 and 100 characters.`;
  }
  if (/\d/.test(s) || !/^[A-Za-z\s.&'()/-]+$/.test(s)) {
    return `${label} cannot contain numbers (letters only).`;
  }
  if ((s.match(/[A-Za-z]/g) || []).length < 2) {
    return `${label} must contain at least 2 letters.`;
  }
  return '';
}

export function validateMedicineName(raw) {
  const s = String(raw || '').trim().replace(/\s+/g, ' ');
  if (s.length < 2 || s.length > 120) {
    return 'Medicine name must be between 2 and 120 characters.';
  }
  if ((s.match(/[A-Za-z]/g) || []).length < 2) {
    return 'Medicine name must include letters (e.g. Dolo 650mg).';
  }
  return '';
}

export function validateMobile(raw) {
  const s = String(raw || '').trim();
  if (!/^\d{10}$/.test(s)) {
    return 'Mobile number must be exactly 10 digits (numbers only).';
  }
  if (/^(\d)\1{9}$/.test(s) && s === '0000000000') {
    return 'Please enter a valid 10-digit mobile number.';
  }
  return '';
}

export function validateGstin(raw) {
  const s = String(raw || '').trim().toUpperCase();
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(s)) {
    return 'GSTIN must be a valid 15-character code (e.g. 09AAECA1122K1Z1).';
  }
  return '';
}

export function validateHsn(raw) {
  const s = String(raw || '').trim();
  if (!/^\d{4,8}$/.test(s)) {
    return 'HSN code must be 4 to 8 digits (numbers only).';
  }
  return '';
}

export function validateUsername(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!/^[a-z][a-z0-9._-]{2,29}$/.test(s)) {
    return 'Username must be 3-30 chars, start with a letter, and use only a-z, 0-9, ., _, -.';
  }
  return '';
}
