// Report 4 — Suvidha Revenue: pre-GST service-charge revenue per IST day, split into
// challan (SuvidhaChallanRequests + SuvidhaChallanCheck) and non-challan (the remaining
// 6 Suvidha* tables). Revenue = serviceCharge / 1.18 (18% GST removed). Source: v_suvidha_daily.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'suvidha';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, grp, amount, serviceCharge ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const sumFor = (ds, grp, fn) => rows
    .filter((r) => r.istDate === ds && (grp === null || r.grp === grp))
    .reduce((s, r) => s + Number(r.serviceCharge || 0) / (fn === 'gross' ? 1 : 1.18), 0);

  // Total Collection = full transaction amount (govt fees + service charge), both groups.
  const totalCollFor = (ds) => rows
    .filter((r) => r.istDate === ds)
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const defs = [
    { section: 'headline', key: 'suvidha_total_revenue', label: 'Total Suvidha Revenue', grp: null, fn: 'revenue' },
    { section: 'headline', key: 'suvidha_taxes_revenue', label: 'Taxes Revenue', grp: 'non_challan', fn: 'revenue' },
    { section: 'headline', key: 'suvidha_challan_revenue', label: 'Challan Revenue', grp: 'challan', fn: 'revenue' },
    { section: 'breakdown', key: 'suvidha_total_gross', label: 'Total (including GST)', grp: null, fn: 'gross' },
    { section: 'breakdown', key: 'suvidha_taxes_gross', label: 'Taxes (including GST)', grp: 'non_challan', fn: 'gross' },
    { section: 'breakdown', key: 'suvidha_challan_gross', label: 'Challan (including GST)', grp: 'challan', fn: 'gross' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(reportDate, d.grp, d.fn);
    const priorValue = sumFor(prior, d.grp, d.fn);
    return {
      reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null
    };
  });

  const totalCollValue = totalCollFor(reportDate);
  const totalCollPrior = totalCollFor(prior);
  metrics.push({
    reportName: REPORT_NAME, section: 'headline', metricKey: 'suvidha_total_collection',
    metricLabel: 'Suvidha Total Collection',
    value: totalCollValue, priorValue: totalCollPrior,
    pctDelta: pctDelta(totalCollValue, totalCollPrior), unit: 'inr', insightText: null,
  });

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: sumFor(ds, d.grp, d.fn) });
    }
    series.push({ reportName: REPORT_NAME, seriesKey: 'suvidha_total_collection', pointDate: ds, value: totalCollFor(ds) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
