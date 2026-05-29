// Weekly Marketing Expenses — ISO-week mirror of reports/expense.js (flow -> weekly sums).
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'expenses';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, google_ads, influencer, total_expense ' +
    'FROM `bwi-cabswalle.reporting.v_expense_weekly` ' +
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
    mk('headline',  'total_expense', 'Total Marketing Expense', 'total_expense'),
    mk('breakdown', 'google_ads',    'Google Ads',              'google_ads'),
    mk('breakdown', 'influencer',    'Influencer',              'influencer'),
  ];

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_expense', pointDate: ws, value: val(ws, 'total_expense') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'google_ads',    pointDate: ws, value: val(ws, 'google_ads') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'influencer',    pointDate: ws, value: val(ws, 'influencer') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
