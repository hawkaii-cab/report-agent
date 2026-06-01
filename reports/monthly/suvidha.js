// Monthly Suvidha — calendar-month mirror of reports/suvidha.js. revenue = serviceCharge/1.18,
// gross = serviceCharge, total_collection = full amount; all summed per month.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'suvidha';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, grp, amount, serviceCharge ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );

  const sumFor = (ms, grp, fn) => rows
    .filter((r) => r.monthStart === ms && (grp === null || r.grp === grp))
    .reduce((s, r) => s + Number(r.serviceCharge || 0) / (fn === 'gross' ? 1 : 1.18), 0);

  const totalCollFor = (ms) => rows
    .filter((r) => r.monthStart === ms)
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
  for (const ms of months) {
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ms, value: sumFor(ms, d.grp, d.fn) });
    }
    series.push({ reportName: REPORT_NAME, seriesKey: 'suvidha_total_collection', pointDate: ms, value: totalCollFor(ms) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
