// Weekly Active Users — ISO-week mirror of reports/active-users.js. Snapshot stocks (activeToday,
// 7d, 30d) -> the week-end (LAST) value from v_active_users_weekly. Sparse until snapshot history grows.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'active_users';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, activeToday, activeUsers7d, activeUsers30d ' +
    'FROM `bwi-cabswalle.reporting.v_active_users_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const getRow = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const v = (ws, f) => Number(getRow(ws)[f] || 0);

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
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_users_7d',  pointDate: ws, value: v(ws, 'activeUsers7d') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_users_30d', pointDate: ws, value: v(ws, 'activeUsers30d') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
