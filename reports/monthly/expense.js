// Monthly Marketing Expenses — calendar-month mirror of reports/expense.js (flow -> monthly sums).
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'expenses';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, google_ads, influencer, total_expense ' +
    'FROM `bwi-cabswalle.reporting.v_expense_monthly` ' +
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
    mk('headline',  'total_expense', 'Total Marketing Expense', 'total_expense'),
    mk('breakdown', 'google_ads',    'Google Ads',              'google_ads'),
    mk('breakdown', 'influencer',    'Influencer',              'influencer'),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_expense', pointDate: ms, value: val(ms, 'total_expense') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'google_ads',    pointDate: ms, value: val(ms, 'google_ads') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'influencer',    pointDate: ms, value: val(ms, 'influencer') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
