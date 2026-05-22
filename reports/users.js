// Report 5 — Users: newly-onboarded drivers per IST day (flow), and the total
// premium driver count per IST day (stock). Both `premium_users` (headline) and
// `premium_users_daily` (trend) come from businessDataset.DriverDailySnapshot
// so the stock metric has real per-day history without a priorMetricValue() shim.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'users';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, onboarded_users ' +
    'FROM `bwi-cabswalle.reporting.v_users_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const onboardedOn = (ds) => Number((rows.find((r) => r.istDate === ds) || {}).onboarded_users || 0);

  // premium_users — point-in-time stock count, sourced from the daily snapshot.
  // current = snapshot row for reportDate; prior = snapshot row for reportDate-1.
  const premRows = await query(
    'SELECT CAST(snapshotDate AS STRING) AS snapshotDate, premiumDrivers ' +
    'FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot` ' +
    'WHERE snapshotDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const premiumOn = (ds) => Number((premRows.find((r) => r.snapshotDate === ds) || {}).premiumDrivers || 0);
  const premiumUsers = premiumOn(reportDate);
  const priorPremium = premiumOn(prior);

  const onboarded = onboardedOn(reportDate);
  const metrics = [
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'onboarded_users',
      metricLabel: 'Onboarded Users', value: onboarded, priorValue: onboardedOn(prior),
      pctDelta: pctDelta(onboarded, onboardedOn(prior)), unit: 'count', insightText: null },
    { reportName: REPORT_NAME, section: 'breakdown', metricKey: 'premium_users',
      metricLabel: 'Premium Users', value: premiumUsers, priorValue: priorPremium,
      pctDelta: pctDelta(premiumUsers, priorPremium), unit: 'count', insightText: null },
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'onboarded_users',     pointDate: ds, value: onboardedOn(ds) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'premium_users_daily', pointDate: ds, value: premiumOn(ds) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
