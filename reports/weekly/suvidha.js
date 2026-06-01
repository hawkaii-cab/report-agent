// Weekly Suvidha — ISO-week mirror of reports/suvidha.js. revenue = serviceCharge/1.18,
// gross = serviceCharge, total_collection = full amount; all summed per week.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'suvidha';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, grp, amount, serviceCharge ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );

  const sumFor = (ws, grp, fn) => rows
    .filter((r) => r.weekStart === ws && (grp === null || r.grp === grp))
    .reduce((s, r) => s + Number(r.serviceCharge || 0) / (fn === 'gross' ? 1 : 1.18), 0);

  const totalCollFor = (ws) => rows
    .filter((r) => r.weekStart === ws)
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

  const series = [];
  for (const ws of weeks) {
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ws, value: sumFor(ws, d.grp, d.fn) });
    }
    series.push({ reportName: REPORT_NAME, seriesKey: 'suvidha_total_collection', pointDate: ws, value: totalCollFor(ws) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
