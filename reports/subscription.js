// Report 2 — Subscription Revenue: subscription-payment revenue (IST day), split into
// new (driver's first-ever subscription) vs old (renewal); plus active-membership count from
// v_membership_daily — a FROZEN per-day record (businessDataset.DriverDailySnapshot, i.e.
// production.drivers' membershipActive count snapshotted nightly), with a reconstruction
// fallback only for days before that record began. See that view for details.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'subscription';

// Paid plans that count toward the expiry outlook (matched case-insensitively);
// trials and any other plan value are excluded.
const EXPIRY_PLANS = ['plusplan', 'quarterly', 'halfyearly', 'customoffer', 'monthly', 'yearly'];

const SNAPSHOT_TABLE = '`bwi-cabswalle.reporting.SubscriptionExpirySnapshot`';

// Frozen monthly expiry cohort — the anti-drift record for "Expiring <month>".
// production.drivers is LIVE: every renewal pushes that driver's membershipEndDate
// forward and silently drops them out of the current month's expiry bucket, so a live
// count only shrinks through the month and can never answer "how many were due to
// expire this month as of the 1st". Same drift problem CLAUDE.md documents for stock
// metrics; same fix — a frozen snapshot.
//
// This runs on every rollup and captures the CURRENT IST month AT EXECUTION TIME
// (not reportDate) if and only if that month has no rows yet: the drivers table is
// read live, so the capture is only "as of the 1st" when it actually runs early in
// the month — the first run of each month (the nightly rollup on the 1st) does the
// freeze, and every later run is a no-op. driver-LEVEL rows (not just a count) so the
// renewed-of-cohort join below can identify exactly who recharged.
// July 2026 predates this mechanism and was backfilled with source='reconstructed'
// (live still-expiring rows ∪ DriversMembershipHistory periods that ended in July and
// were archived on/after Jul 1, i.e. renewals that happened during July).
async function ensureExpirySnapshot() {
  await query(
    'CREATE TABLE IF NOT EXISTS ' + SNAPSHOT_TABLE + ' ( ' +
    'snapshotMonth DATE NOT NULL, ' +   // first day of the expiry month
    'driverId STRING NOT NULL, ' +
    'membershipPlan STRING, ' +
    'membershipEndDate DATE, ' +        // IST day the membership was due to end
    "source STRING, " +                 // 'live' (frozen on the 1st) | 'reconstructed' (backfill)
    'capturedAt TIMESTAMP )'
  );
  await query(
    'INSERT INTO ' + SNAPSHOT_TABLE +
    ' (snapshotMonth, driverId, membershipPlan, membershipEndDate, source, capturedAt) ' +
    'SELECT DATE_TRUNC(CURRENT_DATE("Asia/Kolkata"), MONTH), driverId, LOWER(membershipPlan), ' +
    'DATE(membershipEndDate, "Asia/Kolkata"), "live", CURRENT_TIMESTAMP() ' +
    'FROM `bwi-cabswalle.production.drivers` ' +
    'WHERE membershipEndDate IS NOT NULL ' +
    "AND LOWER(IFNULL(membershipPlan, '')) IN UNNEST(@plans) " +
    'AND DATE_TRUNC(DATE(membershipEndDate, "Asia/Kolkata"), MONTH) = DATE_TRUNC(CURRENT_DATE("Asia/Kolkata"), MONTH) ' +
    'AND NOT EXISTS (SELECT 1 FROM ' + SNAPSHOT_TABLE +
    ' WHERE snapshotMonth = DATE_TRUNC(CURRENT_DATE("Asia/Kolkata"), MONTH))',
    { plans: EXPIRY_PLANS }
  );
}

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

  // Subscription expiry outlook — how many PAID memberships end in each of the next 4 IST
  // months (report month + the following 3). Population = memberships on one of the explicit
  // paid plans in EXPIRY_PLANS (matched case-insensitively, so 'halfyearly'/'halfYearly'
  // both count); trials and any other plan value are excluded. The membershipActive flag is
  // intentionally NOT applied, so a month's count includes paid subs that already lapsed
  // earlier in that month (churn) as well as still-active upcoming ones — this keeps the
  // current month comparable to future months. Whole calendar month.
  //
  // CURRENT MONTH (m0) is FROZEN: read from reporting.SubscriptionExpirySnapshot — the
  // cohort captured on the month's first rollup (see ensureExpirySnapshot above) — so the
  // number no longer shrinks as drivers renew; it answers "how many were due to expire this
  // month as of the 1st". FUTURE months (m1–m3) stay live from production.drivers: they are
  // an outlook, and each gets frozen in turn when its 1st arrives. Fallback: a month with no
  // snapshot row (report re-runs for months predating the snapshot table) uses the live
  // count, which for a past month reflects TODAY's drivers table — the old drifting
  // behavior. No prior-day baseline on any of these (delta "—").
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
  await ensureExpirySnapshot();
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

  // Frozen m0 cohort + renewed-of-cohort in one query: cohortCount = drivers frozen into
  // the report month's snapshot; renewedCount = how many of THOSE drivers made a
  // subscription payment (businessDataset.Payments, category='subscription') at any time
  // during that calendar month — i.e. of the ones due to expire, how many recharged again.
  // (Payment-based on purpose: state-based "endDate moved past month-end" misses renewals
  // that sync late or start after a lapse.) COUNT(DISTINCT p.driverId) counts only joined
  // rows, so it is exactly the cohort∩payers size.
  const [snapRow] = await query(
    'SELECT COUNT(DISTINCT s.driverId) AS cohortCount, COUNT(DISTINCT p.driverId) AS renewedCount ' +
    'FROM ' + SNAPSHOT_TABLE + ' s ' +
    'LEFT JOIN ( SELECT DISTINCT driverId FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "  WHERE category = 'subscription' AND driverId IS NOT NULL " +
    '  AND DATE_TRUNC(DATE(createdAt, "Asia/Kolkata"), MONTH) = DATE(@m0) ) p ' +
    'ON p.driverId = s.driverId ' +
    'WHERE s.snapshotMonth = DATE(@m0)',
    { m0: expiryMonths[0].moStr }
  );
  const frozenCohort = Number((snapRow || {}).cohortCount || 0);
  const cohortRenewed = Number((snapRow || {}).renewedCount || 0);
  const hasSnapshot = frozenCohort > 0;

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

  // ── Membership Waterfall (month-to-date) ──
  // Bridges the active-membership stock across the report month:
  //   Opening (1st) + New + Win-backs + Renewed-of-expiring − Expired-so-far ± Adj = Closing.
  // The three payer buckets are DISJOINT partitions of "distinct subscription payers in
  // [month start .. reportDate]" by two facts: is the driver in the month's frozen expiry
  // cohort, and was this their first-ever payment?
  //   new      = first-ever payment in window AND not in cohort (a cohort member's "first"
  //              payment is a renewal in substance — their membership predates Payments rows);
  //   renewed  = any payer in the cohort (matches sub_expiry_renewed_m0, window-capped);
  //   winback  = repeat payer not in cohort (expired in an earlier month, came back).
  // expired = ALL cohort members due by reportDate (gross expiry wave), renewed added back
  // as the recovery — net churn = expired − renewed. The bridge does NOT force-balance:
  // Opening/Closing come from the frozen membershipActive snapshot while the flows come from
  // payments/cohort joins (different definitions — the CLAUDE.md flag-vs-paid seam), and
  // real movements outside the buckets exist (mid-month cancellations of later-month plans,
  // early renewers not yet due). The remainder is emitted honestly as mw_drift and rendered
  // as a "±Adj" bar, so the chart always closes and the gap stays visible and debuggable.
  const mtdStart = expiryMonths[0].moStr;
  const [openRow] = await query(
    'SELECT active_count FROM `bwi-cabswalle.reporting.v_membership_daily` ' +
    'WHERE istDate = DATE(@m0)',
    { m0: mtdStart }
  );
  const [wf] = await query(
    'WITH sub AS ( ' +
    '  SELECT driverId, DATE(createdAt, "Asia/Kolkata") AS d ' +
    '  FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "  WHERE category = 'subscription' AND driverId IS NOT NULL ), " +
    'firsts AS ( SELECT driverId, MIN(d) AS firstDate FROM sub GROUP BY driverId ), ' +
    'win_payers AS ( ' +
    '  SELECT DISTINCT s.driverId, f.firstDate FROM sub s JOIN firsts f USING (driverId) ' +
    '  WHERE s.d BETWEEN DATE(@m0) AND DATE(@d) ), ' +
    'cohort AS ( SELECT driverId, membershipEndDate FROM ' + SNAPSHOT_TABLE +
    '  WHERE snapshotMonth = DATE(@m0) ) ' +
    'SELECT ' +
    '  (SELECT COUNT(*) FROM win_payers w LEFT JOIN cohort c USING (driverId) ' +
    '    WHERE c.driverId IS NULL AND w.firstDate >= DATE(@m0)) AS new_members, ' +
    '  (SELECT COUNT(*) FROM win_payers w JOIN cohort c USING (driverId)) AS renewed, ' +
    '  (SELECT COUNT(*) FROM win_payers w LEFT JOIN cohort c USING (driverId) ' +
    '    WHERE c.driverId IS NULL AND w.firstDate < DATE(@m0)) AS winbacks, ' +
    '  (SELECT COUNT(*) FROM cohort WHERE membershipEndDate <= DATE(@d)) AS expired_due ',
    { m0: mtdStart, d: reportDate }
  );
  const mwOpening = Number((openRow || {}).active_count || 0);
  const mwNew = Number((wf || {}).new_members || 0);
  const mwRenewed = Number((wf || {}).renewed || 0);
  const mwWinback = Number((wf || {}).winbacks || 0);
  const mwExpired = Number((wf || {}).expired_due || 0);
  const mwClosing = activeMembership;
  const mwDrift = mwClosing - (mwOpening + mwNew + mwRenewed + mwWinback - mwExpired);

  // ── Renewal rate by plan group / by city — last 3 COMPLETED months ──
  // Population = the frozen expiry cohorts of the 3 months before the report month
  // (completed months only, so rates are final and don't drift through the month; the
  // pre-mechanism months were backfilled by reconstruction). "Renewed" = the cohort
  // driver made a subscription payment during their OWN expiry month — same rule as
  // sub_expiry_renewed_m0. Rates are pooled (sum renewed ÷ sum cohort across the 3
  // months), so a big promo cohort weighs in proportionally (April 2026's ~15k lapsed
  // plusplan wave is real and included).
  // Plan groups by actual duration (DriversMembershipHistory medians): Monthly =
  // monthly + plusplan (both 30-day products), Quarterly = quarterly (90d), and
  // Half-yearly (180d) / Yearly (365d) kept SEPARATE — they are distinct products, not
  // one "annual" bucket; customoffer (no fixed duration) is excluded. Only Monthly and
  // Quarterly are currently on sale — Half-yearly/Yearly bars reflect legacy cohorts.
  // City = production.drivers.city (current value), label trimmed to the part before
  // the comma. Top 5 cities by RATE among cities with a pooled cohort ≥ 50 (the floor
  // keeps 2-driver towns from posting misleading 100% rates).
  // Duties = businessDataset.TripsConfirmed (a row = a phone-number exchange, i.e. the
  // driver actually RECEIVED a customer connection; the driver column is partnerId).
  // Each cohort driver is bucketed by duties received in the CALENDAR MONTH BEFORE
  // their expiry month (0 / 1–2 / 3–5 / 6+) — the value-received → renewal correlation.
  // value = rate in % (1dp); priorValue = pooled cohort size (display metadata, same
  // stash-a-rank precedent as the challan/agents sections — NOT a prior-day value).
  const rrRows = await query(
    'WITH cohorts AS ( ' +
    '  SELECT snapshotMonth, driverId, LOWER(IFNULL(membershipPlan, "")) AS plan ' +
    '  FROM ' + SNAPSHOT_TABLE + ' ' +
    '  WHERE snapshotMonth BETWEEN DATE_SUB(DATE(@m0), INTERVAL 3 MONTH) ' +
    '    AND DATE_SUB(DATE(@m0), INTERVAL 1 MONTH) ), ' +
    'payers AS ( ' +
    '  SELECT DISTINCT DATE_TRUNC(DATE(createdAt, "Asia/Kolkata"), MONTH) AS pm, driverId ' +
    '  FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "  WHERE category = 'subscription' AND driverId IS NOT NULL " +
    '  AND DATE(createdAt, "Asia/Kolkata") >= DATE_SUB(DATE(@m0), INTERVAL 3 MONTH) ' +
    '  AND DATE(createdAt, "Asia/Kolkata") < DATE(@m0) ), ' +
    'joined AS ( ' +
    '  SELECT c.driverId, c.snapshotMonth, c.plan, d.city, ' +
    '  IF(p.driverId IS NOT NULL, 1, 0) AS renewed ' +
    '  FROM cohorts c ' +
    '  LEFT JOIN payers p ON p.driverId = c.driverId AND p.pm = c.snapshotMonth ' +
    '  LEFT JOIN `bwi-cabswalle.production.drivers` d ON d.driverId = c.driverId ), ' +
    'plan_grp AS ( ' +
    '  SELECT CASE ' +
    "    WHEN plan IN ('monthly', 'plusplan') THEN 'Monthly' " +
    "    WHEN plan = 'quarterly' THEN 'Quarterly' " +
    "    WHEN plan = 'halfyearly' THEN 'Half-yearly' " +
    "    WHEN plan = 'yearly' THEN 'Yearly' END AS label, " +
    '  COUNT(*) AS cohort, SUM(renewed) AS renewed ' +
    '  FROM joined GROUP BY 1 HAVING label IS NOT NULL ), ' +
    'city_grp AS ( ' +
    '  SELECT TRIM(SPLIT(city, ",")[OFFSET(0)]) AS label, ' +
    '  COUNT(*) AS cohort, SUM(renewed) AS renewed ' +
    '  FROM joined WHERE city IS NOT NULL AND TRIM(city) != "" ' +
    '  GROUP BY 1 HAVING cohort >= 50 ' +
    '  ORDER BY SAFE_DIVIDE(renewed, cohort) DESC LIMIT 5 ), ' +
    'duty_grp AS ( ' +
    '  SELECT CASE WHEN IFNULL(du.n, 0) = 0 THEN "0" WHEN du.n <= 2 THEN "1-2" ' +
    '    WHEN du.n <= 5 THEN "3-5" ELSE "6+" END AS label, ' +
    '  COUNT(*) AS cohort, SUM(j.renewed) AS renewed ' +
    '  FROM joined j ' +
    '  LEFT JOIN ( ' +
    '    SELECT partnerId AS driverId, DATE_TRUNC(DATE(createdAt, "Asia/Kolkata"), MONTH) AS dm, COUNT(*) AS n ' +
    '    FROM `bwi-cabswalle.businessDataset.TripsConfirmed` ' +
    '    WHERE partnerId IS NOT NULL GROUP BY 1, 2 ' +
    '  ) du ON du.driverId = j.driverId AND du.dm = DATE_SUB(j.snapshotMonth, INTERVAL 1 MONTH) ' +
    '  GROUP BY 1 ) ' +
    "SELECT 'plan' AS kind, label, cohort, renewed FROM plan_grp " +
    'UNION ALL ' +
    "SELECT 'city', label, cohort, renewed FROM city_grp " +
    'UNION ALL ' +
    "SELECT 'duty', label, cohort, renewed FROM duty_grp",
    { m0: mtdStart }
  );
  const rrRate = (r) => Math.round((r.cohort ? (Number(r.renewed) / Number(r.cohort)) * 100 : 0) * 10) / 10;

  const metrics = [
    mk('headline',  'subscription_revenue',  'Subscription Revenue',  val(reportDate, 'revenue'),          val(prior, 'revenue'),          'inr'),
    mk('breakdown', 'new_user_subscription', 'New User Subscription Revenue', val(reportDate, 'new_user_revenue'), val(prior, 'new_user_revenue'), 'inr'),
    mk('breakdown', 'old_user_subscription', 'Old User Subscription Revenue', val(reportDate, 'old_user_revenue'), val(prior, 'old_user_revenue'), 'inr'),
    mk('breakdown', 'active_membership',     'Active Membership',     activeMembership,                   priorMembership,                'count'),
  ];

  // Expiry-count row per month (report month + next 3). The current month (m0) shows the
  // FROZEN cohort (live fallback when no snapshot exists for it) and is immediately followed
  // by two renewal rows: "Renewed of Expiring" = renewals out of that frozen cohort, and
  // "Recharged" = ALL renewal payers in the month (any driver — the two answer different
  // questions and neither is a subset of the other). Later months show expiry only.
  // No prior-day baseline on any of these (delta shown as "—").
  for (let k = 0; k < expiryMonths.length; k++) {
    const em = expiryMonths[k];
    const monthTag = em.label.replace('Expiring ', '');
    metrics.push(mk('breakdown', em.key, em.label,
      k === 0 && hasSnapshot ? frozenCohort : expCountOf(em.moStr), null, 'count'));
    if (k === 0) {
      if (hasSnapshot) {
        metrics.push(mk('breakdown', 'sub_expiry_renewed_m0', `Renewed of Expiring ${monthTag}`, cohortRenewed, null, 'count'));
      }
      metrics.push(mk('breakdown', 'sub_renewed_m0', `Recharged ${monthTag}`, currentMonthRenewals, null, 'count'));
    }
  }

  // Membership-waterfall rows (month-to-date). Consumed by the render layer's waterfall
  // chart (keys are positional; the mw_ prefix keeps them out of the breakdown table).
  // Signs live in the RENDERER (expired drawn as an outflow); values here are raw counts
  // except mw_drift, which is signed. No prior-day baseline on any of these.
  {
    const monthTag = expiryMonths[0].label.replace('Expiring ', '');
    const [, mm, dd] = reportDate.split('-');
    const dayTag = `${Number(dd)} ${MONTH_ABBR[Number(mm) - 1]}`;
    metrics.push(
      mk('breakdown', 'mw_opening', `Active at 1 ${MONTH_ABBR[Number(mm) - 1]} (${monthTag})`, mwOpening, null, 'count'),
      mk('breakdown', 'mw_new',     `Waterfall: new members MTD`,          mwNew,     null, 'count'),
      mk('breakdown', 'mw_winback', `Waterfall: win-backs MTD`,            mwWinback, null, 'count'),
      mk('breakdown', 'mw_renewed', `Waterfall: renewed of expiring MTD`,  mwRenewed, null, 'count'),
      mk('breakdown', 'mw_expired', `Waterfall: expired so far ${monthTag}`, mwExpired, null, 'count'),
      mk('breakdown', 'mw_drift',   `Waterfall: net adjustment`,           mwDrift,   null, 'count'),
      mk('breakdown', 'mw_closing', `Active at ${dayTag}`,                 mwClosing, null, 'count'),
    );
  }

  // Renewal-rate rows (chart-only, rr_ prefix keeps them out of the breakdown table).
  // Fixed keys for plans; positional keys for the top-5 cities (label carries the city).
  // priorValue = pooled cohort size (see the rr query comment) — no prior-day baseline.
  const PLAN_ORDER = ['Yearly', 'Half-yearly', 'Quarterly', 'Monthly'];
  for (const label of PLAN_ORDER) {
    const r = rrRows.find((x) => x.kind === 'plan' && x.label === label);
    if (r) {
      const key = `rr_plan_${label.toLowerCase().replace(/[^a-z]/g, '')}`;
      metrics.push({ ...mk('breakdown', key, label, rrRate(r), null, 'pct'), priorValue: Number(r.cohort) });
    }
  }
  rrRows.filter((x) => x.kind === 'city')
    .sort((a, b) => rrRate(b) - rrRate(a))
    .forEach((r, i) => {
      metrics.push({ ...mk('breakdown', `rr_city_${i + 1}`, r.label, rrRate(r), null, 'pct'), priorValue: Number(r.cohort) });
    });
  // Duty buckets — fixed keys, ascending duty-count order (labels carry the range).
  const DUTY_ORDER = [['0', 'rr_duty_0'], ['1-2', 'rr_duty_1_2'], ['3-5', 'rr_duty_3_5'], ['6+', 'rr_duty_6p']];
  for (const [label, key] of DUTY_ORDER) {
    const r = rrRows.find((x) => x.kind === 'duty' && x.label === label);
    if (r) {
      metrics.push({ ...mk('breakdown', key, label, rrRate(r), null, 'pct'), priorValue: Number(r.cohort) });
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
