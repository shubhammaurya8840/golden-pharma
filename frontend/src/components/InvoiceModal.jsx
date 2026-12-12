import React, { useRef } from 'react';
import { SHOPS } from '../data/seedData';
import { amountInWordsINR, fmtDate, fmtINR, round2, toStrips } from '../utils/pharmaMath';
import { printElementNode } from '../utils/printDoc';
import PrintHeader from './PrintHeader';

export default function InvoiceModal({ doc, parties, medicines = [], onClose }) {
  const sheetRef = useRef(null);
  if (!doc) return null;
  const isSale = doc.docType === 'SALE';
  const shop = SHOPS.find(s => s.shop_id === doc.shop_id) || SHOPS[0];
  const party = parties.find(p => p.id === (isSale ? doc.party_id : doc.supplier_id));
  const isIGST = doc.gst_type === 'IGST';
  const balDue = round2(doc.total - (doc.paid || 0));

  function handlePrint() {
    printElementNode(sheetRef.current);
  }

  return (
    <div className="backdrop" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal modal--wide">
        <div className="modal-head no-print">
          <h3 className="panel-title">
            {isSale ? 'A4 GST Tax Invoice' : 'Purchase Inward Voucher'} — {doc.id}
            {doc.status === 'REVERSED' && <span className="badge badge--danger" style={{ marginLeft: 8 }}>REVERSED</span>}
          </h3>
          <button type="button" className="btn btn-glass btn--xs" onClick={onClose}>Close</button>
        </div>

        <div ref={sheetRef} className="modal-body invoice-sheet">
          <PrintHeader
            shopId={shop.shop_id}
            title={isSale ? 'Tax Invoice (Wholesale)' : 'Purchase Voucher'}
            docNo={doc.id}
            date={doc.date}
            extraLines={[
              isSale && doc.due_date ? `Due Date: ${fmtDate(doc.due_date)}` : '',
              doc.supplier_inv_no ? `Sup Inv: ${doc.supplier_inv_no}` : ''
            ]}
          />

          <div
            style={{
              background: '#F8FAFC',
              border: '1px solid #CBD5E1',
              borderRadius: 8,
              padding: '10px 12px',
              marginBottom: 14,
              display: 'flex',
              justifyContent: 'space-between',
              gap: 12
            }}
          >
            <div>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#64748B' }}>
                {isSale ? 'Billed To' : 'Supplier'}
              </div>
              <div style={{ fontWeight: 700, fontSize: 13 }}>
                {party?.name || (isSale ? doc.party_name : doc.supplier_name)}
              </div>
              {party && (
                <>
                  <div className="secondary">{party.state} ({party.stateCode}) • Ph: {party.mobile}</div>
                  <div className="mono" style={{ fontSize: 11 }}>GSTIN: {party.gstin} • DL: {party.dlNo}</div>
                </>
              )}
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', color: '#64748B' }}>GST Mode</div>
              <div style={{ fontWeight: 700 }}>{doc.gst_type}</div>
            </div>
          </div>

          <div className="table-wrap">
          <table className="inv-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Medicine</th>
                <th>HSN</th>
                <th>Batch / Exp</th>
                {isSale ? (
                  <>
                    <th className="num">Ctn / Str</th>
                    <th className="num">Total Str</th>
                    <th className="num">Rate/Str</th>
                  </>
                ) : (
                  <>
                    <th className="num">Ord Str</th>
                    <th className="num">Rec Str</th>
                    <th className="num">Free Str</th>
                    <th className="num">Rate/Str</th>
                  </>
                )}
                <th className="num">Taxable</th>
                <th className="num">GST%</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {doc.items.map((it, idx) => (
                <tr key={idx}>
                  <td>{idx + 1}</td>
                  <td style={{ fontWeight: 600 }}>{it.medicine_name}</td>
                  <td className="mono">{it.hsn || '30049099'}</td>
                  <td className="mono date-nowrap">{it.batch_no} / {fmtDate(it.expiry_date)}</td>
                  {isSale ? (() => {
                    const med = medicines.find(m => m.id === it.medicine_id);
                    const tps = Math.max(1, Number(med?.tabs_per_strip) || 10);
                    const totStr = med ? toStrips(it.base_qty, med) : round2(Number(it.base_qty || 0) / tps);
                    const ratePerStr = round2(Number(it.rate_per_base || 0) * tps);
                    return (
                      <>
                        <td className="num mono">{it.cartons}C · {it.strips}S</td>
                        <td className="num">{totStr} Str</td>
                        <td className="num">{fmtINR(ratePerStr)}</td>
                      </>
                    );
                  })() : (
                    <>
                      <td className="num">{it.ordered_strips}</td>
                      <td className="num">{it.received_strips}</td>
                      <td className="num text-accent">{it.free_strips || 0}</td>
                      <td className="num">{fmtINR(it.rate_per_strip)}</td>
                    </>
                  )}
                  <td className="num">{fmtINR(it.taxable)}</td>
                  <td className="num">{it.gst_rate}%</td>
                  <td className="num" style={{ fontWeight: 700 }}>{fmtINR(it.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 11, color: '#475569', maxWidth: 420 }}>
              {isSale ? (
                <div style={{ color: '#0F172A', marginBottom: 4 }}>
                  <strong>Total Items Dispatched:</strong>{' '}
                  {doc.items.length} Line(s)
                </div>
              ) : (
                <div style={{ color: '#0F172A', marginBottom: 4 }}>
                  <strong>Total Strips Received (Paid + Free):</strong>{' '}
                  {doc.items.reduce((s, x) => s + (x.received_strips || 0) + (x.free_strips || 0), 0).toLocaleString('en-IN')} Strips
                </div>
              )}
              <div style={{ color: '#0F172A', marginBottom: 6 }}>
                <strong>Amount in Words:</strong> {amountInWordsINR(doc.total)}
              </div>
              <div>
                <strong>Declaration:</strong> Certified that Drug Licence numbers and batch details shown above are true and accurate under GST &amp; Drugs and Cosmetics Rules.
              </div>
              <div style={{ marginTop: 22, fontWeight: 600, color: '#0F172A' }}>
                For {shop.name} — Authorized Signatory
              </div>
            </div>

            <div style={{ width: 250, display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>Taxable Value:</span><strong className="num">{fmtINR(doc.subtotal)}</strong>
              </div>
              {isIGST ? (
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>IGST:</span><strong className="num">{fmtINR(doc.total_gst)}</strong>
                </div>
              ) : (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>CGST:</span><strong className="num">{fmtINR(doc.total_gst / 2)}</strong>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>SGST:</span><strong className="num">{fmtINR(doc.total_gst / 2)}</strong>
                  </div>
                </>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 14, fontWeight: 700, borderTop: '1px solid #94A3B8', paddingTop: 5, marginTop: 3 }}>
                <span>Grand Total:</span><span className="num">{fmtINR(doc.total)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569' }}>
                <span>Paid Now:</span><span className="num">{fmtINR(doc.paid || 0)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700 }}>
                <span>Balance to Khata:</span><span className="num">{fmtINR(balDue)}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="modal-foot no-print">
          <button type="button" className="btn btn-glass" onClick={onClose}>Close</button>
          <button type="button" className="btn btn-primary" onClick={handlePrint}>Print / Save PDF</button>
        </div>
      </div>
    </div>
  );
}
