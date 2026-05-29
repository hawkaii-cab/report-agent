// Weekly Subscription — ISO-week mirror of reports/subscription.js. revenue/new/old are flow
// (/1.18); active_membership is a stock -> the week-end (LAST) value from v_membership_weekly.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'subscription';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, revenue, payment_count, new_user_revenue, old_user_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_subscription_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const day = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const val = (ws, f) => {
    const raw = Number(day(ws)[f] || 0);
    return f === 'payment_count' ? raw : raw / 1.18;
  };

  const memRows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, active_count ' +
    'FROM `bwi-cabswalle.reporting.v_membership_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const memOn = (ws) => Number((memRows.find((r) => r.weekStart === ws) || {}).active_count || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline',  'subscription_revenue',  'Subscription Revenue',          val(cur, 'revenue'),          val(prior, 'revenue'),          'inr'),
    mk('breakdown', 'new_user_subscription', 'New User Subscription Revenue', val(cur, 'new_user_revenue'), val(prior, 'new_user_revenue'), 'inr'),
    mk('breakdown', 'old_user_subscription', 'Old User Subscription Revenue', val(cur, 'old_user_revenue'), val(prior, 'old_user_revenue'), 'inr'),
    mk('breakdown', 'active_membership',     'Active Membership',             memOn(cur),                  memOn(prior),                  'count'),
  ];

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'subscription_revenue',  pointDate: ws, value: val(ws, 'revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'subscription_count',    pointDate: ws, value: val(ws, 'payment_count') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'new_user_subscription', pointDate: ws, value: val(ws, 'new_user_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'old_user_subscription', pointDate: ws, value: val(ws, 'old_user_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_membership',     pointDate: ws, value: memOn(ws) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
