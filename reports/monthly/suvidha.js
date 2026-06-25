// Monthly Suvidha — calendar-month mirror of reports/suvidha.js. revenue = serviceCharge/1.18,
// gross = serviceCharge, total_collection = full amount; all summed per month.
const { query, monthBuckets, pctDelta } = require('../lib');
const { DIRECT_DEFS, DIRECT_SELECT } = require('../suvidha');

const REPORT_NAME = 'suvidha';

// Completed-request count buckets (see reports/suvidha.js). `services: null` = all services.
const REQ_DEFS = [
  { key: 'suvidha_total_requests', label: 'Total Requests', services: null },
  { key: 'suvidha_taxes_requests', label: 'Taxes Requests', services: ['border_tax', 'puc'] },
  { key: 'suvidha_challan_check_requests', label: 'Challan Check Requests', services: ['challan_check'] },
  { key: 'suvidha_state_tax_check_requests', label: 'State Tax Check Requests', services: ['state_tax_check'] },
  { key: 'suvidha_challan_payment_requests', label: 'Challan Payment Requests', services: ['challan_requests'] },
  { key: 'suvidha_state_tax_payment_requests', label: 'State Tax Payment Requests', services: ['state_tax'] },
];

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, grp, amount, serviceCharge, net_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );

  const collRows = await query(
    'SELECT CAST(DATE_TRUNC(istDate, MONTH) AS STRING) AS monthStart, ' +
    '  SUM(amount) AS amount ' +
    'FROM ( ' +
    "  SELECT istDate, amount FROM `bwi-cabswalle.reporting.v_collection_daily` WHERE category = 'suvidha' " +
    '  UNION ALL ' +
    "  SELECT istDate, amount FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category = 'suvidha' " +
    ') ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@end) ' +
    'GROUP BY 1',
    { start: months[0], end: cur }
  );

  // Direct collection buckets off Payments (category 'suvidha'), aggregated into calendar months.
  const payRows = await query(
    "SELECT CAST(DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) AS STRING) AS monthStart, " + DIRECT_SELECT + ' ' +
    'FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "WHERE category = 'suvidha' AND DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@end) " +
    'GROUP BY 1',
    { start: months[0], end: cur }
  );

  // Per-service completed-request counts, aggregated into calendar months (full months → end
  // at the month-end). Grouped into the report's count buckets.
  const reqRows = await query(
    'SELECT CAST(DATE_TRUNC(istDate, MONTH) AS STRING) AS monthStart, service, ' +
    '  SUM(request_count) AS request_count ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_per_service_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@end) ' +
    'GROUP BY 1, 2',
    { start: months[0], end: reportMonthEnd }
  );

  const sumFor = (ms, grp, fn) => rows
    .filter((r) => r.monthStart === ms && (grp === null || r.grp === grp))
    .reduce((s, r) => s + Number(fn === 'gross' ? r.serviceCharge || 0 : r.net_revenue || 0), 0);

  // Total Collection = direct collection + wallet suvidha consumption
  const totalCollFor = (ms) => collRows
    .filter((r) => r.monthStart === ms)
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const reqFor = (ms, services) => reqRows
    .filter((r) => r.monthStart === ms && (services === null || services.includes(r.service)))
    .reduce((s, r) => s + Number(r.request_count || 0), 0);

  const payFor = (ms, col) => {
    const r = payRows.find((x) => x.monthStart === ms);
    return r ? Number(r[col] || 0) : 0;
  };

  const defs = [
    { section: 'headline', key: 'suvidha_total_revenue', label: 'Total Suvidha Revenue', grp: null, fn: 'revenue' },
    { section: 'headline', key: 'suvidha_taxes_revenue', label: 'Taxes Revenue', grp: 'non_challan', fn: 'revenue' },
    { section: 'headline', key: 'suvidha_challan_revenue', label: 'Challan Revenue', grp: 'challan', fn: 'revenue' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(cur, d.grp, d.fn);
    const priorValue = sumFor(prior, d.grp, d.fn);
    return {
      reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
    };
  });

  const totalCollValue = totalCollFor(cur);
  const totalCollPrior = totalCollFor(prior);
  metrics.push({
    reportName: REPORT_NAME, section: 'headline', metricKey: 'suvidha_total_collection',
    metricLabel: 'Suvidha Total Collection',
    value: totalCollValue, priorValue: totalCollPrior,
    pctDelta: pctDelta(totalCollValue, totalCollPrior), unit: 'inr', insightText: null,
  });

  for (const d of DIRECT_DEFS) {
    const value = payFor(cur, d.col);
    const priorValue = payFor(prior, d.col);
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
    });
  }

  for (const r of REQ_DEFS) {
    const value = reqFor(cur, r.services);
    const priorValue = reqFor(prior, r.services);
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: r.key, metricLabel: r.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'count', insightText: null,
    });
  }

  const series = [];
  for (const ms of months) {
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ms, value: sumFor(ms, d.grp, d.fn) });
    }
    for (const d of DIRECT_DEFS) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ms, value: payFor(ms, d.col) });
    }
    series.push({ reportName: REPORT_NAME, seriesKey: 'suvidha_total_collection', pointDate: ms, value: totalCollFor(ms) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
