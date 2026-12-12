import React from 'react';
import { SHOPS } from '../data/seedData';
import { fmtDate, getTodayStr } from '../utils/pharmaMath';

export default function PrintHeader({
  shopId,
  title,
  docNo,
  date = getTodayStr(),
  extraLines = []
}) {
  const shop = SHOPS.find(s => s.shop_id === shopId) || SHOPS[0];

  return (
    <div className="inv-top">
      <div>
        <div style={{ fontSize: 18, fontWeight: 700, letterSpacing: '-0.02em', color: '#0F172A' }}>
          {shop.name}
        </div>
        <div style={{ fontSize: 11.5, color: '#334155', marginTop: 2 }}>
          {shop.address}, {shop.state} ({shop.stateCode})
        </div>
        <div className="mono" style={{ fontSize: 11, color: '#334155', marginTop: 3 }}>
          Ph: {shop.phone} · GSTIN: {shop.gstin}
        </div>
        <div className="mono" style={{ fontSize: 11, color: '#334155' }}>
          DL No.1: {shop.dl_number_1} · DL No.2: {shop.dl_number_2}
        </div>
      </div>

      <div style={{ textAlign: 'right' }}>
        <div style={{ fontSize: 12.5, fontWeight: 700, textTransform: 'uppercase', color: '#0F766E', letterSpacing: '0.04em' }}>
          {title}
        </div>
        {docNo && (
          <div className="mono" style={{ fontSize: 15, fontWeight: 700, marginTop: 3, color: '#0F172A' }}>
            {docNo}
          </div>
        )}
        <div className="date-nowrap" style={{ fontSize: 11.5, color: '#475569', marginTop: 2 }}>Date: {fmtDate(date)}</div>
        {extraLines.filter(Boolean).map((line, i) => (
          <div key={i} className="mono" style={{ fontSize: 11, color: '#475569' }}>
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}
