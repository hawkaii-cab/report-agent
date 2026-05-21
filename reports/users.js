// Report 5 — Users: newly-onboarded drivers per IST day (flow), and premium drivers
// (current-state count — a stock metric with no per-day source history).
const { query, addDays, pctDelta, priorMetricValue } = require('./lib');

const REPORT_NAME = 'users';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, onboarded_users, premium_onboarded ' +
    'FROM `bwi-cabswalle.reporting.v_users_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const rowOn = (ds) => rows.find((r) => r.istDate === ds) || {};
  const onboardedOn = (ds) => Number(rowOn(ds).onboarded_users || 0);
  const premiumOnboardedOn = (ds) => Number(rowOn(ds).premium_onboarded || 0);

  // premium_users — current-state count (stock metric; prior comes from yesterday's row).
  const [prem] = await query(
    'SELECT COUNT(*) AS n FROM `bwi-cabswalle.businessDataset.drivers` ' +
    'WHERE premium = TRUE'
  );
  const premiumUsers = Number(prem.n || 0);
  const priorPremium = await priorMetricValue(REPORT_NAME, 'premium_users', reportDate);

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
    series.push({ reportName: REPORT_NAME, seriesKey: 'onboarded_users',         pointDate: ds, value: onboardedOn(ds) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'premium_onboarded_daily', pointDate: ds, value: premiumOnboardedOn(ds) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
