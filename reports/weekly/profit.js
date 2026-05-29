// Weekly Profit — ISO-week mirror of reports/profit.js (additive -> weekly sums).
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'profit';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, revenue, total_expense, profit ' +
    'FROM `bwi-cabswalle.reporting.v_profit_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const day = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const val = (ws, f) => Number(day(ws)[f] || 0);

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
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_profit', pointDate: ws, value: val(ws, 'profit') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
