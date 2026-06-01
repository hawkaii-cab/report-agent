// Monthly Subscription — calendar-month mirror of reports/subscription.js. revenue/new/old are flow
// (/1.18); active_membership is a stock -> the month-end (LAST) value from v_membership_monthly.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'subscription';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, revenue, payment_count, new_user_revenue, old_user_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_subscription_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const val = (ms, f) => {
    const raw = Number(day(ms)[f] || 0);
    return f === 'payment_count' ? raw : raw / 1.18;
  };

  const memRows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, active_count ' +
    'FROM `bwi-cabswalle.reporting.v_membership_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const memOn = (ms) => Number((memRows.find((r) => r.monthStart === ms) || {}).active_count || 0);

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
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'subscription_revenue',  pointDate: ms, value: val(ms, 'revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'subscription_count',    pointDate: ms, value: val(ms, 'payment_count') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'new_user_subscription', pointDate: ms, value: val(ms, 'new_user_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'old_user_subscription', pointDate: ms, value: val(ms, 'old_user_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_membership',     pointDate: ms, value: memOn(ms) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
