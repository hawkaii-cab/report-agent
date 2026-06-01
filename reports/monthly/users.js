// Monthly Users — calendar-month mirror of reports/users.js. onboarded_users is flow (monthly sum);
// premium_users is a snapshot stock -> the month-end (LAST) value from v_active_users_monthly.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'users';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, onboarded_users ' +
    'FROM `bwi-cabswalle.reporting.v_users_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const onboardedOn = (ms) => Number((rows.find((r) => r.monthStart === ms) || {}).onboarded_users || 0);

  const premRows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, premiumDrivers ' +
    'FROM `bwi-cabswalle.reporting.v_active_users_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const premiumOn = (ms) => Number((premRows.find((r) => r.monthStart === ms) || {}).premiumDrivers || 0);

  const metrics = [
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'onboarded_users',
      metricLabel: 'Onboarded Users', value: onboardedOn(cur), priorValue: onboardedOn(prior),
      pctDelta: pctDelta(onboardedOn(cur), onboardedOn(prior)), unit: 'count', insightText: null },
    { reportName: REPORT_NAME, section: 'breakdown', metricKey: 'premium_users',
      metricLabel: 'Premium Users', value: premiumOn(cur), priorValue: premiumOn(prior),
      pctDelta: pctDelta(premiumOn(cur), premiumOn(prior)), unit: 'count', insightText: null },
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'onboarded_users',     pointDate: ms, value: onboardedOn(ms) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'premium_users_daily', pointDate: ms, value: premiumOn(ms) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
