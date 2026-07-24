// Report 2 — Subscription Revenue: subscription-payment revenue (IST day), split into
// new (driver's first-ever subscription) vs old (renewal); plus active-membership count from
// v_membership_daily — a FROZEN per-day record (businessDataset.DriverDailySnapshot, i.e.
// production.drivers' membershipActive count snapshotted nightly), with a reconstruction
// fallback only for days before that record began. See that view for details.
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

  // active_membership — per-day frozen count from v_membership_daily (nightly snapshot of
  // production.drivers' membershipActive, with reconstruction fallback for older days).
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

  // Subscription expiry outlook — from production.drivers (LIVE current state): how many
  // PAID memberships end in each of the next 4 IST months (report month + the following 3).
  // Population = memberships on one of the explicit paid plans in EXPIRY_PLANS (matched
  // case-insensitively, so 'halfyearly'/'halfYearly' both count); trials and any other
  // plan value are excluded. The membershipActive flag is intentionally NOT applied, so a
  // month's count includes paid subs that already lapsed earlier in that month (churn) as
  // well as still-active upcoming ones — this keeps the current month comparable to future
  // months. Whole calendar month. This is an as-of-now snapshot — production.drivers holds
  // only each driver's CURRENT membership, so it is NOT historized: re-running an old
  // reportDate reflects TODAY's live table, not that day's. No prior-day baseline (delta "—").
  const EXPIRY_PLANS = ['plusplan', 'quarterly', 'halfyearly', 'customoffer', 'monthly', 'yearly'];
  const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const [ry, rm] = reportDate.split('-').map(Number);
  const expiryMonths = [];
  for (let k = 0; k < 4; k++) {
    const t = (rm - 1) + k;
    const y = ry + Math.floor(t / 12);
    const m = (t % 12) + 1;
    expiryMonths.push({
      key: `sub_expiry_m${k}`,
      moStr: `${y}-${String(m).padStart(2, '0')}-01`,
      label: `Expiring ${MONTH_ABBR[m - 1]} ${y}`,
    });
  }
  const expRows = await query(
    'SELECT CAST(DATE_TRUNC(DATE(membershipEndDate, "Asia/Kolkata"), MONTH) AS STRING) AS moStr, ' +
    'COUNT(*) AS cnt ' +
    'FROM `bwi-cabswalle.production.drivers` ' +
    'WHERE membershipEndDate IS NOT NULL ' +
    "AND LOWER(IFNULL(membershipPlan, '')) IN UNNEST(@plans) " +
    'AND DATE_TRUNC(DATE(membershipEndDate, "Asia/Kolkata"), MONTH) ' +
    'BETWEEN DATE(@m0) AND DATE_ADD(DATE(@m0), INTERVAL 3 MONTH) ' +
    'GROUP BY moStr',
    { m0: expiryMonths[0].moStr, plans: EXPIRY_PLANS }
  );
  const expCountOf = (moStr) => Number((expRows.find((r) => r.moStr === moStr) || {}).cnt || 0);

  // Recharge-again (renewal) payers for the CURRENT (report) month only — distinct drivers
  // who made a subscription payment (businessDataset.Payments, category='subscription') in
  // that month on a day AFTER their first-ever subscription payment (a renewal, not a
  // first-timer). `firstDate` is a window MIN over ALL history (computed in `flagged` before
  // the month filter) so the new-vs-renewal split is correct. Independent of the expiring
  // bucket above — a renewal pushes membershipEndDate forward, out of that bucket, so this is
  // NOT a subset of it. Distinct non-null driverId. Only the current month is shown (the next
  // three months have not occurred yet, so their renewal count would always be 0). No baseline.
  const [renewRow] = await query(
    'WITH sub AS ( ' +
    '  SELECT driverId, DATE(createdAt, "Asia/Kolkata") AS d ' +
    '  FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "  WHERE category = 'subscription' AND driverId IS NOT NULL ), " +
    'flagged AS ( SELECT driverId, d, MIN(d) OVER (PARTITION BY driverId) AS firstDate FROM sub ) ' +
    'SELECT COUNT(DISTINCT IF(d > firstDate, driverId, NULL)) AS renewals ' +
    'FROM flagged ' +
    'WHERE DATE_TRUNC(d, MONTH) = DATE(@m0)',
    { m0: expiryMonths[0].moStr }
  );
  const currentMonthRenewals = Number((renewRow || {}).renewals || 0);

  const metrics = [
    mk('headline',  'subscription_revenue',  'Subscription Revenue',  val(reportDate, 'revenue'),          val(prior, 'revenue'),          'inr'),
    mk('breakdown', 'new_user_subscription', 'New User Subscription Revenue', val(reportDate, 'new_user_revenue'), val(prior, 'new_user_revenue'), 'inr'),
    mk('breakdown', 'old_user_subscription', 'Old User Subscription Revenue', val(reportDate, 'old_user_revenue'), val(prior, 'old_user_revenue'), 'inr'),
    mk('breakdown', 'active_membership',     'Active Membership',     activeMembership,                   priorMembership,                'count'),
  ];

  // Expiry-count row per month (report month + next 3). The current month (m0) is immediately
  // followed by its recharge-again (renewal) count; later months show expiry only (renewals
  // there would always be 0). No prior-day baseline on any of these (delta shown as "—").
  for (let k = 0; k < expiryMonths.length; k++) {
    const em = expiryMonths[k];
    metrics.push(mk('breakdown', em.key, em.label, expCountOf(em.moStr), null, 'count'));
    if (k === 0) {
      metrics.push(mk('breakdown', 'sub_renewed_m0', `Recharged ${em.label.replace('Expiring ', '')}`, currentMonthRenewals, null, 'count'));
    }
  }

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
