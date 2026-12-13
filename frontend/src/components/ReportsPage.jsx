import React, { useEffect, useRef, useState } from 'react';
import { fmtDate, getTodayStr, addDays, fmtINR } from '../utils/pharmaMath';
import { apiRequest } from '../utils/api';
import { printElementNode } from '../utils/printDoc';
import { hasPerm } from '../utils/permissions';
import PrintHeader from './PrintHeader';
import PaginationBar, { usePagination } from './PaginationBar';
import CardDetailModal from './CardDetailModal';

export default function ReportsPage({ activeShop, user, onOpenDoc, onToast }) {
  const isSuper = user?.role === 'SUPERADMIN';
  const canPrintReport = !user || isSuper || hasPerm(user, 'view_reports');
  const today = getTodayStr();
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(today);
  const [tab, setTab] = useState('sales'); // 'sales' | 'purchase' | 'gst'
  const [page, setPage] = useState(1);
  const [report, setReport] = useState({ salesRows: [], purchaseRows: [], hsnSummary: [], summary: null, pagination: null });
  const [loading, setLoading] = useState(false);
  const [cardModal, setCardModal] = useState(null); // 'sales' | 'output_gst' | 'purchase' | 'input_gst'
  const printRef = useRef(null);

  async function loadReports(targetPage = page) {
    setLoading(true);
    try {
      const data = await apiRequest(
        `/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&tab=${encodeURIComponent(tab)}&page=${targetPage}&limit=12`
      );
      setReport(data);
    } catch (err) {
      onToast(err.message, 'err');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadReports(page);
  }, [from, to, tab, page]);

  async function handlePrintReport() {
    try {
      if ((report.pagination?.[tab]?.totalPages || 1) > 1) {
        const fullData = await apiRequest(
          `/reports?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&export=all`
        );
        setReport(fullData);
        setTimeout(() => printElementNode(printRef.current), 60);
      } else {
        printElementNode(printRef.current);
      }
    } catch (err) {
      onToast(err.message, 'err');
    }
  }

  const sum = report.summary;
  const postedSales = report.salesRows.filter(r => r.status !== 'REVERSED');
  const salesTotal = sum ? sum.salesTotal : postedSales.reduce((s, r) => s + r.total, 0);
  const salesTaxable = sum ? sum.salesTaxable : postedSales.reduce((s, r) => s + r.subtotal, 0);
  const salesGst = sum ? sum.salesGst : postedSales.reduce((s, r) => s + r.total_gst, 0);
  const salesCountSum = sum ? sum.salesCount : postedSales.length;

  const purTotal = sum ? sum.purTotal : report.purchaseRows.reduce((s, r) => s + r.total, 0);
  const purTaxable = sum ? sum.purTaxable : report.purchaseRows.reduce((s, r) => s + r.subtotal, 0);
  const purGst = sum ? sum.purGst : report.purchaseRows.reduce((s, r) => s + r.total_gst, 0);
  const purCountSum = sum ? sum.purCount : report.purchaseRows.length;

  const clientSalesPg = usePagination(report.salesRows || [], 12);
  const clientPurPg = usePagination(report.purchaseRows || [], 12);
  const clientHsnPg = usePagination(report.hsnSummary || [], 12);
  const wrapPg = (srv, rows, clientPg) =>
    srv ? { page: srv.page, totalPages: srv.totalPages, totalItems: srv.totalItems, pageSize: srv.limit, pageItems: rows, setPage } : clientPg;

  const salesPg = wrapPg(report.pagination?.sales, report.salesRows || [], clientSalesPg);
  const purPg = wrapPg(report.pagination?.purchase, report.purchaseRows || [], clientPurPg);
  const hsnPg = wrapPg(report.pagination?.gst, report.hsnSummary || [], clientHsnPg);

  return (
    <div className="container stack-md">
      <div className="toolbar">
        <div className="seg-group">
          <button type="button" className={`seg-btn ${tab === 'sales' ? 'active' : ''}`} onClick={() => { setTab('sales'); setPage(1); }}>
            Sales Register ({salesPg.totalItems})
          </button>
          <button type="button" className={`seg-btn ${tab === 'purchase' ? 'active' : ''}`} onClick={() => { setTab('purchase'); setPage(1); }}>
            Purchase Register ({purPg.totalItems})
          </button>
          <button type="button" className={`seg-btn ${tab === 'gst' ? 'active' : ''}`} onClick={() => { setTab('gst'); setPage(1); }}>
            GST / HSN Summary ({hsnPg.totalItems})
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="date" className="input input--sm" style={{ width: 135 }} value={from} onChange={e => { setFrom(e.target.value); setPage(1); }} />
          <span className="muted" style={{ fontSize: 12 }}>to</span>
          <input type="date" className="input input--sm" style={{ width: 135 }} value={to} onChange={e => { setTo(e.target.value); setPage(1); }} />
          <button
            type="button"
            className="btn btn-glass btn--sm"
            disabled={!canPrintReport}
            title={canPrintReport ? 'Print GST report' : 'View only — report export permission disabled'}
            onClick={handlePrintReport}
          >
            Print Report
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => { setTab('sales'); setCardModal('sales'); }}>
          <div className="kpi-label">Net Sales (Posted)</div>
          <div className="kpi-val text-accent">{fmtINR(salesTotal)}</div>
          <div className="kpi-sub">Taxable {fmtINR(salesTaxable)}</div>
        </div>
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => { setTab('gst'); setCardModal('output_gst'); }}>
          <div className="kpi-label">Output GST</div>
          <div className="kpi-val">{fmtINR(salesGst)}</div>
          <div className="kpi-sub">{salesCountSum} invoices</div>
        </div>
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => { setTab('purchase'); setCardModal('purchase'); }}>
          <div className="kpi-label">Total Purchases</div>
          <div className="kpi-val">{fmtINR(purTotal)}</div>
          <div className="kpi-sub">Taxable {fmtINR(purTaxable)}</div>
        </div>
        <div role="button" tabIndex={0} className="kpi-card kpi-card--clickable" onClick={() => { setTab('purchase'); setCardModal('input_gst'); }}>
          <div className="kpi-label">Input GST Credit</div>
          <div className="kpi-val text-ok">{fmtINR(purGst)}</div>
          <div className="kpi-sub">{purCountSum} purchase bills</div>
        </div>
      </div>

      <div className="glass-panel">
        <div className="panel-head">
          <h2 className="panel-title">
            {tab === 'sales' ? 'Sales Register' : tab === 'purchase' ? 'Purchase Register' : 'GST / HSN Summary'}
          </h2>
          {loading && <span className="muted" style={{ fontSize: 12 }}>Loading...</span>}
        </div>
        <div className="table-wrap">
          {tab === 'sales' && (
            <table className="tbl">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Customer</th>
                  <th>Tax Type</th>
                  <th className="num">Taxable</th>
                  <th className="num">GST</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {salesPg.pageItems.length === 0 ? (
                  <tr><td colSpan={6} className="empty-cell">No sales in selected date range.</td></tr>
                ) : (
                  salesPg.pageItems.map(r => (
                    <tr
                      key={r.id}
                      style={onOpenDoc ? { cursor: 'pointer' } : undefined}
                      onClick={() => onOpenDoc && onOpenDoc({ ...r, docType: 'SALE' })}
                    >
                      <td data-label="Invoice #" className="mono cell-title">
                        {r.id}{' '}
                        {r.status === 'REVERSED' && <span className="badge badge--danger">REV</span>}
                        <div className="cell-sub date-nowrap">{fmtDate(r.date)}</div>
                      </td>
                      <td data-label="Customer">{r.party_name}</td>
                      <td data-label="GST Type" className="mono">{r.gst_type}</td>
                      <td data-label="Taxable" className="num">{fmtINR(r.subtotal)}</td>
                      <td data-label="GST" className="num">{fmtINR(r.total_gst)}</td>
                      <td data-label="Total" className="num cell-title">{fmtINR(r.total)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {tab === 'purchase' && (
            <table className="tbl">
              <thead>
                <tr>
                  <th>Purchase #</th>
                  <th>Supplier</th>
                  <th>Tax Type</th>
                  <th className="num">Taxable</th>
                  <th className="num">Input GST</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {purPg.pageItems.length === 0 ? (
                  <tr><td colSpan={6} className="empty-cell">No purchases in selected date range.</td></tr>
                ) : (
                  purPg.pageItems.map(r => (
                    <tr
                      key={r.id}
                      style={onOpenDoc ? { cursor: 'pointer' } : undefined}
                      onClick={() => onOpenDoc && onOpenDoc({ ...r, docType: 'PURCHASE' })}
                    >
                      <td data-label="Purchase #" className="mono cell-title">
                        {r.id}
                        <div className="cell-sub date-nowrap">{fmtDate(r.date)} · {r.supplier_inv_no}</div>
                      </td>
                      <td data-label="Supplier">{r.supplier_name}</td>
                      <td data-label="GST Type" className="mono">{r.gst_type}</td>
                      <td data-label="Taxable" className="num">{fmtINR(r.subtotal)}</td>
                      <td data-label="Input GST" className="num">{fmtINR(r.total_gst)}</td>
                      <td data-label="Total" className="num cell-title">{fmtINR(r.total)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}

          {tab === 'gst' && (
            <table className="tbl">
              <thead>
                <tr>
                  <th>HSN Code</th>
                  <th className="num">GST %</th>
                  <th className="num">Base Qty</th>
                  <th className="num">Taxable</th>
                  <th className="num">CGST</th>
                  <th className="num">SGST</th>
                  <th className="num">IGST</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {hsnPg.pageItems.length === 0 ? (
                  <tr><td colSpan={8} className="empty-cell">No GST tax lines in selected range.</td></tr>
                ) : (
                  hsnPg.pageItems.map((h, i) => (
                    <tr key={i}>
                      <td data-label="HSN" className="mono cell-title">{h.hsn}</td>
                      <td data-label="GST %" className="num">{h.gst_rate}%</td>
                      <td data-label="Qty" className="num">{h.qty_base}</td>
                      <td data-label="Taxable" className="num">{fmtINR(h.taxable)}</td>
                      <td data-label="CGST" className="num">{fmtINR(h.cgst)}</td>
                      <td data-label="SGST" className="num">{fmtINR(h.sgst)}</td>
                      <td data-label="IGST" className="num">{fmtINR(h.igst)}</td>
                      <td data-label="Total" className="num cell-title">{fmtINR(h.total)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          )}
        </div>
        <div style={{ padding: '0 14px 12px' }}>
          {tab === 'sales' && (
            <PaginationBar page={salesPg.page} totalPages={salesPg.totalPages} totalItems={salesPg.totalItems} pageSize={salesPg.pageSize} onPageChange={salesPg.setPage} />
          )}
          {tab === 'purchase' && (
            <PaginationBar page={purPg.page} totalPages={purPg.totalPages} totalItems={purPg.totalItems} pageSize={purPg.pageSize} onPageChange={purPg.setPage} />
          )}
          {tab === 'gst' && (
            <PaginationBar page={hsnPg.page} totalPages={hsnPg.totalPages} totalItems={hsnPg.totalItems} pageSize={hsnPg.pageSize} onPageChange={hsnPg.setPage} />
          )}
        </div>
      </div>

      {/* Unified A4 Report Print Sheet */}
      <div ref={printRef} className="print-only-sheet invoice-sheet">
        <PrintHeader
          shopId={activeShop.shop_id}
          title={tab === 'sales' ? 'Sales GST Report' : tab === 'purchase' ? 'Purchase GST Report' : 'HSN Tax Summary Report'}
          docNo={`${fmtDate(from)} to ${fmtDate(to)}`}
          date={today}
        />

        <div className="inv-summary-strip">
          <div className="inv-summary-box">
            <div style={{ fontSize: 10, color: '#64748B' }}>Sales Taxable</div>
            <strong>{fmtINR(salesTaxable)}</strong>
          </div>
          <div className="inv-summary-box">
            <div style={{ fontSize: 10, color: '#64748B' }}>Output GST</div>
            <strong>{fmtINR(salesGst)}</strong>
          </div>
          <div className="inv-summary-box">
            <div style={{ fontSize: 10, color: '#64748B' }}>Purchase Taxable</div>
            <strong>{fmtINR(purTaxable)}</strong>
          </div>
          <div className="inv-summary-box">
            <div style={{ fontSize: 10, color: '#64748B' }}>Input GST</div>
            <strong>{fmtINR(purGst)}</strong>
          </div>
        </div>

        {tab === 'sales' && (
          <table className="inv-table">
            <thead>
              <tr>
                <th>Invoice #</th>
                <th>Date</th>
                <th>Customer</th>
                <th>Mode</th>
                <th className="num">Taxable</th>
                <th className="num">GST</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {report.salesRows.map(r => (
                <tr key={r.id}>
                  <td className="mono">{r.id} {r.status === 'REVERSED' ? '(REV)' : ''}</td>
                  <td className="date-nowrap">{fmtDate(r.date)}</td>
                  <td>{r.party_name}</td>
                  <td>{r.gst_type}</td>
                  <td className="num">{fmtINR(r.subtotal)}</td>
                  <td className="num">{fmtINR(r.total_gst)}</td>
                  <td className="num">{fmtINR(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'purchase' && (
          <table className="inv-table">
            <thead>
              <tr>
                <th>Pur #</th>
                <th>Date</th>
                <th>Supplier</th>
                <th>Sup Inv</th>
                <th className="num">Taxable</th>
                <th className="num">GST</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {report.purchaseRows.map(r => (
                <tr key={r.id}>
                  <td className="mono">{r.id}</td>
                  <td className="date-nowrap">{fmtDate(r.date)}</td>
                  <td>{r.supplier_name}</td>
                  <td className="mono">{r.supplier_inv_no}</td>
                  <td className="num">{fmtINR(r.subtotal)}</td>
                  <td className="num">{fmtINR(r.total_gst)}</td>
                  <td className="num">{fmtINR(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === 'gst' && (
          <table className="inv-table">
            <thead>
              <tr>
                <th>HSN</th>
                <th className="num">GST%</th>
                <th className="num">Qty Base</th>
                <th className="num">Taxable</th>
                <th className="num">CGST</th>
                <th className="num">SGST</th>
                <th className="num">IGST</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {report.hsnSummary.map((h, i) => (
                <tr key={i}>
                  <td className="mono">{h.hsn}</td>
                  <td className="num">{h.gst_rate}%</td>
                  <td className="num">{h.qty_base}</td>
                  <td className="num">{fmtINR(h.taxable)}</td>
                  <td className="num">{fmtINR(h.cgst)}</td>
                  <td className="num">{fmtINR(h.sgst)}</td>
                  <td className="num">{fmtINR(h.igst)}</td>
                  <td className="num">{fmtINR(h.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Reports Card Detail Popup */}
      <CardDetailModal
        open={Boolean(cardModal)}
        title={
          cardModal === 'sales'
            ? 'Posted Sales Summary'
            : cardModal === 'output_gst'
              ? 'Output GST & HSN Tax Breakdown'
              : cardModal === 'purchase'
                ? 'Purchase Register Breakdown'
                : cardModal === 'input_gst'
                  ? 'Input GST Credit Breakdown'
                  : ''
        }
        subtitle={`Period: ${fmtDate(from)} to ${fmtDate(to)}`}
        onClose={() => setCardModal(null)}
      >
        {(cardModal === 'sales' || cardModal === 'output_gst') && (
          <div className="stack-md">
            <div className="grid-3">
              <div className="glass-well" style={{ padding: '10px 12px' }}><div className="cell-sub">Invoices Count</div><strong>{salesCountSum}</strong></div>
              <div className="glass-well" style={{ padding: '10px 12px' }}><div className="cell-sub">Taxable Subtotal</div><strong>{fmtINR(salesTaxable)}</strong></div>
              <div className="glass-well" style={{ padding: '10px 12px' }}><div className="cell-sub">Total Output GST</div><strong className="text-accent">{fmtINR(salesGst)}</strong></div>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Invoice #</th><th>Customer</th><th>Tax Type</th><th className="num">GST</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {postedSales.slice(0, 20).map(r => (
                    <tr key={r.id} style={onOpenDoc ? { cursor: 'pointer' } : undefined} onClick={() => { if (onOpenDoc) { setCardModal(null); onOpenDoc({ ...r, docType: 'SALE' }); } }}>
                      <td data-label="Invoice #" className="mono cell-title">{r.id}<div className="cell-sub date-nowrap">{fmtDate(r.date)}</div></td>
                      <td data-label="Customer">{r.party_name}</td>
                      <td data-label="Tax" className="mono">{r.gst_type}</td>
                      <td data-label="GST" className="num">{fmtINR(r.total_gst)}</td>
                      <td data-label="Total" className="num cell-title">{fmtINR(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {(cardModal === 'purchase' || cardModal === 'input_gst') && (
          <div className="stack-md">
            <div className="grid-3">
              <div className="glass-well" style={{ padding: '10px 12px' }}><div className="cell-sub">Purchase Bills</div><strong>{purCountSum}</strong></div>
              <div className="glass-well" style={{ padding: '10px 12px' }}><div className="cell-sub">Taxable Purchase</div><strong>{fmtINR(purTaxable)}</strong></div>
              <div className="glass-well" style={{ padding: '10px 12px' }}><div className="cell-sub">Input GST Credit</div><strong className="text-ok">{fmtINR(purGst)}</strong></div>
            </div>
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Voucher #</th><th>Supplier</th><th>Tax Type</th><th className="num">Input GST</th><th className="num">Total</th></tr></thead>
                <tbody>
                  {(report.purchaseRows || []).slice(0, 20).map(r => (
                    <tr key={r.id} style={onOpenDoc ? { cursor: 'pointer' } : undefined} onClick={() => { if (onOpenDoc) { setCardModal(null); onOpenDoc({ ...r, docType: 'PURCHASE' }); } }}>
                      <td data-label="Voucher #" className="mono cell-title">{r.id}<div className="cell-sub date-nowrap">{fmtDate(r.date)}</div></td>
                      <td data-label="Supplier">{r.supplier_name}</td>
                      <td data-label="Tax" className="mono">{r.gst_type}</td>
                      <td data-label="Input GST" className="num text-ok">{fmtINR(r.total_gst)}</td>
                      <td data-label="Total" className="num cell-title">{fmtINR(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </CardDetailModal>
    </div>
  );
}
