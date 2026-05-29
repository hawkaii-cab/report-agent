// Weekly Users — ISO-week mirror of reports/users.js. onboarded_users is flow (weekly sum);
// premium_users is a snapshot stock -> the week-end (LAST) value from v_active_users_weekly.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'users';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, onboarded_users ' +
    'FROM `bwi-cabswalle.reporting.v_users_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const onboardedOn = (ws) => Number((rows.find((r) => r.weekStart === ws) || {}).onboarded_users || 0);

  const premRows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, premiumDrivers ' +
    'FROM `bwi-cabswalle.reporting.v_active_users_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const premiumOn = (ws) => Number((premRows.find((r) => r.weekStart === ws) || {}).premiumDrivers || 0);

  const metrics = [
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'onboarded_users',
      metricLabel: 'Onboarded Users', value: onboardedOn(cur), priorValue: onboardedOn(prior),
      pctDelta: pctDelta(onboardedOn(cur), onboardedOn(prior)), unit: 'count', insightText: null },
    { reportName: REPORT_NAME, section: 'breakdown', metricKey: 'premium_users',
      metricLabel: 'Premium Users', value: premiumOn(cur), priorValue: premiumOn(prior),
      pctDelta: pctDelta(premiumOn(cur), premiumOn(prior)), unit: 'count', insightText: null },
  ];

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'onboarded_users',     pointDate: ws, value: onboardedOn(ws) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'premium_users_daily', pointDate: ws, value: premiumOn(ws) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
