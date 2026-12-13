// Base-Unit Tablet Conversion, FEFO, Expiry & GST Helpers (Golden Pharma PRD v2.0)

export function getTodayStr() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  } catch (_) {
    const d = new Date(Date.now() + 330 * 60000);
    return d.toISOString().slice(0, 10);
  }
}

export function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export const TODAY = getTodayStr();
export const YESTERDAY = addDays(TODAY, -1);

export function daysUntil(dateStr) {
  if (!dateStr) return 0;
  const [y1, m1, d1] = getTodayStr().split('-').map(Number);
  const [y2, m2, d2] = dateStr.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function fmtINR(n) {
  const num = Number(n || 0);
  const sign = num < 0 ? '-' : '';
  return `${sign}₹${Math.abs(num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtDate(val) {
  if (!val) return '—';
  const s = String(val).trim();
  const iso = s.slice(0, 10);
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : s;
}

export function fmtStamp(val) {
  if (!val) return '—';
  const s = String(val).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]} ${m[4]}`;
  return fmtDate(s);
}

export function fmtAddedAgo(ts) {
  if (!ts) return '';
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - dt.getTime()) / 1000));
  if (diffSec < 120) return 'Just added';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} ${mins === 1 ? 'min' : 'mins'} ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'} ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} ${months === 1 ? 'month' : 'months'} ago`;
  const yrs = Math.floor(months / 12);
  return `${yrs} ${yrs === 1 ? 'yr' : 'yrs'} ago`;
}

export function getExpiryStatus(expDate) {
  const d = daysUntil(expDate);
  if (d < 0) return { code: 'EXPIRED', label: 'Expired', badge: 'badge--danger', days: d };
  if (d <= 60) return { code: 'NEAR', label: `Expiring (${d}d)`, badge: 'badge--warn', days: d };
  return { code: 'VALID', label: 'Valid', badge: 'badge--ok', days: d };
}

export function isDLExpired(dlExp) {
  return daysUntil(dlExp) < 0;
}

// PRD Formula:
// Total_Base_Tablets = (Sealed_Cartons * Strips_Per_Carton * Tabs_Per_Strip) + (Open_Strips * Tabs_Per_Strip) + Loose_Tablets
// where open_base_qty = (Open_Strips * Tabs_Per_Strip) + Loose_Tablets
export function tabsPerCarton(med) {
  return (Number(med.strips_per_box) || 1) * (Number(med.tabs_per_strip) || 1);
}

export function toBaseTablets(med, cartons = 0, strips = 0, tabs = 0) {
  const c = Math.max(0, Math.floor(Number(cartons) || 0));
  const s = Math.max(0, Math.floor(Number(strips) || 0));
  const t = Math.max(0, Math.floor(Number(tabs) || 0));
  const tps = Number(med.tabs_per_strip) || 1;
  return (c * tabsPerCarton(med)) + (s * tps) + t;
}

export function getBatchTotalBase(batch, med) {
  return (Math.max(0, Number(batch.sealed_cartons) || 0) * tabsPerCarton(med)) + Math.max(0, Number(batch.open_base_qty) || 0);
}

export function splitOpenBase(openBaseQty, tabsPerStrip) {
  const tps = Math.max(1, Number(tabsPerStrip) || 1);
  const total = Math.max(0, Math.floor(Number(openBaseQty) || 0));
  return {
    openStrips: Math.floor(total / tps),
    looseTabs: total % tps
  };
}

export function toStrips(totalBase, med) {
  const tps = Math.max(1, Number(med?.tabs_per_strip) || 1);
  return round2(Math.max(0, Number(totalBase) || 0) / tps);
}

export function formatStripQty(totalBase, med) {
  const tps = Math.max(1, Number(med?.tabs_per_strip) || 1);
  const spb = Math.max(1, Number(med?.strips_per_box) || 1);
  const totalStrips = round2(Math.max(0, Number(totalBase) || 0) / tps);
  const cartons = Math.floor(totalStrips / spb);
  const remStrips = round2(totalStrips - cartons * spb);
  if (cartons > 0 && remStrips > 0) return `${cartons} Ctn · ${remStrips} Str`;
  if (cartons > 0) return `${cartons} Ctn (${totalStrips} Str)`;
  return `${totalStrips} Str`;
}

export function formatBaseBreakdown(totalBase, med) {
  const tpc = tabsPerCarton(med);
  const tps = Math.max(1, Number(med.tabs_per_strip) || 1);
  let rem = Math.max(0, Math.floor(Number(totalBase) || 0));
  const cartons = Math.floor(rem / tpc);
  rem %= tpc;
  const strips = Math.floor(rem / tps);
  const tabs = rem % tps;
  const parts = [];
  if (cartons) parts.push(`${cartons} Ctn`);
  if (strips) parts.push(`${strips} Str`);
  if (tabs || parts.length === 0) parts.push(`${tabs} Tab`);
  return parts.join(' · ');
}

// Deduct exact base tablets from a batch: deducts from open_base_qty first, auto-unsealing sealed cartons if needed
export function deductBatchBaseTablets(batch, med, qtyBase) {
  const needed = Math.max(0, Math.floor(Number(qtyBase) || 0));
  const tpc = tabsPerCarton(med);
  let open = Math.max(0, Number(batch.open_base_qty) || 0);
  let sealed = Math.max(0, Number(batch.sealed_cartons) || 0);
  let autoUnsealed = 0;

  while (open < needed && sealed > 0) {
    sealed -= 1;
    open += tpc;
    autoUnsealed += 1;
  }

  if (open < needed) {
    throw new Error(`Insufficient stock in batch ${batch.batch_no}`);
  }

  return {
    sealed_cartons: sealed,
    open_base_qty: open - needed,
    autoUnsealed
  };
}

export function getFEFOBatch(batches, shopId, medId, excludeBatchIds = []) {
  return batches
    .filter(b =>
      b.shop_id === shopId &&
      b.medicine_id === medId &&
      !excludeBatchIds.includes(b.id) &&
      getExpiryStatus(b.expiry_date).code !== 'EXPIRED' &&
      ((b.sealed_cartons > 0) || (b.open_base_qty > 0))
    )
    .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date))[0] || null;
}

export function amountInWordsINR(amount) {
  const num = round2(Math.max(0, Number(amount) || 0));
  const whole = Math.floor(num);
  const paise = Math.round((num - whole) * 100);
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const two = n => (n === 0 ? '' : n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : ''));
  const convert = n => {
    if (n === 0) return 'Zero';
    let out = '';
    const cr = Math.floor(n / 10000000); n %= 10000000;
    const lk = Math.floor(n / 100000); n %= 100000;
    const th = Math.floor(n / 1000); n %= 1000;
    const hd = Math.floor(n / 100); const rem = n % 100;
    if (cr) out += convert(cr) + ' Crore ';
    if (lk) out += two(lk) + ' Lakh ';
    if (th) out += two(th) + ' Thousand ';
    if (hd) out += ones[hd] + ' Hundred ';
    if (rem) out += two(rem) + ' ';
    return out.trim();
  };

  let res = `Rupees ${convert(whole)}`;
  if (paise > 0) res += ` and ${two(paise)} Paise`;
  return res + ' Only';
}
