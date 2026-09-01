// Weekly Suvidha — ISO-week mirror of reports/suvidha.js. revenue = serviceCharge/1.18,
// gross = serviceCharge, total_collection = full amount; all summed per week.
const { query, weekBuckets, pctDelta } = require('../lib');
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

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, grp, amount, serviceCharge, net_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );

  const collRows = await query(
    'SELECT CAST(DATE_TRUNC(istDate, WEEK(MONDAY)) AS STRING) AS weekStart, ' +
    '  SUM(amount) AS amount ' +
    'FROM ( ' +
    "  SELECT istDate, amount FROM `bwi-cabswalle.reporting.v_collection_daily` WHERE category = 'suvidha' " +
    '  UNION ALL ' +
    "  SELECT istDate, amount FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category = 'suvidha' " +
    ') ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@end) ' +
    'GROUP BY 1',
    { start: weeks[0], end: cur }
  );

  // Direct collection buckets off Payments (category 'suvidha'), aggregated into ISO weeks.
  const payRows = await query(
    "SELECT CAST(DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), WEEK(MONDAY)) AS STRING) AS weekStart, " + DIRECT_SELECT + ' ' +
    'FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "WHERE category = 'suvidha' AND DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@end) " +
    'GROUP BY 1',
    { start: weeks[0], end: cur }
  );

  // Per-service completed-request counts, aggregated into ISO weeks (full weeks → end at the
  // week-ending Sunday). Grouped into the report's count buckets.
  const reqRows = await query(
    'SELECT CAST(DATE_TRUNC(istDate, WEEK(MONDAY)) AS STRING) AS weekStart, service, ' +
    '  SUM(request_count) AS request_count ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_per_service_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@end) ' +
    'GROUP BY 1, 2',
    { start: weeks[0], end: reportWeekEnd }
  );

  const sumFor = (ws, grp, fn) => rows
    .filter((r) => r.weekStart === ws && (grp === null || r.grp === grp))
    .reduce((s, r) => s + Number(fn === 'gross' ? r.serviceCharge || 0 : r.net_revenue || 0), 0);

  // Total Collection = direct collection + wallet suvidha consumption
  const totalCollFor = (ws) => collRows
    .filter((r) => r.weekStart === ws)
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const reqFor = (ws, services) => reqRows
    .filter((r) => r.weekStart === ws && (services === null || services.includes(r.service)))
    .reduce((s, r) => s + Number(r.request_count || 0), 0);

  const payFor = (ws, col) => {
    const r = payRows.find((x) => x.weekStart === ws);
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
  for (const ws of weeks) {
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ws, value: sumFor(ws, d.grp, d.fn) });
    }
    for (const d of DIRECT_DEFS) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ws, value: payFor(ws, d.col) });
    }
    series.push({ reportName: REPORT_NAME, seriesKey: 'suvidha_total_collection', pointDate: ws, value: totalCollFor(ws) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
