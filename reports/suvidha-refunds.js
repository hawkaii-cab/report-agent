// Suvidha Refunds — refund requests and refunded rupees per IST day, split across the four
// payable Suvidha services (Border Tax, Challan, State Tax, PUC). Source: v_suvidha_refund_daily,
// which unions the three refund rails (wallet credit / payment-gateway / sub-challan ledger) and
// carries the full reasoning for why challan must NOT come from paymentsV2.
//
// Every metric is emitted as a `breakdown` row — the merged daily report renders only suvidha
// HEADLINE cards, so keeping these in breakdown keeps them out of it while the Suvidha-only PDF
// reads them by key for its Refunds KPI group and Refund Analytics section.
//
// A "refund request" is one refund event: one wallet refund credit, one refunded gateway payment,
// or — for challan — one refunded SUB-challan. Challan is counted per sub-challan on purpose so
// the count and the amount come from the same rows and always reconcile (a single parent request
// can refund several of its sub-challans independently).
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'suvidha_refunds';

// The four services, in the order their cards appear. `service` matches the normalised tag the
// view emits. Border Tax leads because it carries the large majority of refunds.
const REFUND_SERVICES = [
  { service: 'border_tax', label: 'Border Tax' },
  { service: 'challan',    label: 'Challan' },
  { service: 'state_tax',  label: 'State Tax' },
  { service: 'puc',        label: 'PUC' },
];

// metricKey pairs per service — a count card and a rupee card.
const countKey  = (s) => `suvidha_${s}_refund_requests`;
const amountKey = (s) => `suvidha_${s}_refund_amount`;

// Shared by the MTD/YTD progress rollups so every grain groups refunds identically.
const REFUND_SELECT =
  'IFNULL(SUM(refund_count), 0) AS suvidha_refund_requests, ' +
  'IFNULL(SUM(refund_amount), 0) AS suvidha_refund_amount, ' +
  REFUND_SERVICES.map((s) =>
    `IFNULL(SUM(IF(service = '${s.service}', refund_count, 0)), 0) AS ${countKey(s.service)}, ` +
    `IFNULL(SUM(IF(service = '${s.service}', refund_amount, 0)), 0) AS ${amountKey(s.service)}`
  ).join(', ');

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, service, refund_count, refund_amount ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_refund_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  // `service === null` means "all four services" (the grand total).
  const countFor = (ds, service) => rows
    .filter((r) => r.istDate === ds && (service === null || r.service === service))
    .reduce((s, r) => s + Number(r.refund_count || 0), 0);
  const amountFor = (ds, service) => rows
    .filter((r) => r.istDate === ds && (service === null || r.service === service))
    .reduce((s, r) => s + Number(r.refund_amount || 0), 0);

  const defs = [
    { key: 'suvidha_refund_requests', label: 'Total Refund Requests', service: null, unit: 'count' },
    { key: 'suvidha_refund_amount',   label: 'Total Refund Amount',   service: null, unit: 'inr' },
  ];
  for (const s of REFUND_SERVICES) {
    defs.push({ key: countKey(s.service),  label: `${s.label} Refund Requests`, service: s.service, unit: 'count' });
    defs.push({ key: amountKey(s.service), label: `${s.label} Refund Amount`,   service: s.service, unit: 'inr' });
  }

  const metrics = defs.map((d) => {
    const pick = d.unit === 'count' ? countFor : amountFor;
    const value = pick(reportDate, d.service);
    const priorValue = pick(prior, d.service);
    return {
      reportName: REPORT_NAME, section: 'breakdown', metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: d.unit, insightText: null,
    };
  });

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const d of defs) {
      const pick = d.unit === 'count' ? countFor : amountFor;
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: pick(ds, d.service) });
    }
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build, REFUND_SERVICES, REFUND_SELECT, countKey, amountKey };
