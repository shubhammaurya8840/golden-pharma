import React, { useRef, useState } from 'react';
import { getTodayStr, addDays, daysUntil, fmtDate, fmtINR, round2 } from '../utils/pharmaMath';
import { hasPerm } from '../utils/permissions';
import { blockNonNumericKey } from '../utils/validation';
import PaginationBar, { usePagination } from './PaginationBar';
import PaymentModeDetails, { EMPTY_PAY_DETAILS, PAYMENT_MODE_OPTIONS } from './PaymentModeDetails';
import { CrossDeleteButton, RedCloseButton } from './ActionIcons';

export default function PurchasePage({
  db,
  activeShop,
  user,
  lastAddedSupplierId = '',
  partiesEpoch = 0,
  onSavePurchase,
  onReceivePendingPO,
  onAddMedicinesBatch,
  onQueryChange,
  onOpenAddSupplier,
  onOpenAddMedicine,
  onOpenDoc,
  onToast
}) {
  const canCreatePurchase = user.role !== 'SUPERADMIN' && hasPerm(user, 'create_purchase');

  const suppliers = db.parties.filter(p => p.type === 'Supplier');
  const pendingPOs = db.pending_pos.filter(po => po.shop_id === activeShop.shop_id && po.status === 'PENDING');
  const shopPurchases = db.purchases.filter(p => p.shop_id === activeShop.shop_id);
  const today = getTodayStr();

  const [subTab, setSubTab] = useState(canCreatePurchase ? 'entry' : 'history'); // 'entry' | 'pending' | 'history'
  const [histSearch, setHistSearch] = useState('');
  const [supplierId, setSupplierId] = useState(suppliers[0]?.id || '');
  const [supInvNo, setSupInvNo] = useState(`GP-IN-${today.slice(2, 7).replace('-', '')}-01`);
  const [invDate, setInvDate] = useState(today);
  const [paidNow, setPaidNow] = useState('');
  const [payMode, setPayMode] = useState('Bank');
  const [payDetails, setPayDetails] = useState(EMPTY_PAY_DETAILS);

  React.useEffect(() => {
    if (partiesEpoch > 0 && lastAddedSupplierId && suppliers.some(s => s.id === lastAddedSupplierId)) {
      setSupplierId(lastAddedSupplierId);
    } else if ((!supplierId || !suppliers.some(s => s.id === supplierId)) && suppliers[0]?.id) {
      setSupplierId(suppliers[0].id);
    }
  }, [partiesEpoch, lastAddedSupplierId, suppliers]);
  const [showCsvModal, setShowCsvModal] = useState(false);
  const [csvText, setCsvText] = useState(
    'Dolo 650mg Tablet,DL-2612,' + addDays(today, 420) + ',100,80,8,20.50,12\nAzithral 500mg Tablet,AZ-2612,' + addDays(today, 400) + ',50,50,5,82.00,12'
  );

  const searchTimerRef = useRef(null);
  const srvMode = Boolean(onQueryChange && db.pagination?.purchases);
  const histQ = histSearch.trim().toLowerCase();
  const filteredPurchases = srvMode
    ? shopPurchases
    : shopPurchases.filter(p =>
        !histQ ||
        p.id.toLowerCase().includes(histQ) ||
        p.supplier_inv_no.toLowerCase().includes(histQ) ||
        p.supplier_name.toLowerCase().includes(histQ) ||
        p.items.some(it => it.medicine_name.toLowerCase().includes(histQ) || it.batch_no.toLowerCase().includes(histQ))
      );
  const clientPurPg = usePagination(filteredPurchases, 10);
  const purPg = srvMode
    ? {
        page: db.pagination.purchases.page,
        totalPages: db.pagination.purchases.totalPages,
        totalItems: db.pagination.purchases.totalItems,
        pageSize: db.pagination.purchases.limit,
        pageItems: filteredPurchases,
        setPage: p => onQueryChange({ search: histSearch, page: p, limit: db.pagination.purchases.limit })
      }
    : clientPurPg;
  const poPg = usePagination(pendingPOs, 10);

  function handleHistSearch(val) {
    setHistSearch(val);
    if (!onQueryChange) {
      clientPurPg.setPage(1);
      return;
    }
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      onQueryChange({ search: val, page: 1, limit: 10 });
    }, 250);
  }

  const [rows, setRows] = useState([]);

  const sup = suppliers.find(s => s.id === supplierId) || suppliers[0];
  const isIGST = sup ? sup.stateCode !== activeShop.stateCode : false;

  let subtotal = 0;
  let totalGst = 0;
  const computedRows = rows.map((r, idx) => {
    const med = db.medicines.find(m => m.id === r.medicine_id);
    const rec = Math.max(0, Number(r.received_strips) || 0);
    const ord = Math.max(rec, Number(r.ordered_strips) || 0);
    const free = Math.max(0, Number(r.free_strips) || 0);
    const rate = Math.max(0, Number(r.rate_per_strip) || 0);
    const disc = Math.min(100, Math.max(0, Number(r.disc_pct) || 0));
    const gst = Math.max(0, Number(r.gst_rate) || 0);
    const taxable = round2(rec * rate * (1 - disc / 100));
    const gstAmt = round2(taxable * (gst / 100));
    const amount = round2(taxable + gstAmt);
    const shortQty = Math.max(0, ord - rec);
    subtotal = round2(subtotal + taxable);
    totalGst = round2(totalGst + gstAmt);
    return { ...r, idx, med, ord, rec, free, rate, disc, gst, shortQty, taxable, gstAmt, amount };
  });

  const totalBill = round2(subtotal + totalGst);
  const payableAdded = round2(totalBill - Math.min(totalBill, Math.max(0, Number(paidNow) || 0)));

  function updateRow(idx, patch) {
    setRows(prev => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  function addEmptyRow() {
    const m = db.medicines[0];
    if (!m) return;
    setRows(prev => [
      ...prev,
      {
        medicine_id: m.id,
        batch_no: '',
        expiry_date: addDays(today, 365),
        ordered_strips: 50,
        received_strips: 50,
        free_strips: '',
        rate_per_strip: round2(m.ptr_per_strip * 0.85),
        disc_pct: 0,
        gst_rate: m.gst_rate
      }
    ]);
  }

  function handleCsvFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      if (typeof ev.target?.result === 'string') setCsvText(ev.target.result);
    };
    reader.readAsText(file);
    e.target.value = '';
  }

  function normalizeCsvDate(raw) {
    const s = (raw || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (m) {
      return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    }
    return addDays(today, 365);
  }

  function parseCsvLine(line) {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === ',' && !inQuotes) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    out.push(cur.trim());
    return out;
  }

  async function importCsvRows() {
    const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const parsed = [];
    const newMedsToCreate = [];
    const pool = [...db.medicines];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const parts = parseCsvLine(line);
      if (parts.length < 2) continue;
      if (i === 0 && (parts[0].toLowerCase().includes('medicine') || parts[0].toLowerCase() === 'name')) continue;

      const [medNameRaw, batchNoRaw, expRaw, ordStr, recStr, freeStr, rateStr, gstStr] = parts;
      const medName = (medNameRaw || '').trim();
      if (!medName) continue;

      const rateVal = Math.max(0, Number(rateStr) || 50);
      const gstVal = Number(gstStr) >= 0 && gstStr !== '' ? Number(gstStr) : 12;

      const cleanMedName = medName.replace(/\s+/g, ' ').toLowerCase();
      let med = pool.find(
        m => m.name.replace(/\s+/g, ' ').toLowerCase() === cleanMedName ||
          (m.barcode && m.barcode.toLowerCase() === cleanMedName)
      );

      if (!med) {
        const newId = `MED-${Date.now().toString(36).slice(-4)}-${newMedsToCreate.length + 1}`;
        med = {
          id: newId,
          name: medName,
          brand: 'CSV Import',
          base_unit: 'Tablet',
          tabs_per_strip: 10,
          strips_per_box: 10,
          rack_id: 'RACK-NEW',
          hsn: '30049099',
          gst_rate: gstVal,
          barcode: `GP-${Math.floor(1000 + Math.random() * 9000)}`,
          mrp_per_strip: round2(rateVal * 1.45),
          ptr_per_strip: round2(rateVal * 1.20),
          min_base_qty: 200
        };
        pool.push(med);
        newMedsToCreate.push(med);
      }

      const recVal = Math.max(0, Number(recStr) || 0);
      const ordVal = Math.max(recVal, Number(ordStr) || recVal);

      parsed.push({
        medicine_id: med.id,
        batch_no: (batchNoRaw || `B-${Date.now().toString().slice(-4)}`).toUpperCase(),
        expiry_date: normalizeCsvDate(expRaw),
        ordered_strips: ordVal,
        received_strips: recVal,
        free_strips: Math.max(0, Number(freeStr) || 0),
        rate_per_strip: rateVal,
        disc_pct: 0,
        gst_rate: gstVal
      });
    }

    if (parsed.length === 0) {
      return onToast('Could not parse any rows. Format: MedicineName, BatchNo, Expiry(YYYY-MM-DD), Ordered, Received, Free, Rate, GST%', 'err');
    }

    if (newMedsToCreate.length > 0 && onAddMedicinesBatch) {
      await onAddMedicinesBatch(newMedsToCreate);
    }

    setRows(parsed);
    setShowCsvModal(false);
    onToast(
      newMedsToCreate.length > 0
        ? `Imported ${parsed.length} row(s) and added ${newMedsToCreate.length} new medicine(s) to Master.`
        : `Imported ${parsed.length} row(s) from CSV.`,
      'ok'
    );
  }

  function downloadCsvTemplate() {
    const sample = 'MedicineName,BatchNo,ExpiryDate,OrderedStrips,ReceivedStrips,FreeStrips,RatePerStrip,GST%\n' +
      `Dolo 650mg Tablet,DL-2612,${addDays(today, 420)},100,80,8,20.50,12\n` +
      `Pan-D Capsule,PD-2612,${addDays(today, 390)},40,40,4,126.00,12\n`;
    const blob = new Blob([sample], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'golden_pharma_purchase_template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleSave() {
    if (!sup) return onToast('Select a supplier.', 'err');
    if (!supInvNo.trim()) return onToast('Enter Supplier Invoice Number.', 'err');
    if (computedRows.length === 0) return onToast('Add at least one medicine row.', 'err');
    if (Number(paidNow) > totalBill || Number(paidNow) < 0) return onToast('Paid Now cannot exceed Total Bill.', 'err');

    for (const r of computedRows) {
      if (!r.med) return onToast('Invalid medicine row.', 'err');
      if (!r.batch_no.trim()) return onToast(`Enter Batch No for ${r.med.name}.`, 'err');
      if (!r.expiry_date || daysUntil(r.expiry_date) < 0) {
        return onToast(`Batch ${r.batch_no} for ${r.med.name} has invalid or expired date.`, 'err');
      }
      if (r.rec + r.free <= 0) return onToast(`Received or Free strips must be > 0 for ${r.med.name}.`, 'err');
    }

    onSavePurchase({
      shop_id: activeShop.shop_id,
      supplier_id: sup.id,
      supplier_name: sup.name,
      supplier_inv_no: supInvNo.trim(),
      date: invDate,
      gst_type: isIGST ? 'IGST' : 'CGST+SGST',
      subtotal,
      total_gst: totalGst,
      total: totalBill,
      paid: round2(Math.min(totalBill, Math.max(0, Number(paidNow) || 0))),
      payMode,
      payDetails: payMode === 'Cash' ? null : payDetails,
      items: computedRows
    });

    setRows([]);
    setPaidNow('');
    setPayDetails(EMPTY_PAY_DETAILS);
  }

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div className="seg-group">
          <button type="button" className={`seg-btn ${subTab === 'entry' ? 'active' : ''}`} onClick={() => setSubTab('entry')}>
            Purchase Inward
          </button>
          <button type="button" className={`seg-btn ${subTab === 'pending' ? 'active' : ''}`} onClick={() => setSubTab('pending')}>
            Pending POs ({pendingPOs.length})
          </button>
          <button type="button" className={`seg-btn ${subTab === 'history' ? 'active' : ''}`} onClick={() => setSubTab('history')}>
            Purchase History ({purPg.totalItems})
          </button>
        </div>

        {subTab === 'entry' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-glass btn--sm" disabled={!canCreatePurchase} onClick={() => setShowCsvModal(true)}>
              Import CSV / Excel
            </button>
            <button type="button" className="btn btn-glass btn--sm" disabled={!canCreatePurchase} onClick={onOpenAddSupplier}>
              + New Supplier
            </button>
            <button type="button" className="btn btn-glass btn--sm" disabled={!canCreatePurchase} onClick={onOpenAddMedicine}>
              + New Medicine
            </button>
          </div>
        )}
      </div>

      {subTab === 'history' ? (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Purchase History — Full Medicine Details</h2>
            <input
              type="text"
              className="input input--sm"
              style={{ maxWidth: 260 }}
              placeholder="Search bill #, supplier, medicine..."
              value={histSearch}
              onChange={e => handleHistSearch(e.target.value)}
            />
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Purchase #</th>
                  <th>Supplier</th>
                  <th>Medicines</th>
                  <th className="num">Total</th>
                  <th className="num">Due</th>
                  <th className="num">View</th>
                </tr>
              </thead>
              <tbody>
                {purPg.pageItems.length === 0 ? (
                  <tr><td colSpan={6} className="empty-cell">No matching purchase bills found.</td></tr>
                ) : (
                  purPg.pageItems.map(p => (
                    <tr key={p.id}>
                      <td data-label="Purchase #">
                        <div className="mono cell-title">{p.id}</div>
                        <div className="cell-sub date-nowrap">{fmtDate(p.date)}</div>
                      </td>
                      <td data-label="Supplier">
                        <div className="cell-title">{p.supplier_name}</div>
                        <div className="cell-sub mono">Inv: {p.supplier_inv_no}</div>
                      </td>
                      <td data-label="Medicines">
                        {p.items.map((it, i) => (
                          <div key={i} style={{ fontSize: 12 }}>
                            <strong>{it.medicine_name}</strong>{' '}
                            <span className="mono secondary">({it.received_strips}+{it.free_strips || 0}F Str · {it.batch_no})</span>
                          </div>
                        ))}
                      </td>
                      <td data-label="Total" className="num cell-title">{fmtINR(p.total)}</td>
                      <td data-label="Due" className="num text-warn" style={{ fontWeight: 600 }}>{fmtINR(round2(p.total - (p.paid || 0)))}</td>
                      <td data-label="Voucher" className="num">
                        <button type="button" className="btn btn-tint btn--xs" onClick={() => onOpenDoc({ ...p, docType: 'PURCHASE' })}>
                          View
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '0 14px 12px' }}>
            <PaginationBar
              page={purPg.page}
              totalPages={purPg.totalPages}
              totalItems={purPg.totalItems}
              pageSize={purPg.pageSize}
              onPageChange={purPg.setPage}
            />
          </div>
        </div>
      ) : subTab === 'pending' ? (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Pending Purchase Orders — Short Supply ({activeShop.shortName})</h2>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>PO # / Ref</th>
                  <th>Supplier</th>
                  <th>Medicine &amp; Batch</th>
                  <th className="num">Ordered</th>
                  <th className="num">Received</th>
                  <th className="num">Pending</th>
                  <th className="num">Action</th>
                </tr>
              </thead>
              <tbody>
                {poPg.pageItems.length === 0 ? (
                  <tr><td colSpan={7} className="empty-cell">No pending short-supplied purchase orders.</td></tr>
                ) : (
                  poPg.pageItems.map(po => (
                    <tr key={po.id}>
                      <td data-label="PO #" className="mono cell-title">{po.id}<div className="cell-sub">{po.purchase_id}</div></td>
                      <td data-label="Supplier" className="cell-title">{po.supplier_name}</td>
                      <td data-label="Medicine">
                        <div className="cell-title">{po.medicine_name}</div>
                        <div className="cell-sub mono date-nowrap">Batch {po.batch_no} · Exp {fmtDate(po.expiry_date)}</div>
                      </td>
                      <td data-label="Ordered" className="num">{po.ordered_strips} Str</td>
                      <td data-label="Received" className="num">{po.received_strips} Str</td>
                      <td data-label="Pending" className="num text-warn" style={{ fontWeight: 700 }}>{po.pending_strips} Str</td>
                      <td data-label="Action" className="num">
                        <button
                          type="button"
                          className="btn btn-tint btn--xs"
                          disabled={!canCreatePurchase}
                          onClick={() => onReceivePendingPO(po.id)}
                        >
                          Receive ({po.pending_strips} Str)
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '0 14px 12px' }}>
            <PaginationBar
              page={poPg.page}
              totalPages={poPg.totalPages}
              totalItems={poPg.totalItems}
              pageSize={poPg.pageSize}
              onPageChange={poPg.setPage}
            />
          </div>
        </div>
      ) : (
        <div className="glass-panel panel-pad stack-md">
          <div className="grid-3">
            <div>
              <label className="label">Supplier</label>
              <select className="select" value={supplierId} onChange={e => setSupplierId(e.target.value)}>
                {suppliers.map(s => (
                  <option key={s.id} value={s.id}>{s.name} — {s.state}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="label">Supplier Invoice No.</label>
              <input type="text" className="input mono" value={supInvNo} onChange={e => setSupInvNo(e.target.value)} />
            </div>
            <div>
              <label className="label">Invoice Date</label>
              <input type="date" className="input" value={invDate} onChange={e => setInvDate(e.target.value)} />
            </div>
          </div>

          {sup && (
            <div className="glass-well" style={{ padding: '9px 14px', fontSize: 12, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <span>GSTIN: <strong className="mono">{sup.gstin}</strong> <span className={`badge ${isIGST ? 'badge--warn' : 'badge--accent'}`}>{isIGST ? 'IGST' : 'CGST+SGST'}</span></span>
              <span>DL: <strong className="mono">{sup.dlNo}</strong></span>
              <span>Current Payable: <strong className="text-warn">{fmtINR(sup.currentBalance)}</strong></span>
            </div>
          )}

          {/* Desktop Entry Table */}
          <div className="table-well desktop-only">
            <table className="tbl tbl--entry">
              <thead>
                <tr>
                  <th style={{ minWidth: 175 }}>Medicine</th>
                  <th style={{ minWidth: 112 }}>Batch No</th>
                  <th style={{ minWidth: 132 }}>Expiry</th>
                  <th className="num" style={{ width: 72 }}>Ord Str</th>
                  <th className="num" style={{ width: 72 }}>Rec Str</th>
                  <th className="num" style={{ width: 72 }}>Free Str</th>
                  <th className="num" style={{ width: 92 }}>Rate/Str</th>
                  <th className="num" style={{ minWidth: 92 }}>Amount</th>
                  <th style={{ width: 46 }}></th>
                </tr>
              </thead>
              <tbody>
                {computedRows.length === 0 ? (
                  <tr><td colSpan={9} className="empty-cell">Click "+ Add Medicine Row" below or Import CSV to enter purchase items.</td></tr>
                ) : (
                  computedRows.map(r => (
                    <tr key={r.idx}>
                      <td>
                        <select
                          className="select select--sm med-sel"
                          value={r.medicine_id}
                          onChange={e => {
                            const m = db.medicines.find(x => x.id === e.target.value);
                            updateRow(r.idx, {
                              medicine_id: e.target.value,
                              gst_rate: m?.gst_rate || 12,
                              rate_per_strip: round2((m?.ptr_per_strip || 50) * 0.85)
                            });
                          }}
                        >
                          {db.medicines.map(m => (
                            <option key={m.id} value={m.id}>{m.name} ({m.strips_per_box}S/Ctn)</option>
                          ))}
                        </select>
                        {r.shortQty > 0 && (
                          <div style={{ fontSize: 11, fontWeight: 600, marginTop: 2 }} className="text-warn">
                            Short {r.shortQty} Str → Pending PO
                          </div>
                        )}
                      </td>
                      <td><input type="text" className="input input--sm mono" style={{ minWidth: 100 }} value={r.batch_no} onChange={e => updateRow(r.idx, { batch_no: e.target.value })} /></td>
                      <td><input type="date" className="input input--sm" style={{ minWidth: 128 }} value={r.expiry_date} onChange={e => updateRow(r.idx, { expiry_date: e.target.value })} /></td>
                      <td><input type="number" min="0" placeholder="0" className="input input--sm num num-in" value={r.ordered_strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateRow(r.idx, { ordered_strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} /></td>
                      <td><input type="number" min="0" placeholder="0" className="input input--sm num num-in" value={r.received_strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateRow(r.idx, { received_strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} /></td>
                      <td><input type="number" min="0" placeholder="0" className="input input--sm num num-in text-accent" value={r.free_strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateRow(r.idx, { free_strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} /></td>
                      <td><input type="number" min="0" step="0.5" placeholder="0" className="input input--sm num rate-in" value={r.rate_per_strip} onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })} onChange={e => updateRow(r.idx, { rate_per_strip: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} /></td>
                      <td className="num cell-title">
                        {fmtINR(r.amount)}
                        <div className="cell-sub">GST {r.gst}%</div>
                      </td>
                      <td className="num">
                        <CrossDeleteButton onClick={() => setRows(prev => prev.filter((_, i) => i !== r.idx))} title="Remove medicine row" />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Mobile Purchase Cards */}
          <div className="mobile-only">
            {computedRows.length === 0 ? (
              <div className="glass-well empty-cell" style={{ fontSize: 12.5 }}>Add rows manually or import via CSV.</div>
            ) : (
              <div className="line-cards">
                {computedRows.map(r => (
                  <div key={`mp-${r.idx}`} className="line-card">
                    <div className="line-card-head">
                      <select
                        className="select select--sm"
                        style={{ flex: 1 }}
                        value={r.medicine_id}
                        onChange={e => {
                          const m = db.medicines.find(x => x.id === e.target.value);
                          updateRow(r.idx, {
                            medicine_id: e.target.value,
                            gst_rate: m?.gst_rate || 12,
                            rate_per_strip: round2((m?.ptr_per_strip || 50) * 0.85)
                          });
                        }}
                      >
                        {db.medicines.map(m => (
                          <option key={m.id} value={m.id}>{m.name} ({m.strips_per_box}S/Ctn)</option>
                        ))}
                      </select>
                      <CrossDeleteButton onClick={() => setRows(prev => prev.filter((_, i) => i !== r.idx))} title="Remove medicine row" />
                    </div>
                    <div className="grid-pair">
                      <div>
                        <label className="label">Batch No</label>
                        <input type="text" className="input input--sm mono" value={r.batch_no} onChange={e => updateRow(r.idx, { batch_no: e.target.value })} />
                      </div>
                      <div>
                        <label className="label">Expiry Date</label>
                        <input type="date" className="input input--sm" value={r.expiry_date} onChange={e => updateRow(r.idx, { expiry_date: e.target.value })} />
                      </div>
                    </div>
                    <div className="grid-qty-3">
                      <div>
                        <label className="label">Ord Str</label>
                        <input type="number" min="0" placeholder="0" className="input input--sm num" value={r.ordered_strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateRow(r.idx, { ordered_strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} />
                      </div>
                      <div>
                        <label className="label">Rec Str</label>
                        <input type="number" min="0" placeholder="0" className="input input--sm num" value={r.received_strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateRow(r.idx, { received_strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} />
                      </div>
                      <div>
                        <label className="label">Free Str</label>
                        <input type="number" min="0" placeholder="0" className="input input--sm num text-accent" value={r.free_strips} onKeyDown={e => blockNonNumericKey(e)} onChange={e => updateRow(r.idx, { free_strips: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} />
                      </div>
                    </div>
                    <div>
                      <label className="label">Rate / Strip (₹) · GST {r.gst}%</label>
                      <input type="number" min="0" step="0.5" placeholder="0" className="input input--sm num" value={r.rate_per_strip} onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })} onChange={e => updateRow(r.idx, { rate_per_strip: e.target.value === '' ? '' : Math.max(0, Number(e.target.value) || 0) })} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 6, borderTop: '1px solid var(--line-subtle)' }}>
                      <span className="cell-sub text-warn">{r.shortQty > 0 ? `Short ${r.shortQty} Str → Pending PO` : 'Full supply'}</span>
                      <strong>{fmtINR(r.amount)}</strong>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <button type="button" className="btn btn-tint btn--sm" onClick={addEmptyRow}>+ Add More Medicine</button>
          </div>

          <div className="toolbar" style={{ paddingTop: 12, borderTop: '1px solid var(--line-subtle)', alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 320px' }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ width: 160 }}>
                  <label className="label">Paid Now (₹)</label>
                  <input type="number" min="0" step="0.01" placeholder="0" className="input num" value={paidNow} onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })} onChange={e => setPaidNow(e.target.value)} />
                </div>
                <div style={{ width: 170 }}>
                  <label className="label">Mode</label>
                  <select
                    className="select"
                    value={payMode}
                    onChange={e => {
                      setPayMode(e.target.value);
                      setPayDetails(EMPTY_PAY_DETAILS);
                    }}
                  >
                    {PAYMENT_MODE_OPTIONS.map(m => (
                      <option key={m.value} value={m.value}>{m.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <PaymentModeDetails mode={payMode} details={payDetails} onChange={setPayDetails} />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginLeft: 'auto', flexWrap: 'wrap' }}>
              <div style={{ textAlign: 'right', fontSize: 12.5 }}>
                <div className="secondary">Taxable {fmtINR(subtotal)} · {isIGST ? 'IGST' : 'CGST+SGST'} {fmtINR(totalGst)}</div>
                <div>Total Bill: <strong>{fmtINR(totalBill)}</strong> · Payable: <strong className="text-warn">{fmtINR(payableAdded)}</strong></div>
              </div>
              <button type="button" className="btn btn-primary" disabled={!canCreatePurchase} onClick={handleSave}>
                {canCreatePurchase ? 'Save Purchase Inward' : 'Save Disabled (View Only)'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {showCsvModal && (
        <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) setShowCsvModal(false); }}>
          <div className="modal">
            <div className="modal-head">
              <h3 className="panel-title">Bulk Purchase CSV / Excel Import</h3>
              <RedCloseButton onClick={() => setShowCsvModal(false)} size="xs" />
            </div>
            <div className="modal-body stack-md">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="secondary" style={{ fontSize: 12 }}>
                  Columns: <span className="mono">Medicine, Batch, Expiry(YYYY-MM-DD or DD-MM-YYYY), OrderedStr, ReceivedStr, FreeStr, Rate/Str, GST%</span>. New medicines not in Master are auto-added.
                </span>
                <button type="button" className="btn btn-glass btn--xs" onClick={downloadCsvTemplate}>Download Sample CSV</button>
              </div>
              <input type="file" accept=".csv,.txt" onChange={handleCsvFile} />
              <textarea className="textarea mono" rows={6} value={csvText} onChange={e => setCsvText(e.target.value)} />
            </div>
            <div className="modal-foot">
              <button type="button" className="btn btn-primary" onClick={importCsvRows}>Load Rows into Purchase</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
