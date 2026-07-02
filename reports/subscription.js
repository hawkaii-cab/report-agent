// Report 2 — Subscription Revenue: subscription-payment revenue (IST day), split into
// new (driver's first-ever subscription) vs old (renewal); plus paid active-membership
// count from v_membership_daily (period-overlap across DriversMembershipHistory + the live
// production.drivers record — see that view for why both sources are needed).
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'subscription';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, revenue, payment_count, ' +
    'new_user_revenue, old_user_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_subscription_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const day = (ds) => rows.find((r) => r.istDate === ds) || {};
  const val = (ds, f) => {
    const raw = Number(day(ds)[f] || 0);
    return f === 'payment_count' ? raw : raw / 1.18;
  };

  // active_membership — per-day paid count from v_membership_daily (history + live records).
  const memRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, active_count ' +
    'FROM `bwi-cabswalle.reporting.v_membership_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const memOn = (ds) => Number((memRows.find((r) => r.istDate === ds) || {}).active_count || 0);
  const activeMembership = memOn(reportDate);
  const priorMembership = memOn(prior);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline',  'subscription_revenue',  'Subscription Revenue',  val(reportDate, 'revenue'),          val(prior, 'revenue'),          'inr'),
    mk('breakdown', 'new_user_subscription', 'New User Subscription Revenue', val(reportDate, 'new_user_revenue'), val(prior, 'new_user_revenue'), 'inr'),
    mk('breakdown', 'old_user_subscription', 'Old User Subscription Revenue', val(reportDate, 'old_user_revenue'), val(prior, 'old_user_revenue'), 'inr'),
    mk('breakdown', 'active_membership',     'Active Membership',     activeMembership,                   priorMembership,                'count'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'subscription_revenue',  pointDate: ds, value: val(ds, 'revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'subscription_count',    pointDate: ds, value: val(ds, 'payment_count') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'new_user_subscription', pointDate: ds, value: val(ds, 'new_user_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'old_user_subscription', pointDate: ds, value: val(ds, 'old_user_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_membership',     pointDate: ds, value: memOn(ds) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
