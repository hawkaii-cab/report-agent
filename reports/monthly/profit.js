// Monthly Profit — calendar-month mirror of reports/profit.js (additive -> monthly sums).
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'profit';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, revenue, total_expense, profit ' +
    'FROM `bwi-cabswalle.reporting.v_profit_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const val = (ms, f) => Number(day(ms)[f] || 0);

  const mk = (section, key, label, f) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value: val(cur, f), priorValue: val(prior, f), pctDelta: pctDelta(val(cur, f), val(prior, f)),
    unit: 'inr', insightText: null,
  });

  const metrics = [
    mk('headline', 'total_profit',         'Total Profit',  'profit'),
    mk('headline', 'profit_revenue',       'Total Revenue', 'revenue'),
    mk('headline', 'profit_total_expense', 'Total Expense', 'total_expense'),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_profit', pointDate: ms, value: val(ms, 'profit') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
