import React, { useEffect, useRef, useState } from 'react';
import {
  fmtAddedAgo,
  fmtDate,
  getTodayStr,
  fmtINR,
  formatStripQty,
  getBatchTotalBase,
  getExpiryStatus,
  round2,
  tabsPerCarton,
  toStrips
} from '../utils/pharmaMath';
import { printElementNode } from '../utils/printDoc';
import { hasPerm } from '../utils/permissions';
import AddMedicineIntakePage from './AddMedicineIntakePage';
import PrintHeader from './PrintHeader';
import PaginationBar, { usePagination } from './PaginationBar';
import { RedCloseButton } from './ActionIcons';

export default function InventoryPage({
  db,
  activeShop,
  user,
  initialView,
  onClearExpired,
  onInspectQuarantine,
  onQueryChange,
  onFetchMedicineDetail,
  onOpenAddMedicine,
  onOpenEditMedicine,
  onOpenAddStock,
  onOpenAddSupplier,
  onRefreshInventory,
  mastersEpoch = 0,
  lastAddedSupplierId = '',
  onToast
}) {
  const isSuper = user.role === 'SUPERADMIN';
  const canEditInv = !isSuper && hasPerm(user, 'edit_inventory');
  const canApprove = !isSuper && hasPerm(user, 'approve_requests');
  const canViewCost = isSuper || hasPerm(user, 'view_purchase_cost');
  const [view, setView] = useState(initialView || 'batches'); // 'batches' | 'master' | 'ledger' | 'quarantine'
  const [filter, setFilter] = useState('all'); // 'all' | 'low' | 'near' | 'expired'
  const [search, setSearch] = useState('');
  const [inspectMed, setInspectMed] = useState(null);
  const [inspectDetail, setInspectDetail] = useState(null);
  const [selectedBatchId, setSelectedBatchId] = useState(null);
  const stockPrintRef = useRef(null);
  const medPrintRef = useRef(null);
  const searchTimerRef = useRef(null);
  const activeInspectRef = useRef(null);

  async function openInspect(med, batchId = null) {
    activeInspectRef.current = med?.id || null;
    setInspectMed(med);
    setSelectedBatchId(batchId);
    setInspectDetail(null);
    if (onFetchMedicineDetail && med?.id) {
      try {
        const res = await onFetchMedicineDetail(med.id);
        if (activeInspectRef.current === med.id) {
          setInspectDetail(res);
        }
      } catch (_) {}
    }
  }
  function closeInspect() {
    activeInspectRef.current = null;
    setInspectMed(null);
    setInspectDetail(null);
    setSelectedBatchId(null);
  }

  useEffect(() => {
    if (!inspectMed) return undefined;
    function onKeyDown(e) {
      if (e.key === 'Escape') closeInspect();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectMed]);

  useEffect(() => {
    if (initialView) setView(initialView);
  }, [initialView]);

  const srvMode = Boolean(onQueryChange && db.pagination);
  const shopBatches = db.batches.filter(b => b.shop_id === activeShop.shop_id);
  const shopQuarantine = db.quarantine_items.filter(q => q.shop_id === activeShop.shop_id);
  const shopLedger = db.stock_ledger.filter(s => s.shop_id === activeShop.shop_id);
  const today = getTodayStr();

  const rows = shopBatches
    .map(b => {
      const med = db.medicines.find(m => m.id === b.medicine_id);
      if (!med) return null;
      const totalBase = getBatchTotalBase(b, med);
      const st = getExpiryStatus(b.expiry_date);
      const medTotalValid = shopBatches
        .filter(x => x.medicine_id === med.id && getExpiryStatus(x.expiry_date).code !== 'EXPIRED')
        .reduce((s, x) => s + getBatchTotalBase(x, med), 0);
      const isLow = medTotalValid < med.min_base_qty;
      return { b, med, totalBase, st, isLow };
    })
    .filter(Boolean)
    .filter(r => r.totalBase > 0)
    .sort((a, b) => {
      if (srvMode) return 0;
      const tDiff = new Date(b.b.created_at || 0).getTime() - new Date(a.b.created_at || 0).getTime();
      return tDiff !== 0 ? tDiff : String(b.b.id).localeCompare(String(a.b.id));
    });

  const filteredBatches = srvMode
    ? rows
    : rows.filter(r => {
        const q = search.trim().toLowerCase();
        const ok = !q ||
          r.med.name.toLowerCase().includes(q) ||
          r.med.rack_id.toLowerCase().includes(q) ||
          r.b.batch_no.toLowerCase().includes(q) ||
          (r.med.barcode && r.med.barcode.toLowerCase().includes(q));
        if (!ok) return false;
        if (filter === 'low') return r.isLow;
        if (filter === 'near') return r.st.code === 'NEAR';
        if (filter === 'expired') return r.st.code === 'EXPIRED';
        return true;
      });

  const clientBatchesPg = usePagination(filteredBatches, 12);
  const clientMasterPg = usePagination(db.medicines, 12);
  const clientQrnPg = usePagination(shopQuarantine, 10);
  const clientLedgerPg = usePagination(shopLedger, 12);

  function wrapSrvPg(srvKey, items, clientPg, subTabName) {
    const srv = db.pagination?.[srvKey];
    if (!srvMode || !srv) return clientPg;
    return {
      page: srv.page,
      totalPages: srv.totalPages,
      totalItems: srv.totalItems,
      pageSize: srv.limit,
      pageItems: items,
      setPage: p => onQueryChange({ subTab: subTabName, page: p, limit: srv.limit })
    };
  }

  const batchesPg = wrapSrvPg('inventory_batches', filteredBatches, clientBatchesPg, 'batches');
  const masterPg = wrapSrvPg('inventory_master', db.medicines, clientMasterPg, 'master');
  const qrnPg = wrapSrvPg('inventory_quarantine', shopQuarantine, clientQrnPg, 'quarantine');
  const ledgerPg = wrapSrvPg('inventory_ledger', shopLedger, clientLedgerPg, 'ledger');

  function switchInvTab(nextView) {
    setView(nextView);
    setSearch('');
    if (nextView === 'add') return;
    if (onQueryChange) {
      onQueryChange({
        subTab: nextView,
        filter: nextView === 'batches' ? filter : 'all',
        search: '',
        page: 1,
        limit: nextView === 'quarantine' ? 10 : 12
      });
    }
  }

  function handleSearchChange(val, targetTab) {
    setSearch(val);
    if (!onQueryChange) {
      clientBatchesPg.setPage(1);
      return;
    }
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => {
      onQueryChange({
        subTab: targetTab,
        filter: targetTab === 'batches' ? filter : 'all',
        search: val,
        page: 1,
        limit: 12
      });
    }, 250);
  }

  const batchTabCount = db.invCounts ? db.invCounts.batches : rows.length;
  const masterTabCount = db.invCounts ? db.invCounts.master : db.medicines.length;
  const qrnTabCount = db.invCounts ? db.invCounts.quarantinePending : shopQuarantine.filter(q => q.status === 'QUARANTINE').length;

  if (view === 'add') {
    return (
      <AddMedicineIntakePage
        db={db}
        mastersEpoch={mastersEpoch}
        lastAddedSupplierId={lastAddedSupplierId}
        onBack={() => switchInvTab('batches')}
        onOpenAddSupplier={onOpenAddSupplier}
        onCompleted={async () => {
          if (onRefreshInventory) await onRefreshInventory();
          switchInvTab('batches');
        }}
        onToast={onToast || (() => {})}
      />
    );
  }

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div className="seg-group">
          <button type="button" className={`seg-btn ${view === 'batches' ? 'active' : ''}`} onClick={() => switchInvTab('batches')}>
            Batch Stock ({batchTabCount})
          </button>
          <button type="button" className={`seg-btn ${view === 'master' ? 'active' : ''}`} onClick={() => switchInvTab('master')}>
            Medicines ({masterTabCount})
          </button>
          <button type="button" className={`seg-btn ${view === 'quarantine' ? 'active' : ''}`} onClick={() => switchInvTab('quarantine')}>
            Quarantine ({qrnTabCount})
          </button>
          <button type="button" className={`seg-btn ${view === 'ledger' ? 'active' : ''}`} onClick={() => switchInvTab('ledger')}>
            Stock Ledger
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-glass btn--sm" onClick={() => printElementNode(stockPrintRef.current)}>
            Print
          </button>
          {!isSuper && (
            <button
              type="button"
              className="btn btn-primary btn--sm"
              disabled={!canEditInv}
              title={canEditInv ? 'Add new medicine from supplier' : 'View only — permission disabled by Super Admin'}
              onClick={() => (onOpenAddMedicine ? onOpenAddMedicine(() => setView('add')) : setView('add'))}
            >
              + Add Medicine
            </button>
          )}
        </div>
      </div>

      {view === 'batches' && (
        <>
          <div className="toolbar">
            <div className="pill-group">
              {[
                ['all', 'All Batches'],
                ['low', 'Low Stock'],
                ['near', 'Near Expiry 60d'],
                ['expired', 'Expired']
              ].map(([id, lbl]) => (
                <button
                  key={id}
                  type="button"
                  className={`pill-btn ${filter === id ? 'active' : ''}`}
                  onClick={() => {
                    setFilter(id);
                    if (onQueryChange) {
                      onQueryChange({ subTab: 'batches', filter: id, search, page: 1, limit: 12 });
                    } else {
                      clientBatchesPg.setPage(1);
                    }
                  }}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div style={{ flex: '1 1 220px', maxWidth: 280 }}>
              <input
                type="text"
                className="input input--sm"
                placeholder="Search medicine, batch, rack..."
                value={search}
                onChange={e => handleSearchChange(e.target.value, 'batches')}
              />
            </div>
          </div>

          {(() => {
            const showDisposeCol = !isSuper && batchesPg.pageItems.some(r => r.st.code === 'EXPIRED');
            return (
              <div className="glass-panel">
                <div className="table-wrap">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th>Medicine</th>
                        <th>Batch &amp; Expiry</th>
                        <th className="num">Stock</th>
                        <th className="num">PTR / Strip</th>
                        {showDisposeCol && <th className="num">Action</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {batchesPg.pageItems.length === 0 ? (
                        <tr><td colSpan={showDisposeCol ? 5 : 4} className="empty-cell">No batches found for current filter.</td></tr>
                      ) : (
                        batchesPg.pageItems.map(({ b, med, totalBase, st, isLow }) => {
                          const tps = Math.max(1, Number(med.tabs_per_strip) || 1);
                          const totalStr = toStrips(totalBase, med);
                          const ago = fmtAddedAgo(b.created_at);
                          return (
                            <tr key={b.id} style={{ cursor: 'pointer' }} onClick={() => openInspect(med, b.id)}>
                              <td data-label="Medicine">
                                <button
                                  type="button"
                                  className="btn-link cell-title"
                                  style={{ textAlign: 'left', padding: 0 }}
                                  onClick={e => { e.stopPropagation(); openInspect(med, b.id); }}
                                >
                                  {med.name}
                                </button>
                                <div className="cell-sub mono">{med.rack_id}</div>
                              </td>
                              <td data-label="Batch & Expiry">
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="btn-link mono cell-title"
                                    style={{ textAlign: 'left', padding: 0 }}
                                    onClick={e => { e.stopPropagation(); openInspect(med, b.id); }}
                                  >
                                    {b.batch_no}
                                  </button>
                                  {ago && (
                                    <span className={`badge ${ago === 'Just added' ? 'badge--accent' : 'badge--neutral'}`}>
                                      {ago}
                                    </span>
                                  )}
                                </div>
                                <div className="cell-sub date-nowrap">{fmtDate(b.expiry_date)} <span className={`badge ${st.badge}`}>{st.label}</span></div>
                              </td>
                              <td data-label="Stock" className={`num ${isLow ? 'text-danger' : ''}`}>
                                <div className="cell-title">{totalStr} Str</div>
                                <div className="cell-sub">{formatStripQty(totalBase, med)}{isLow ? ' · Low' : ''}</div>
                              </td>
                              <td data-label="PTR / Strip" className="num">
                                <div className="cell-title">{fmtINR(round2((b.pts_per_base || 0) * tps))}</div>
                                {canViewCost && <div className="cell-sub">Cost {fmtINR(round2((b.cost_per_base || 0) * tps))}</div>}
                              </td>
                              {showDisposeCol && (
                                <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                                  {st.code === 'EXPIRED' ? (
                                    <button
                                      type="button"
                                      className="btn btn-danger-tint btn--xs"
                                      disabled={!canEditInv}
                                      title={canEditInv ? 'Dispose expired batch' : 'View only — permission disabled by Super Admin'}
                                      onClick={() => onClearExpired(b.id)}
                                    >
                                      Dispose
                                    </button>
                                  ) : (
                                    <span className="muted">—</span>
                                  )}
                                </td>
                              )}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <div style={{ padding: '0 14px 12px' }}>
                  <PaginationBar
                    page={batchesPg.page}
                    totalPages={batchesPg.totalPages}
                    totalItems={batchesPg.totalItems}
                    pageSize={batchesPg.pageSize}
                    onPageChange={batchesPg.setPage}
                  />
                </div>
              </div>
            );
          })()}
        </>
      )}

      {view === 'master' && (
        <div className="glass-panel">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2 className="panel-title">Medicine Master ({masterTabCount})</h2>
            <input
              type="text"
              className="input input--sm"
              style={{ flex: '1 1 200px', maxWidth: 260 }}
              placeholder="Search name, brand, rack..."
              value={search}
              onChange={e => handleSearchChange(e.target.value, 'master')}
            />
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Medicine</th>
                  <th>Rack &amp; Pack</th>
                  <th>Stock &amp; Expiry</th>
                  <th className="num">PTR / MRP</th>
                  {!isSuper && <th className="num">Edit</th>}
                </tr>
              </thead>
              <tbody>
                {masterPg.pageItems.map(m => {
                  const medBatches = shopBatches
                    .filter(b => b.medicine_id === m.id && getBatchTotalBase(b, m) > 0)
                    .sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
                  const validBatches = medBatches.filter(b => getExpiryStatus(b.expiry_date).code !== 'EXPIRED');
                  const validBase = validBatches.reduce((s, b) => s + getBatchTotalBase(b, m), 0);
                  const latestBatch = medBatches.slice().sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0] || null;
                  const nearest = validBatches[0] || medBatches[0] || null;
                  const nearestSt = nearest ? getExpiryStatus(nearest.expiry_date) : null;
                  const latestAgo = fmtAddedAgo(latestBatch?.created_at || m.created_at);

                  return (
                    <tr key={m.id} onClick={() => openInspect(m, null)} style={{ cursor: 'pointer' }}>
                      <td data-label="Medicine">
                        <div className="cell-title" style={{ color: 'var(--accent)' }}>
                          {m.name}
                          {latestAgo && (
                            <span className={`badge ${latestAgo === 'Just added' ? 'badge--accent' : 'badge--neutral'}`} style={{ marginLeft: 6 }}>
                              {latestAgo}
                            </span>
                          )}
                        </div>
                        <div className="cell-sub">{m.brand}{m.category ? ` · ${m.category}` : ''}</div>
                      </td>
                      <td data-label="Rack & Pack" className="mono">
                        <div className="cell-title">{m.rack_id}</div>
                        <div className="cell-sub">1C = {m.strips_per_box} Str</div>
                      </td>
                      <td data-label="Stock & Expiry">
                        {nearest ? (
                          <>
                            <div className="cell-title">
                              {validBase > 0 ? `${toStrips(validBase, m)} Str (${formatStripQty(validBase, m)})` : '0 Valid'}
                              {medBatches.length > 1 ? ` · ${medBatches.length} batches` : ''}
                            </div>
                            <div className="cell-sub mono date-nowrap">
                              {nearest.batch_no} · Exp {fmtDate(nearest.expiry_date)}{' '}
                              <span className={`badge ${nearestSt.badge}`}>{nearestSt.label}</span>
                            </div>
                          </>
                        ) : (
                          <span className="badge badge--danger">No Stock · Click + Stock</span>
                        )}
                      </td>
                      <td data-label="PTR / MRP" className="num cell-title">
                        {fmtINR(m.ptr_per_strip)}
                        <div className="cell-sub">MRP {fmtINR(m.mrp_per_strip)}</div>
                      </td>
                      {!isSuper && (
                        <td data-label="Action" className="num" style={{ whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            {onOpenAddStock && (
                              <button
                                type="button"
                                className="btn btn-tint btn--xs"
                                disabled={!canEditInv}
                                title={canEditInv ? 'Add stock batch' : 'View only — permission disabled by Super Admin'}
                                onClick={() => onOpenAddStock(m)}
                              >
                                + Stock
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-glass btn--xs"
                              disabled={!canEditInv}
                              title={canEditInv ? 'Edit medicine master' : 'View only — permission disabled by Super Admin'}
                              onClick={() => onOpenEditMedicine(m)}
                            >
                              Edit
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '0 14px 12px' }}>
            <PaginationBar
              page={masterPg.page}
              totalPages={masterPg.totalPages}
              totalItems={masterPg.totalItems}
              pageSize={masterPg.pageSize}
              onPageChange={masterPg.setPage}
            />
          </div>
        </div>
      )}

      {view === 'quarantine' && (
        <div className="glass-panel">
          <div className="panel-head">
            <h2 className="panel-title">Quarantine Returned Stock ({activeShop.shortName})</h2>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Return ID / Inv</th>
                  <th>Customer</th>
                  <th>Medicine &amp; Batch</th>
                  <th className="num">Qty (Strips)</th>
                  <th className="num">Credit Value</th>
                  <th>Status</th>
                  {!isSuper && <th className="num">Inspection</th>}
                </tr>
              </thead>
              <tbody>
                {qrnPg.pageItems.length === 0 ? (
                  <tr><td colSpan={!isSuper ? 7 : 6} className="empty-cell">No items in quarantine.</td></tr>
                ) : (
                  qrnPg.pageItems.map(q => {
                    const med = db.medicines.find(m => m.id === q.medicine_id);
                    const qtyStr = med ? toStrips(q.qty_base, med) : round2(q.qty_base / 10);
                    return (
                      <tr key={q.id}>
                        <td data-label="Return / Inv" className="mono cell-title">{q.return_id}<div className="cell-sub">{q.sales_invoice_id}</div></td>
                        <td data-label="Customer">{q.party_name}</td>
                        <td data-label="Medicine">
                          <div className="cell-title">{q.medicine_name}</div>
                          <div className="cell-sub mono">{q.batch_no} · {q.reason}</div>
                        </td>
                        <td data-label="Qty" className="num cell-title">{qtyStr} Str</td>
                        <td data-label="Credit" className="num">{fmtINR(q.credit_amount)}</td>
                        <td data-label="Status">
                          <span className={`badge ${q.status === 'QUARANTINE' ? 'badge--warn' : q.status === 'APPROVED_RESTOCK' ? 'badge--ok' : 'badge--danger'}`}>
                            {q.status === 'QUARANTINE' ? 'Pending Approval' : q.status === 'APPROVED_RESTOCK' ? 'Approved & Credited' : 'Scrapped'}
                          </span>
                        </td>
                        {!isSuper && (
                          <td data-label="Inspection" className="num" style={{ whiteSpace: 'nowrap' }}>
                            {q.status === 'QUARANTINE' ? (
                              <div style={{ display: 'inline-flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Approve restock' : 'View only — approval permission disabled'}
                                  onClick={() => onInspectQuarantine(q.id, true)}
                                >
                                  Approve &amp; Credit
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-danger-tint btn--xs"
                                  disabled={!canApprove}
                                  title={canApprove ? 'Reject and scrap' : 'View only — approval permission disabled'}
                                  onClick={() => onInspectQuarantine(q.id, false)}
                                >
                                  Reject
                                </button>
                              </div>
                            ) : (
                              <span className="muted">Reviewed</span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '0 14px 12px' }}>
            <PaginationBar
              page={qrnPg.page}
              totalPages={qrnPg.totalPages}
              totalItems={qrnPg.totalItems}
              pageSize={qrnPg.pageSize}
              onPageChange={qrnPg.setPage}
            />
          </div>
        </div>
      )}

      {view === 'ledger' && (
        <div className="glass-panel">
          <div className="panel-head" style={{ flexWrap: 'wrap', gap: 8 }}>
            <h2 className="panel-title">Stock Movement Ledger ({activeShop.shop_id})</h2>
            <input
              type="text"
              className="input input--sm"
              style={{ flex: '1 1 200px', maxWidth: 260 }}
              placeholder="Search medicine, batch, ref..."
              value={search}
              onChange={e => handleSearchChange(e.target.value, 'ledger')}
            />
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Ref Doc</th>
                  <th>Medicine &amp; Batch</th>
                  <th className="num">In (Str)</th>
                  <th className="num">Out (Str)</th>
                  <th className="num">Balance (Str)</th>
                </tr>
              </thead>
              <tbody>
                {ledgerPg.pageItems.length === 0 ? (
                  <tr><td colSpan={6} className="empty-cell">No stock ledger entries yet.</td></tr>
                ) : (
                  ledgerPg.pageItems.map(l => {
                    const med = db.medicines.find(m => m.name === l.medicine_name);
                    const inStr = med ? toStrips(l.qty_in_base, med) : l.qty_in_base;
                    const outStr = med ? toStrips(l.qty_out_base, med) : l.qty_out_base;
                    const balStr = med ? toStrips(l.balance_base, med) : l.balance_base;
                    return (
                      <tr key={l.id}>
                        <td data-label="Date" className="secondary date-nowrap">{fmtDate(l.date)}</td>
                        <td data-label="Ref Doc" className="mono cell-title">{l.ref_doc}</td>
                        <td data-label="Medicine">
                          <div className="cell-title">{l.medicine_name}</div>
                          <div className="cell-sub mono">{l.batch_no}</div>
                        </td>
                        <td data-label="In" className="num text-ok">{l.qty_in_base > 0 ? `+${inStr} Str` : '—'}</td>
                        <td data-label="Out" className="num text-danger">{l.qty_out_base > 0 ? `-${outStr} Str` : '—'}</td>
                        <td data-label="Balance" className="num cell-title">{balStr} Str</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div style={{ padding: '0 14px 12px' }}>
            <PaginationBar
              page={ledgerPg.page}
              totalPages={ledgerPg.totalPages}
              totalItems={ledgerPg.totalItems}
              pageSize={ledgerPg.pageSize}
              onPageChange={ledgerPg.setPage}
            />
          </div>
        </div>
      )}

      {/* Medicine 360° Stock & History Modal */}
      {inspectMed && (() => {
        const med = inspectDetail?.medicine || db.medicines.find(x => x.id === inspectMed.id) || inspectMed;
        const tps = Math.max(1, Number(med.tabs_per_strip) || 1);
        const tpc = tabsPerCarton(med);
        const medBatches = inspectDetail?.batches || db.batches.filter(b => b.shop_id === activeShop.shop_id && b.medicine_id === med.id);
        const activeSelectedBatch = medBatches.find(b => b.id === selectedBatchId) || null;
        const displayPtr = activeSelectedBatch
          ? round2((Number(activeSelectedBatch.pts_per_base) || 0) * tps)
          : round2(med.ptr_per_strip);
        const displayCost = activeSelectedBatch
          ? round2((Number(activeSelectedBatch.cost_per_base) || 0) * tps)
          : null;
        const validBaseStock = medBatches
          .filter(b => getExpiryStatus(b.expiry_date).code !== 'EXPIRED')
          .reduce((s, b) => s + getBatchTotalBase(b, med), 0);

        let purchaseHistory = [];
        let totalPurStrips = 0;
        let totalPurAmount = 0;
        if (inspectDetail?.purchaseHistory) {
          purchaseHistory = inspectDetail.purchaseHistory;
          purchaseHistory.forEach(r => {
            totalPurStrips += (r.rec || 0) + (r.free || 0);
            totalPurAmount += r.amount || 0;
          });
        } else {
          db.purchases
            .filter(p => p.shop_id === activeShop.shop_id)
            .forEach(p => {
              (p.items || []).forEach(it => {
                if (it.medicine_id === med.id || it.medicine_name === med.name) {
                  const strQty = (it.received_strips || 0) + (it.free_strips || 0);
                  totalPurStrips += strQty;
                  totalPurAmount += it.amount || 0;
                  purchaseHistory.push({
                    date: p.date,
                    id: p.id,
                    supplier: p.supplier_name,
                    batch_no: it.batch_no,
                    rec: it.received_strips || 0,
                    free: it.free_strips || 0,
                    rate: it.rate_per_strip || 0,
                    amount: it.amount || 0
                  });
                }
              });
            });
        }

        let salesHistory = [];
        let totalSoldBase = 0;
        let totalSoldAmount = 0;
        if (inspectDetail?.salesHistory) {
          salesHistory = inspectDetail.salesHistory;
          salesHistory.forEach(r => {
            totalSoldBase += r.base_qty || 0;
            totalSoldAmount += r.amount || 0;
          });
        } else {
          db.sales_invoices
            .filter(inv => inv.shop_id === activeShop.shop_id && inv.status !== 'REVERSED')
            .forEach(inv => {
              (inv.items || []).forEach(it => {
                if (it.medicine_id === med.id || it.medicine_name === med.name) {
                  totalSoldBase += it.base_qty || 0;
                  totalSoldAmount += it.amount || 0;
                  salesHistory.push({
                    date: inv.date,
                    id: inv.id,
                    customer: inv.party_name,
                    batch_no: it.batch_no,
                    base_qty: it.base_qty || 0,
                    rate_per_base: it.rate_per_base || 0,
                    amount: it.amount || 0
                  });
                }
              });
            });
        }

        const medBatchIds = new Set(medBatches.map(b => b.id));
        const allMedLedger = inspectDetail?.recentLedger || db.stock_ledger
          .filter(l => l.shop_id === activeShop.shop_id && (medBatchIds.has(l.batch_id) || l.medicine_name === med.name));
        const directInBase = inspectDetail?.directInBase !== undefined
          ? inspectDetail.directInBase
          : allMedLedger
              .filter(l => (l.ref_doc === 'DIRECT-STOCK' || l.ref_doc === 'BATCH-STOCK' || String(l.ref_doc).startsWith('OPENING')) && Number(l.qty_in_base) > 0)
              .reduce((s, l) => s + Number(l.qty_in_base || 0), 0);
        const directInStrips = round2(directInBase / Math.max(1, med.tabs_per_strip));
        const totalInStrips = round2(totalPurStrips + directInStrips);
        const validStrips = toStrips(validBaseStock, med);
        const soldStrips = toStrips(totalSoldBase, med);
        const minAlertStrips = toStrips(med.min_base_qty, med);
        const recentLedger = allMedLedger.slice(0, 12);

        return (
          <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) closeInspect(); }}>
            <div className="modal" style={{ maxWidth: 820 }}>
              <div className="modal-head">
                <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                  <h3 className="panel-title">{med.name}</h3>
                  <div className="cell-sub mono" style={{ wordBreak: 'break-word' }}>
                    {med.brand} · Rack {med.rack_id} · HSN {med.hsn} · GST {med.gst_rate}% · 1C={med.strips_per_box}S ({tpc} {med.base_unit}s)
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-glass btn--xs"
                    onClick={() => printElementNode(medPrintRef.current)}
                  >
                    Print
                  </button>
                  {!isSuper && (
                    <>
                      {onOpenAddStock && (
                        <button
                          type="button"
                          className="btn btn-tint btn--xs"
                          disabled={!canEditInv}
                          title={canEditInv ? 'Add stock batch' : 'View only — permission disabled by Super Admin'}
                          onClick={() => {
                            closeInspect();
                            onOpenAddStock(med);
                          }}
                        >
                          + Add Stock / Expiry
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-glass btn--xs"
                        disabled={!canEditInv}
                        title={canEditInv ? 'Edit medicine master' : 'View only — permission disabled by Super Admin'}
                        onClick={() => {
                          closeInspect();
                          onOpenEditMedicine(med);
                        }}
                      >
                        Edit Master
                      </button>
                    </>
                  )}
                  <RedCloseButton onClick={closeInspect} size="xs" />
                </div>
              </div>

              <div className="modal-body stack-md" style={{ maxHeight: '78vh', overflowY: 'auto' }}>
                <div className="kpi-grid">
                  <div className="kpi-card">
                    <div className="kpi-label">Saleable Stock</div>
                    <div className="kpi-val">{validStrips} Str</div>
                    <div className="kpi-sub">
                      {formatStripQty(validBaseStock, med)} · Min Alert {minAlertStrips} Str
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Total Stock Added</div>
                    <div className="kpi-val text-accent">{totalInStrips} Str</div>
                    <div className="kpi-sub">
                      {purchaseHistory.length > 0 && directInStrips > 0
                        ? `${totalPurStrips} Str Purchased (${fmtINR(totalPurAmount)}) + ${directInStrips} Str Direct`
                        : purchaseHistory.length > 0
                          ? `${fmtINR(totalPurAmount)} across ${purchaseHistory.length} bill(s)`
                          : directInStrips > 0
                            ? `${directInStrips} Str via Direct Batch Entry`
                            : 'No stock additions yet'}
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label">Total Sold</div>
                    <div className="kpi-val">{soldStrips} Str</div>
                    <div className="kpi-sub">
                      {fmtINR(totalSoldAmount)} across {salesHistory.length} bill(s)
                    </div>
                  </div>
                  <div className="kpi-card">
                    <div className="kpi-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <span>{activeSelectedBatch ? `Standard Price (${activeSelectedBatch.batch_no})` : 'Standard Pricing'}</span>
                      {activeSelectedBatch && (
                        <button
                          type="button"
                          className="btn-link"
                          style={{ fontSize: 10.5 }}
                          onClick={() => setSelectedBatchId(null)}
                        >
                          Master
                        </button>
                      )}
                    </div>
                    <div className="kpi-val">{fmtINR(displayPtr)}</div>
                    <div className="kpi-sub">
                      PTR / Strip · MRP {fmtINR(med.mrp_per_strip)}
                      {canViewCost && displayCost !== null ? ` · Cost ${fmtINR(displayCost)}` : ''}
                    </div>
                  </div>
                </div>

                <div>
                  <div className="label" style={{ marginBottom: 6 }}>
                    Active Batches ({medBatches.length}) <span className="secondary" style={{ fontWeight: 400 }}>— click any batch to see its Standard Price</span>
                  </div>
                  <div className="table-wrap">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>Batch</th>
                          <th>Expiry</th>
                          <th className="num">PTR / Strip</th>
                          <th className="num">Pack Stock</th>
                          <th className="num">Total Strips</th>
                        </tr>
                      </thead>
                      <tbody>
                        {medBatches.length === 0 ? (
                          <tr><td colSpan={5} className="empty-cell">No batches currently in inventory.</td></tr>
                        ) : (
                          medBatches.map(b => {
                            const st = getExpiryStatus(b.expiry_date);
                            const tot = getBatchTotalBase(b, med);
                            const batchPtr = round2((Number(b.pts_per_base) || 0) * tps);
                            const isPicked = b.id === activeSelectedBatch?.id;
                            const bAgo = fmtAddedAgo(b.created_at);
                            return (
                              <tr
                                key={b.id}
                                onClick={() => setSelectedBatchId(isPicked ? null : b.id)}
                                style={{
                                  cursor: 'pointer',
                                  background: isPicked ? 'rgba(13, 148, 136, 0.14)' : undefined
                                }}
                              >
                                <td data-label="Batch" className="mono cell-title">
                                  {b.batch_no}
                                  {bAgo && (
                                    <span className={`badge ${bAgo === 'Just added' ? 'badge--accent' : 'badge--neutral'}`} style={{ marginLeft: 6 }}>
                                      {bAgo}
                                    </span>
                                  )}
                                  {isPicked && <span className="badge badge--accent" style={{ marginLeft: 6 }}>Selected</span>}
                                </td>
                                <td data-label="Expiry" className="date-nowrap">{fmtDate(b.expiry_date)} <span className={`badge ${st.badge}`}>{st.label}</span></td>
                                <td data-label="PTR / Strip" className="num cell-title">{fmtINR(batchPtr)}</td>
                                <td data-label="Stock" className="num">{formatStripQty(tot, med)}</td>
                                <td data-label="Total Strips" className="num cell-title">{toStrips(tot, med)} Str</td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="grid-2">
                  <div>
                    <div className="label" style={{ marginBottom: 6 }}>Purchased From Suppliers ({purchaseHistory.length})</div>
                    <div className="table-wrap">
                      <table className="tbl">
                        <thead>
                          <tr>
                            <th>Supplier &amp; Date</th>
                            <th>Batch</th>
                            <th className="num">Strips</th>
                            <th className="num">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {purchaseHistory.length === 0 ? (
                            <tr><td colSpan={4} className="empty-cell">No purchase records yet.</td></tr>
                          ) : (
                            purchaseHistory.map((r, i) => (
                              <tr key={i}>
                                <td data-label="Supplier">
                                  <div className="cell-title">{r.supplier}</div>
                                  <div className="cell-sub mono date-nowrap">{fmtDate(r.date)} · {r.id}</div>
                                </td>
                                <td data-label="Batch" className="mono">{r.batch_no}</td>
                                <td data-label="Strips" className="num">{r.rec}{r.free > 0 ? `+${r.free}` : ''} Str</td>
                                <td data-label="Amount" className="num cell-title">{fmtINR(r.amount)}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <div className="label" style={{ marginBottom: 6 }}>Sold To Customers ({salesHistory.length})</div>
                    <div className="table-wrap">
                      <table className="tbl">
                        <thead>
                          <tr>
                            <th>Customer &amp; Date</th>
                            <th>Batch</th>
                            <th className="num">Qty (Strips)</th>
                            <th className="num">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {salesHistory.length === 0 ? (
                            <tr><td colSpan={4} className="empty-cell">No customer sales yet.</td></tr>
                          ) : (
                            salesHistory.map((r, i) => (
                              <tr key={i}>
                                <td data-label="Customer">
                                  <div className="cell-title">{r.customer}</div>
                                  <div className="cell-sub mono date-nowrap">{fmtDate(r.date)} · {r.id}</div>
                                </td>
                                <td data-label="Batch" className="mono">{r.batch_no}</td>
                                <td data-label="Qty" className="num">{toStrips(r.base_qty, med)} Str</td>
                                <td data-label="Amount" className="num cell-title">{fmtINR(r.amount)}</td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="label" style={{ marginBottom: 6 }}>Recent Stock Movements</div>
                  <div className="table-wrap">
                    <table className="tbl">
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Ref Doc</th>
                          <th>Batch</th>
                          <th className="num">In</th>
                          <th className="num">Out</th>
                          <th className="num">Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentLedger.length === 0 ? (
                          <tr><td colSpan={6} className="empty-cell">No ledger movements logged yet.</td></tr>
                        ) : (
                          recentLedger.map(l => (
                            <tr key={l.id}>
                              <td data-label="Date" className="secondary date-nowrap">{fmtDate(l.date)}</td>
                              <td data-label="Ref Doc" className="mono cell-title">{l.ref_doc}</td>
                              <td data-label="Batch" className="mono">{l.batch_no}</td>
                              <td data-label="In" className="num text-ok">{l.qty_in_base > 0 ? `+${l.qty_in_base}` : '—'}</td>
                              <td data-label="Out" className="num text-danger">{l.qty_out_base > 0 ? `-${l.qty_out_base}` : '—'}</td>
                              <td data-label="Balance" className="num cell-title">{l.balance_base}</td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {/* Hidden Unified A4 Print Sheet for Medicine Report */}
              <div ref={medPrintRef} className="print-only-sheet invoice-sheet">
                <PrintHeader
                  shopId={activeShop.shop_id}
                  title="Medicine Stock & Movement Report"
                  docNo={med.rack_id}
                  date={fmtDate(today)}
                  extraLines={[`HSN: ${med.hsn} · GST: ${med.gst_rate}%`]}
                />

                <div className="inv-party-box">
                  <div>
                    <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#64748B' }}>Medicine</div>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{med.name}</div>
                    <div style={{ color: '#475569' }}>{med.brand} · 1C = {med.strips_per_box}S ({tpc} {med.base_unit}s)</div>
                    <div className="mono" style={{ fontSize: 11 }}>Barcode: {med.barcode || '—'} · Rack: {med.rack_id}</div>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#64748B' }}>Saleable Stock</div>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>{validStrips} Str ({formatStripQty(validBaseStock, med)})</div>
                    <div style={{ fontSize: 11, color: '#475569' }}>PTR {fmtINR(med.ptr_per_strip)} · MRP {fmtINR(med.mrp_per_strip)}</div>
                  </div>
                </div>

                <div className="inv-summary-strip">
                  <div className="inv-summary-box">
                    <div style={{ fontSize: 10, color: '#64748B' }}>Saleable Stock</div>
                    <strong>{validStrips} Str</strong>
                  </div>
                  <div className="inv-summary-box">
                    <div style={{ fontSize: 10, color: '#64748B' }}>Total Stock Added</div>
                    <strong>{totalInStrips} Str ({fmtINR(totalPurAmount)})</strong>
                  </div>
                  <div className="inv-summary-box">
                    <div style={{ fontSize: 10, color: '#64748B' }}>Sold</div>
                    <strong>{soldStrips} Str ({fmtINR(totalSoldAmount)})</strong>
                  </div>
                  <div className="inv-summary-box">
                    <div style={{ fontSize: 10, color: '#64748B' }}>Low Alert</div>
                    <strong>{minAlertStrips} Str</strong>
                  </div>
                </div>

                <div style={{ fontWeight: 700, fontSize: 11, marginBottom: 4 }}>Active Batches</div>
                <table className="inv-table">
                  <thead>
                    <tr>
                      <th>Batch</th>
                      <th>Expiry</th>
                      <th className="num">PTR / Str</th>
                      <th className="num">Pack Stock</th>
                      <th className="num">Total Strips</th>
                    </tr>
                  </thead>
                  <tbody>
                    {medBatches.length === 0 ? (
                      <tr><td colSpan={5} style={{ textAlign: 'center' }}>No active batches.</td></tr>
                    ) : (
                      medBatches.map(b => {
                        const tot = getBatchTotalBase(b, med);
                        const batchPtr = round2((Number(b.pts_per_base) || 0) * tps);
                        return (
                          <tr key={b.id}>
                            <td className="mono">{b.batch_no}</td>
                            <td className="date-nowrap">{fmtDate(b.expiry_date)}</td>
                            <td className="num">{fmtINR(batchPtr)}</td>
                            <td className="num">{formatStripQty(tot, med)}</td>
                            <td className="num" style={{ fontWeight: 700 }}>{toStrips(tot, med)} Str</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>

                {purchaseHistory.length > 0 && (
                  <>
                    <div style={{ fontWeight: 700, fontSize: 11, marginBottom: 4 }}>Purchased From Suppliers</div>
                    <table className="inv-table">
                      <thead>
                        <tr>
                          <th>Date / Ref</th>
                          <th>Supplier</th>
                          <th>Batch</th>
                          <th className="num">Strips</th>
                          <th className="num">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {purchaseHistory.map((r, i) => (
                          <tr key={i}>
                            <td className="mono date-nowrap">{fmtDate(r.date)} · {r.id}</td>
                            <td>{r.supplier}</td>
                            <td className="mono">{r.batch_no}</td>
                            <td className="num">{r.rec}{r.free > 0 ? `+${r.free}F` : ''} Str</td>
                            <td className="num" style={{ fontWeight: 700 }}>{fmtINR(r.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}

                {salesHistory.length > 0 && (
                  <>
                    <div style={{ fontWeight: 700, fontSize: 11, marginBottom: 4 }}>Sold To Customers</div>
                    <table className="inv-table">
                      <thead>
                        <tr>
                          <th>Date / Ref</th>
                          <th>Customer</th>
                          <th>Batch</th>
                          <th className="num">Qty ({med.base_unit})</th>
                          <th className="num">Amount</th>
                        </tr>
                      </thead>
                      <tbody>
                        {salesHistory.map((r, i) => (
                          <tr key={i}>
                            <td className="mono date-nowrap">{fmtDate(r.date)} · {r.id}</td>
                            <td>{r.customer}</td>
                            <td className="mono">{r.batch_no}</td>
                            <td className="num">{r.base_qty} ({(r.base_qty / med.tabs_per_strip).toFixed(1)} Str)</td>
                            <td className="num" style={{ fontWeight: 700 }}>{fmtINR(r.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 18, fontSize: 11, color: '#475569' }}>
                  <div className="date-nowrap">Generated on {fmtDate(today)}</div>
                  <div style={{ fontWeight: 600, color: '#0F172A' }}>For {activeShop.name} — Authorized Signatory</div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Hidden Unified A4 Print Sheet for Inventory View */}
      <div ref={stockPrintRef} className="print-only-sheet invoice-sheet">
        <PrintHeader
          shopId={activeShop.shop_id}
          title={
            view === 'batches'
              ? 'Batch Stock Report'
              : view === 'master'
                ? 'Medicine Master List'
                : view === 'quarantine'
                  ? 'Quarantine Return Report'
                  : 'Stock Movement Ledger'
          }
          docNo={activeShop.shop_id}
          date={today}
        />

        {view === 'batches' && (
          <table className="inv-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Medicine &amp; Rack</th>
                <th>Batch</th>
                <th>Expiry</th>
                <th className="num">Available Stock</th>
                <th className="num">Total Strips</th>
                <th className="num">PTR / Strip</th>
              </tr>
            </thead>
            <tbody>
              {filteredBatches.length === 0 ? (
                <tr><td colSpan={7} style={{ textAlign: 'center' }}>No batches found.</td></tr>
              ) : (
                filteredBatches.map(({ b, med, totalBase }, idx) => (
                  <tr key={b.id}>
                    <td>{idx + 1}</td>
                    <td style={{ fontWeight: 600 }}>{med.name} ({med.rack_id})</td>
                    <td className="mono">{b.batch_no}</td>
                    <td className="date-nowrap">{fmtDate(b.expiry_date)}</td>
                    <td className="num">{formatStripQty(totalBase, med)}</td>
                    <td className="num">{toStrips(totalBase, med)} Str</td>
                    <td className="num">{fmtINR(round2((b.pts_per_base || 0) * Math.max(1, Number(med.tabs_per_strip) || 1)))}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}

        {view === 'master' && (
          <table className="inv-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Medicine &amp; Brand</th>
                <th>Rack</th>
                <th>Pack Rule</th>
                <th>HSN / GST</th>
                <th className="num">PTR / Str</th>
                <th className="num">MRP / Str</th>
              </tr>
            </thead>
            <tbody>
              {db.medicines.map((m, idx) => (
                <tr key={m.id}>
                  <td>{idx + 1}</td>
                  <td style={{ fontWeight: 600 }}>{m.name} ({m.brand})</td>
                  <td className="mono">{m.rack_id}</td>
                  <td className="mono">1C = {m.strips_per_box}S × {m.tabs_per_strip}T</td>
                  <td className="mono">{m.hsn} · {m.gst_rate}%</td>
                  <td className="num">{fmtINR(m.ptr_per_strip)}</td>
                  <td className="num">{fmtINR(m.mrp_per_strip)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {view === 'quarantine' && (
          <table className="inv-table">
            <thead>
              <tr>
                <th>Return / Inv</th>
                <th>Customer</th>
                <th>Medicine &amp; Batch</th>
                <th className="num">Qty (Strips)</th>
                <th className="num">Credit</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {shopQuarantine.map(q => {
                const med = db.medicines.find(m => m.id === q.medicine_id);
                const qtyStr = med ? toStrips(q.qty_base, med) : round2(q.qty_base / 10);
                return (
                  <tr key={q.id}>
                    <td className="mono">{q.return_id} / {q.sales_invoice_id}</td>
                    <td>{q.party_name}</td>
                    <td>{q.medicine_name} ({q.batch_no})</td>
                    <td className="num">{qtyStr} Str</td>
                    <td className="num">{fmtINR(q.credit_amount)}</td>
                    <td>{q.status}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {view === 'ledger' && (
          <table className="inv-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Ref Doc</th>
                <th>Medicine &amp; Batch</th>
                <th className="num">In (Str)</th>
                <th className="num">Out (Str)</th>
                <th className="num">Balance (Str)</th>
              </tr>
            </thead>
            <tbody>
              {shopLedger.map(l => {
                const med = db.medicines.find(m => m.name === l.medicine_name);
                const inStr = med ? toStrips(l.qty_in_base, med) : l.qty_in_base;
                const outStr = med ? toStrips(l.qty_out_base, med) : l.qty_out_base;
                const balStr = med ? toStrips(l.balance_base, med) : l.balance_base;
                return (
                  <tr key={l.id}>
                    <td className="date-nowrap">{fmtDate(l.date)}</td>
                    <td className="mono">{l.ref_doc}</td>
                    <td>{l.medicine_name} ({l.batch_no})</td>
                    <td className="num">{l.qty_in_base > 0 ? `+${inStr} Str` : '—'}</td>
                    <td className="num">{l.qty_out_base > 0 ? `-${outStr} Str` : '—'}</td>
                    <td className="num">{balStr} Str</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 18, fontSize: 11, color: '#475569' }}>
          <div>Printed from {activeShop.name}</div>
          <div style={{ fontWeight: 600, color: '#0F172A' }}>Authorized Signatory</div>
        </div>
      </div>
    </div>
  );
}
