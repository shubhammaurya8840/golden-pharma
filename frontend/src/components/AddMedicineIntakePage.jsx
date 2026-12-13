import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../utils/api';
import { addDays, fmtDate, fmtINR, getTodayStr, round2 } from '../utils/pharmaMath';
import {
  blockNonNumericKey,
  sanitizeBusinessName,
  sanitizeDigits,
  validateBusinessName,
  validateHsn,
  validateMedicineName
} from '../utils/validation';

function createEmptyRow(today, defaults = {}) {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    brand: '',
    category: defaults.category || 'General Medicine',
    base_unit: 'Tablet',
    tabs_per_strip: 10,
    strips_per_box: 10,
    rack_id: defaults.rack_id || 'RACK-A01',
    hsn: '30049099',
    hsnHint: '',
    gst_rate: 12,
    mrp_per_strip: 100,
    ptr_per_strip: 75,
    purchase_rate_per_strip: 60,
    purchaseRateEdited: false,
    cartons: 1,
    strips: 0,
    expiry_date: addDays(today, 365),
    min_strips: 30,
    addingNewCategory: false,
    newCategoryDraft: '',
    addingNewRack: false,
    newRackDraft: ''
  };
}

export default function AddMedicineIntakePage({
  db,
  mastersEpoch = 0,
  lastAddedSupplierId = '',
  onBack,
  onOpenAddSupplier,
  onCompleted,
  onToast
}) {
  const today = getTodayStr();
  const [masters, setMasters] = useState({
    categories: db.categories || [],
    racks: [{ id: 'RCK-A01', code: 'RACK-A01', label: 'RACK-A01' }],
    gstSlabs: [
      { rate: 0, label: '0% (Exempt)' },
      { rate: 5, label: '5% (Essential)' },
      { rate: 12, label: '12% (Standard)' },
      { rate: 18, label: '18% (OTC / Supplements)' },
      { rate: 28, label: '28% (Special)' }
    ],
    suppliers: (db.parties || []).filter(p => p.type === 'Supplier'),
    existingMedicines: (db.medicines || []).map(m => ({ id: m.id, name: m.name })),
    nextBatchNo: 'BT-0101'
  });

  const [supplierId, setSupplierId] = useState('');
  const [supplierInvNo, setSupplierInvNo] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(today);
  const [rows, setRows] = useState(() => [createEmptyRow(today)]);
  const [previewBatchNos, setPreviewBatchNos] = useState([]);
  const [previewMode, setPreviewMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const hsnTimersRef = useRef({});

  async function loadMasters(selectSupId = '') {
    try {
      const m = await apiRequest('/inventory/masters');
      setMasters(prev => ({
        categories: m.categories?.length ? m.categories : prev.categories,
        racks: m.racks?.length ? m.racks : prev.racks,
        gstSlabs: m.gstSlabs?.length ? m.gstSlabs : prev.gstSlabs,
        suppliers: m.suppliers || prev.suppliers,
        existingMedicines: m.existingMedicines || prev.existingMedicines,
        nextBatchNo: m.nextBatchNo || prev.nextBatchNo
      }));
      if (selectSupId) {
        setSupplierId(selectSupId);
      }
    } catch (_) {}
  }

  useEffect(() => {
    loadMasters();
  }, []);

  useEffect(() => {
    if (mastersEpoch > 0) {
      const dbSups = (db.parties || []).filter(p => p.type === 'Supplier');
      if (dbSups.length > 0) {
        setMasters(prev => {
          const map = new Map((prev.suppliers || []).map(s => [s.id, s]));
          for (const s of dbSups) map.set(s.id, s);
          return { ...prev, suppliers: [...map.values()].sort((a, b) => a.name.localeCompare(b.name)) };
        });
      }
      if (lastAddedSupplierId) {
        setSupplierId(lastAddedSupplierId);
      }
      loadMasters(lastAddedSupplierId);
    }
  }, [mastersEpoch, lastAddedSupplierId, db.parties]);

  const existingMedNameSet = useMemo(
    () => new Set((masters.existingMedicines || []).map(m => String(m.name || '').trim().toLowerCase())),
    [masters.existingMedicines]
  );

  const selectedSupplier = useMemo(
    () => (masters.suppliers || []).find(s => s.id === supplierId) || null,
    [masters.suppliers, supplierId]
  );

  function updateRow(idx, patch) {
    setRows(prev => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  }

  function addMoreMedicineRow() {
    const firstCat = masters.categories[0]?.name || 'General Medicine';
    const firstRack = masters.racks[0]?.code || 'RACK-A01';
    setRows(prev => [...prev, createEmptyRow(today, { category: firstCat, rack_id: firstRack })]);
  }

  function removeRow(idx) {
    setRows(prev => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
  }

  function handleHsnChange(idx, rawVal) {
    const hsn = sanitizeDigits(rawVal, 8);
    updateRow(idx, { hsn, hsnHint: hsn.length >= 4 ? 'Looking up GST%...' : '' });
    if (hsnTimersRef.current[idx]) clearTimeout(hsnTimersRef.current[idx]);
    if (hsn.length < 4) return;
    hsnTimersRef.current[idx] = setTimeout(async () => {
      try {
        const res = await apiRequest(`/inventory/hsn/${hsn}`);
        if (res.found && res.gst_rate !== null && res.gst_rate !== undefined) {
          setRows(prev =>
            prev.map((r, i) =>
              i === idx && r.hsn === hsn
                ? {
                    ...r,
                    gst_rate: Number(res.gst_rate),
                    hsnHint: `Auto-filled ${res.gst_rate}% GST (${res.description})`
                  }
                : r
            )
          );
        } else {
          setRows(prev =>
            prev.map((r, i) =>
              i === idx && r.hsn === hsn
                ? { ...r, hsnHint: 'Not in HSN Master — choose GST% manually' }
                : r
            )
          );
        }
      } catch (_) {}
    }, 180);
  }

  async function saveQuickMasterCategory(idx) {
    const draft = rows[idx]?.newCategoryDraft.trim().replace(/\s+/g, ' ');
    if (!draft || draft.length < 2) {
      return onToast('Enter valid category name (min 2 chars).', 'err');
    }
    const existing = masters.categories.find(c => c.name.toLowerCase() === draft.toLowerCase());
    if (existing) {
      updateRow(idx, { category: existing.name, addingNewCategory: false, newCategoryDraft: '' });
      return onToast(`Category "${existing.name}" already exists — selected it.`, 'info');
    }
    try {
      const res = await apiRequest('/inventory/categories', { method: 'POST', body: JSON.stringify({ name: draft }) });
      const created = res.category;
      setMasters(prev => ({
        ...prev,
        categories: [...prev.categories, created].sort((a, b) => a.name.localeCompare(b.name))
      }));
      updateRow(idx, { category: created.name, addingNewCategory: false, newCategoryDraft: '' });
      onToast(`Added category "${created.name}".`, 'ok');
    } catch (err) {
      onToast(err.message, 'err');
    }
  }

  async function saveQuickMasterRack(idx) {
    const draft = String(rows[idx]?.newRackDraft || '').trim().toUpperCase().replace(/\s+/g, '-');
    if (!/^[A-Z0-9-]{2,24}$/.test(draft)) {
      return onToast('Rack ID must be 2-24 chars (letters, numbers, hyphen).', 'err');
    }
    const existing = masters.racks.find(r => r.code.toLowerCase() === draft.toLowerCase());
    if (existing) {
      updateRow(idx, { rack_id: existing.code, addingNewRack: false, newRackDraft: '' });
      return onToast(`Rack "${existing.code}" already exists — selected it.`, 'info');
    }
    try {
      const res = await apiRequest('/inventory/racks', { method: 'POST', body: JSON.stringify({ code: draft }) });
      const created = res.rack;
      setMasters(prev => ({
        ...prev,
        racks: [...prev.racks, created].sort((a, b) => a.code.localeCompare(b.code))
      }));
      updateRow(idx, { rack_id: created.code, addingNewRack: false, newRackDraft: '' });
      onToast(`Added rack "${created.code}".`, 'ok');
    } catch (err) {
      onToast(err.message, 'err');
    }
  }

  const computedSummary = useMemo(() => {
    let totalStrips = 0;
    let subtotal = 0;
    let totalGst = 0;
    const mapped = rows.map(r => {
      const spb = Math.max(1, Number(r.strips_per_box) || 10);
      const ctn = Math.max(0, Math.floor(Number(r.cartons) || 0));
      const str = Math.max(0, Math.floor(Number(r.strips) || 0));
      const rowStrips = ctn * spb + str;
      const purRate = round2(Number(r.purchase_rate_per_strip) || 0);
      const taxable = round2(rowStrips * purRate);
      const gstAmt = round2(taxable * ((Number(r.gst_rate) || 0) / 100));
      const amount = round2(taxable + gstAmt);
      totalStrips += rowStrips;
      subtotal = round2(subtotal + taxable);
      totalGst = round2(totalGst + gstAmt);
      return { ...r, rowStrips, taxable, gstAmt, amount };
    });
    return { mapped, totalStrips, subtotal, totalGst, grandTotal: round2(subtotal + totalGst) };
  }, [rows]);

  function getRowDuplicateError(idx, rawName) {
    const clean = String(rawName || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!clean) return '';
    if (existingMedNameSet.has(clean)) {
      return 'Already exists in Medicine Master (duplicate blocked).';
    }
    const otherSame = rows.some((r, i) => i !== idx && String(r.name || '').trim().replace(/\s+/g, ' ').toLowerCase() === clean);
    if (otherSame) {
      return 'Duplicate medicine name in this form.';
    }
    return '';
  }

  async function handleGoToPreview(e) {
    e.preventDefault();
    if (!supplierId) {
      return onToast('Please select a Supplier first (mandatory).', 'err');
    }
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const label = `Medicine #${i + 1}`;
      const cleanName = r.name.trim().replace(/\s+/g, ' ');
      const cleanBrand = r.brand.trim().replace(/\s+/g, ' ');
      const err =
        validateMedicineName(cleanName) ||
        getRowDuplicateError(i, cleanName) ||
        validateBusinessName(cleanBrand, `${label} Brand`) ||
        validateHsn(r.hsn);
      if (err) return onToast(`${label}: ${err}`, 'err');
      const qtyStrips = computedSummary.mapped[i]?.rowStrips || 0;
      if (qtyStrips <= 0) {
        return onToast(`${label}: Enter Cartons or Strips greater than 0.`, 'err');
      }
      if (!r.expiry_date || r.expiry_date < today) {
        return onToast(`${label}: Expiry date must be today or future.`, 'err');
      }
    }

    setBusy(true);
    try {
      const res = await apiRequest(`/inventory/next-batches?count=${rows.length}`);
      setPreviewBatchNos(res.batches || []);
      setPreviewMode(true);
    } catch (err) {
      onToast(err.message || 'Could not generate preview.', 'err');
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmSave() {
    setBusy(true);
    try {
      const payload = {
        supplier_id: supplierId,
        supplier_inv_no: supplierInvNo.trim(),
        date: purchaseDate || today,
        items: rows.map(r => ({
          name: r.name.trim().replace(/\s+/g, ' '),
          brand: r.brand.trim().replace(/\s+/g, ' '),
          category: r.category,
          base_unit: r.base_unit,
          tabs_per_strip: Math.max(1, Number(r.tabs_per_strip) || 10),
          strips_per_box: Math.max(1, Number(r.strips_per_box) || 10),
          rack_id: r.rack_id,
          hsn: r.hsn,
          gst_rate: Number(r.gst_rate ?? 12),
          mrp_per_strip: round2(Number(r.mrp_per_strip) || 0),
          ptr_per_strip: round2(Number(r.ptr_per_strip) || 0),
          purchase_rate_per_strip: round2(Number(r.purchase_rate_per_strip) || 0),
          cartons: Math.max(0, Math.floor(Number(r.cartons) || 0)),
          strips: Math.max(0, Math.floor(Number(r.strips) || 0)),
          expiry_date: r.expiry_date,
          min_strips: Math.max(0, Math.floor(Number(r.min_strips) || 30))
        }))
      };
      const res = await apiRequest('/inventory/intake', { method: 'POST', body: JSON.stringify(payload) });
      const batchTags = (res.items || []).map(x => x.batch_no).join(', ');
      onToast(`Added ${res.items?.length || rows.length} medicine(s) from ${res.supplierName} (${res.purchaseId} · Batches: ${batchTags}).`, 'ok');
      await onCompleted();
    } catch (err) {
      onToast(err.message, 'err');
      setPreviewMode(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div>
          <h2 className="panel-title">Add Medicines &amp; Stock (Supplier Intake)</h2>
          <div className="cell-sub">
            Select supplier, add one or more medicines with master dropdowns, preview auto-batches, and confirm.
          </div>
        </div>
        <button type="button" className="btn btn-glass btn--sm" onClick={onBack}>
          ← Back to Inventory
        </button>
      </div>

      {!previewMode ? (
        <form onSubmit={handleGoToPreview} className="stack-md">
          {/* 1. Mandatory Supplier Details */}
          <div className="glass-panel panel-pad stack-sm">
            <div className="toolbar">
              <strong style={{ fontSize: 13.5 }}>1. Supplier Details (Mandatory)</strong>
              {onOpenAddSupplier && (
                <button type="button" className="btn btn-glass btn--xs" onClick={onOpenAddSupplier}>
                  + New Supplier
                </button>
              )}
            </div>

            <div className="grid-3">
              <div>
                <label className="label">Supplier *</label>
                <select className="select" required value={supplierId} onChange={e => setSupplierId(e.target.value)}>
                  <option value="">-- Select Supplier --</option>
                  {masters.suppliers.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.state})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Supplier Bill / Challan No. (Optional)</label>
                <input
                  type="text"
                  className="input mono"
                  placeholder="Auto-generated if empty"
                  value={supplierInvNo}
                  onChange={e => setSupplierInvNo(e.target.value)}
                />
              </div>
              <div>
                <label className="label">Date</label>
                <input
                  type="date"
                  className="input"
                  required
                  value={purchaseDate}
                  onChange={e => setPurchaseDate(e.target.value)}
                />
              </div>
            </div>

            {selectedSupplier && (
              <div className="notice" style={{ padding: '7px 12px', fontSize: 12 }}>
                <span>
                  Supplier: <strong>{selectedSupplier.name}</strong> · Ph <span className="mono">{selectedSupplier.mobile}</span> · GSTIN{' '}
                  <span className="mono">{selectedSupplier.gstin}</span>
                </span>
                <span className="mono">Payable: {fmtINR(selectedSupplier.currentBalance)}</span>
              </div>
            )}
          </div>

          {/* 2. Medicine Entry Cards */}
          {rows.map((r, idx) => {
            const dupErr = getRowDuplicateError(idx, r.name);
            const rowSum = computedSummary.mapped[idx];
            return (
              <div key={r.key} className="glass-panel panel-pad stack-sm">
                <div className="toolbar">
                  <strong style={{ fontSize: 13.5 }}>Medicine #{idx + 1}</strong>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="badge badge--accent mono">Batch ID: Auto Sequential</span>
                    {rows.length > 1 && (
                      <button type="button" className="btn btn-danger-tint btn--xs" onClick={() => removeRow(idx)}>
                        Remove
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid-3">
                  <div>
                    <label className="label">Medicine Name *</label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      className={`input ${dupErr ? 'input-err' : ''}`}
                      placeholder="e.g. Paracetamol 650mg Tablet"
                      value={r.name}
                      onChange={e => updateRow(idx, { name: e.target.value })}
                    />
                    {dupErr && <div className="text-danger" style={{ fontSize: 11, marginTop: 3 }}>{dupErr}</div>}
                  </div>
                  <div>
                    <label className="label">Brand / Manufacturer *</label>
                    <input
                      type="text"
                      required
                      maxLength={100}
                      className="input"
                      placeholder="Letters only (e.g. Cipla)"
                      value={r.brand}
                      onChange={e => updateRow(idx, { brand: sanitizeBusinessName(e.target.value) })}
                    />
                  </div>
                  <div>
                    <label className="label">Category (Master) *</label>
                    {!r.addingNewCategory ? (
                      <select
                        className="select"
                        value={r.category}
                        onChange={e => {
                          if (e.target.value === '__NEW__') {
                            updateRow(idx, { addingNewCategory: true, newCategoryDraft: '' });
                          } else {
                            updateRow(idx, { category: e.target.value });
                          }
                        }}
                      >
                        {masters.categories.map(c => (
                          <option key={c.id} value={c.name}>{c.name}</option>
                        ))}
                        <option value="__NEW__">+ Add New Category...</option>
                      </select>
                    ) : (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input
                          type="text"
                          className="input input--sm"
                          placeholder="New category"
                          value={r.newCategoryDraft}
                          onChange={e => updateRow(idx, { newCategoryDraft: e.target.value })}
                        />
                        <button type="button" className="btn btn-primary btn--xs" onClick={() => saveQuickMasterCategory(idx)}>Add</button>
                        <button type="button" className="btn btn-glass btn--xs" onClick={() => updateRow(idx, { addingNewCategory: false })}>Cancel</button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid-4">
                  <div>
                    <label className="label">Pack Unit</label>
                    <select className="select" value={r.base_unit} onChange={e => updateRow(idx, { base_unit: e.target.value })}>
                      <option>Tablet</option>
                      <option>Capsule</option>
                      <option>Vial</option>
                    </select>
                  </div>
                  <div>
                    <label className="label">{r.base_unit}s / Strip</label>
                    <input
                      type="number"
                      min="1"
                      required
                      className="input num"
                      value={r.tabs_per_strip}
                      onKeyDown={e => blockNonNumericKey(e)}
                      onChange={e => updateRow(idx, { tabs_per_strip: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">Strips / Carton</label>
                    <input
                      type="number"
                      min="1"
                      required
                      className="input num"
                      value={r.strips_per_box}
                      onKeyDown={e => blockNonNumericKey(e)}
                      onChange={e => updateRow(idx, { strips_per_box: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">Rack ID (Master) *</label>
                    {!r.addingNewRack ? (
                      <select
                        className="select mono"
                        value={r.rack_id}
                        onChange={e => {
                          if (e.target.value === '__NEW__') {
                            updateRow(idx, { addingNewRack: true, newRackDraft: 'RACK-' });
                          } else {
                            updateRow(idx, { rack_id: e.target.value });
                          }
                        }}
                      >
                        {masters.racks.map(rk => (
                          <option key={rk.id} value={rk.code}>{rk.code}</option>
                        ))}
                        <option value="__NEW__">+ Add New Rack...</option>
                      </select>
                    ) : (
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input
                          type="text"
                          className="input input--sm mono"
                          placeholder="e.g. RACK-E01"
                          value={r.newRackDraft}
                          onChange={e => updateRow(idx, { newRackDraft: e.target.value.toUpperCase() })}
                        />
                        <button type="button" className="btn btn-primary btn--xs" onClick={() => saveQuickMasterRack(idx)}>Add</button>
                        <button type="button" className="btn btn-glass btn--xs" onClick={() => updateRow(idx, { addingNewRack: false })}>Cancel</button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid-4">
                  <div>
                    <label className="label">HSN (Auto-Fills GST%) *</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={8}
                      required
                      className="input mono"
                      placeholder="e.g. 30049099"
                      value={r.hsn}
                      onChange={e => handleHsnChange(idx, e.target.value)}
                    />
                    {r.hsnHint && <div className="cell-sub" style={{ fontSize: 10.5, marginTop: 2 }}>{r.hsnHint}</div>}
                  </div>
                  <div>
                    <label className="label">GST % (Master) *</label>
                    <select
                      className="select"
                      value={Number(r.gst_rate)}
                      onChange={e => updateRow(idx, { gst_rate: Number(e.target.value) })}
                    >
                      {masters.gstSlabs.map(g => (
                        <option key={g.rate} value={g.rate}>{g.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="label">MRP / Strip (₹) *</label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      required
                      className="input num"
                      value={r.mrp_per_strip}
                      onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                      onChange={e => updateRow(idx, { mrp_per_strip: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">PTR / Strip (₹) *</label>
                    <input
                      type="number"
                      min="0"
                      step="0.5"
                      required
                      className="input num"
                      value={r.ptr_per_strip}
                      onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                      onChange={e => {
                        const nextPtr = e.target.value;
                        updateRow(idx, {
                          ptr_per_strip: nextPtr,
                          ...(r.purchaseRateEdited ? {} : { purchase_rate_per_strip: round2((Number(nextPtr) || 0) * 0.85) })
                        });
                      }}
                    />
                  </div>
                </div>

                <div className="grid-4">
                  <div>
                    <label className="label">Purchase Rate / Strip (₹) *</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      className="input num"
                      value={r.purchase_rate_per_strip}
                      onKeyDown={e => blockNonNumericKey(e, { allowDecimal: true })}
                      onChange={e => updateRow(idx, { purchase_rate_per_strip: e.target.value, purchaseRateEdited: true })}
                    />
                  </div>
                  <div>
                    <label className="label">Cartons</label>
                    <input
                      type="number"
                      min="0"
                      required
                      className="input num"
                      value={r.cartons}
                      onKeyDown={e => blockNonNumericKey(e)}
                      onChange={e => updateRow(idx, { cartons: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">Strips</label>
                    <input
                      type="number"
                      min="0"
                      required
                      className="input num"
                      value={r.strips}
                      onKeyDown={e => blockNonNumericKey(e)}
                      onChange={e => updateRow(idx, { strips: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="label">Expiry Date *</label>
                    <input
                      type="date"
                      min={today}
                      required
                      className="input"
                      value={r.expiry_date}
                      onChange={e => updateRow(idx, { expiry_date: e.target.value })}
                    />
                  </div>
                </div>

                <div className="grid-2" style={{ alignItems: 'center' }}>
                  <div>
                    <label className="label">Low Stock Alert (Strips)</label>
                    <input
                      type="number"
                      min="0"
                      required
                      className="input num"
                      value={r.min_strips}
                      onKeyDown={e => blockNonNumericKey(e)}
                      onChange={e => updateRow(idx, { min_strips: e.target.value })}
                    />
                  </div>
                  <div className="glass-well" style={{ padding: '8px 12px', fontSize: 12 }}>
                    Stock Adding: <strong>{rowSum.rowStrips} Strips</strong> · Line Total (incl. GST):{' '}
                    <strong className="text-accent">{fmtINR(rowSum.amount)}</strong>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Bottom Add More + Single Preview & Save Bar */}
          <div className="glass-panel panel-pad">
            <div className="toolbar">
              <button type="button" className="btn btn-tint" onClick={addMoreMedicineRow}>
                + Add More Medicine
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginLeft: 'auto' }}>
                <div style={{ textAlign: 'right', fontSize: 12.5 }}>
                  <div className="secondary">
                    {rows.length} Medicine(s) · {computedSummary.totalStrips} Strips
                  </div>
                  <div>
                    Total Purchase: <strong>{fmtINR(computedSummary.grandTotal)}</strong>
                  </div>
                </div>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Preparing...' : 'Save & Preview'}
                </button>
              </div>
            </div>
          </div>
        </form>
      ) : (
        /* 3. Clean Preview Screen -> Done */
        <div className="glass-panel panel-pad stack-md">
          <div>
            <h3 className="panel-title">Preview — Confirm Supplier &amp; Auto-Generated Batch IDs</h3>
            <div className="cell-sub">
              Review all medicines and sequential Batch IDs before adding to Inventory.
            </div>
          </div>

          <div className="notice" style={{ padding: '10px 14px' }}>
            <div>
              <strong>Supplier:</strong> {selectedSupplier?.name} ({selectedSupplier?.state}) · GSTIN{' '}
              <span className="mono">{selectedSupplier?.gstin}</span>
              <div className="cell-sub">
                Date: <span className="date-nowrap">{fmtDate(purchaseDate)}</span>
                {supplierInvNo ? ` · Bill Ref: ${supplierInvNo}` : ' · Auto Purchase Bill Ref'}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div className="cell-sub">Grand Total (incl. GST)</div>
              <strong style={{ fontSize: 16 }} className="text-accent">{fmtINR(computedSummary.grandTotal)}</strong>
            </div>
          </div>

          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Medicine &amp; Brand</th>
                  <th>Rack &amp; Category</th>
                  <th>HSN &amp; GST</th>
                  <th>Auto Batch ID</th>
                  <th>Expiry</th>
                  <th className="num">Stock Adding</th>
                  <th className="num">Pur Rate</th>
                  <th className="num">Line Total</th>
                </tr>
              </thead>
              <tbody>
                {computedSummary.mapped.map((r, idx) => (
                  <tr key={r.key}>
                    <td data-label="#">{idx + 1}</td>
                    <td data-label="Medicine">
                      <div className="cell-title">{r.name}</div>
                      <div className="cell-sub">{r.brand}</div>
                    </td>
                    <td data-label="Rack">
                      <div className="mono cell-title">{r.rack_id}</div>
                      <div className="cell-sub">{r.category}</div>
                    </td>
                    <td data-label="HSN & GST" className="mono">
                      <div>{r.hsn}</div>
                      <div className="cell-sub">{r.gst_rate}% GST</div>
                    </td>
                    <td data-label="Auto Batch ID">
                      <span className="badge badge--accent mono">{previewBatchNos[idx] || 'BT-AUTO'}</span>
                    </td>
                    <td data-label="Expiry" className="date-nowrap">{fmtDate(r.expiry_date)}</td>
                    <td data-label="Stock" className="num cell-title">
                      {r.rowStrips} Str
                      <div className="cell-sub">{r.cartons}C · {r.strips}S</div>
                    </td>
                    <td data-label="Pur Rate" className="num">{fmtINR(r.purchase_rate_per_strip)}</td>
                    <td data-label="Line Total" className="num cell-title">{fmtINR(r.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <button type="button" className="btn btn-glass" disabled={busy} onClick={() => setPreviewMode(false)}>
              ← Edit Details
            </button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={handleConfirmSave}>
              {busy ? 'Adding to Inventory...' : 'Done — Add to Inventory'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
