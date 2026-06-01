// Monthly Active Users — calendar-month mirror of reports/active-users.js. Snapshot stocks (activeToday,
// 7d, 30d) -> the month-end (LAST) value from v_active_users_monthly. Sparse until snapshot history grows.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'active_users';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, activeToday, activeUsers7d, activeUsers30d ' +
    'FROM `bwi-cabswalle.reporting.v_active_users_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const getRow = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const v = (ms, f) => Number(getRow(ms)[f] || 0);

  const mk = (key, label, f) => ({
    reportName: REPORT_NAME, section: 'headline', metricKey: key, metricLabel: label,
    value: v(cur, f), priorValue: v(prior, f), pctDelta: pctDelta(v(cur, f), v(prior, f)),
    unit: 'count', insightText: null,
  });

  const metrics = [
    mk('active_users_daily', 'Daily Active Users',     'activeToday'),
    mk('active_users_7d',    'Active Users (7 days)',  'activeUsers7d'),
    mk('active_users_30d',   'Active Users (30 days)', 'activeUsers30d'),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_users_7d',  pointDate: ms, value: v(ms, 'activeUsers7d') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_users_30d', pointDate: ms, value: v(ms, 'activeUsers30d') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
