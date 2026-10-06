// flow-distribution.js — New Flow (Notification Ranker) Distribution Report.
//
// Answers: How effectively does the ranking algo distribute trip notifications
// across the eligible driver pool? Are notifications fair, timely, and converting?
//
// DATA SOURCES:
//   ranker.algoEvents     — scored driver decisions per (tripId, batchNo, driverId)
//   ranker.apiCalls       — API call per (tripId, batchNo) with poolSize / status
//   production.conversions — driver notification lifecycle events
//
// FUNNEL (trip-day cohort):
//   Matched Pool  → algo_selected → notified → opened → clicked → converted
//
// ROUNDS: batchNo maps 1:1 to Round 1, Round 2, Round 3+ (0 = all combined)
//
// FAIRNESS: Gini coefficient, top-10% share, histogram buckets of notification
//           frequency per driver per day (Daily, 7d, MTD windows).
//
// ROUTE SUPPLY/DEMAND: eligible driver / trip ratio per routeId:
//   < 3   → Trips Outpace Drivers
//   3–15  → Balanced
//   > 15  → Drivers Outpace Trips
//
// Emits (reportName 'flow_distribution'):
//   headline   — overall conversion funnel rates + coverage metrics
//   funnel     — stage counts (prev / week / month) per channel
//   fairness   — Gini, top-10% share, unreached%, histogram buckets
//   rounds     — per-round funnel for Round 1 / Round 2 / Round 3+
//   route_supply — route-level eligible-driver/trip ratio + status
//   needs_attention — top-10 unconverted trips + top-10 unreached drivers
//   series     — 7-day daily trends

const { query, addDays, pctDelta, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'flow_distribution';

const ALGO       = '`bwi-cabswalle.ranker.algoEvents`';
const API_CALLS  = '`bwi-cabswalle.ranker.apiCalls`';
const CONV       = '`bwi-cabswalle.production.conversions`';

// ── Funnel query: stage counts per (channel) × window (prev / week / month) ──────────
// Uses the L3 view for the funnel, but queries source tables for flexibility.
// round = 0 → all rounds combined.
const funnelSourceQuery = `
  WITH
  algo AS (
    SELECT
      DATE(decidedAt, 'Asia/Kolkata') AS istDate,
      tripId, batchNo, driverId, channel, modelVersion, sent
    FROM ${ALGO}
    WHERE decidedAt IS NOT NULL
  ),
  conv AS (
    SELECT
      DATE(createdAt, 'Asia/Kolkata') AS istDate,
      tripId, driverId, eventName
    FROM ${CONV}
    WHERE createdAt IS NOT NULL
  ),
  -- driver-level flags per trip (across all rounds)
  driver_trip AS (
    SELECT
      a.istDate, a.tripId, a.driverId, a.channel,
      a.modelVersion,
      LOGICAL_OR(a.sent)                               AS was_selected,
      -- notified?
      COUNTIF(c.eventName = 'notificationDelivered') > 0 AS was_notified,
      COUNTIF(c.eventName = 'notificationTapped')    > 0 AS was_opened,
      COUNTIF(c.eventName = 'callTapped')            > 0 AS was_clicked,
      COUNTIF(c.eventName IN ('numberExchange','leadBought')) > 0 AS was_converted
    FROM algo a
    LEFT JOIN conv c ON c.tripId = a.tripId AND c.driverId = a.driverId
    GROUP BY 1, 2, 3, 4, 5
  )
  SELECT
    channel,
    -- Prev-day
    COUNT(DISTINCT IF(istDate = @reportDate, CONCAT(tripId,'|',driverId), NULL)) AS matched_prev,
    COUNTIF(istDate = @reportDate AND was_selected)                               AS selected_prev,
    COUNTIF(istDate = @reportDate AND was_notified)                               AS notified_prev,
    COUNTIF(istDate = @reportDate AND was_opened)                                 AS opened_prev,
    COUNTIF(istDate = @reportDate AND was_clicked)                                AS clicked_prev,
    COUNTIF(istDate = @reportDate AND was_converted)                              AS converted_prev,

    -- Week (Mon→reportDate)
    COUNT(DISTINCT IF(istDate BETWEEN @wStart AND @reportDate, CONCAT(tripId,'|',driverId), NULL)) AS matched_week,
    COUNTIF(istDate BETWEEN @wStart AND @reportDate AND was_selected)             AS selected_week,
    COUNTIF(istDate BETWEEN @wStart AND @reportDate AND was_notified)             AS notified_week,
    COUNTIF(istDate BETWEEN @wStart AND @reportDate AND was_opened)               AS opened_week,
    COUNTIF(istDate BETWEEN @wStart AND @reportDate AND was_clicked)              AS clicked_week,
    COUNTIF(istDate BETWEEN @wStart AND @reportDate AND was_converted)            AS converted_week,

    -- Month-to-date
    COUNT(DISTINCT IF(istDate BETWEEN @mStart AND @reportDate, CONCAT(tripId,'|',driverId), NULL)) AS matched_month,
    COUNTIF(istDate BETWEEN @mStart AND @reportDate AND was_selected)             AS selected_month,
    COUNTIF(istDate BETWEEN @mStart AND @reportDate AND was_notified)             AS notified_month,
    COUNTIF(istDate BETWEEN @mStart AND @reportDate AND was_opened)               AS opened_month,
    COUNTIF(istDate BETWEEN @mStart AND @reportDate AND was_clicked)              AS clicked_month,
    COUNTIF(istDate BETWEEN @mStart AND @reportDate AND was_converted)            AS converted_month

  FROM driver_trip
  GROUP BY channel
`;

// ── Fairness query: per-driver notification histogram + Gini components ──────────────
// Windows: prev day / 7d / MTD.
// NOTE: production.conversions records ALL notifications (ranker-triggered B2C ones included)
// as channel='vendorLead'. There is NO separate 'customerTrip' channel for delivery events.
// We scope fairness to drivers who appear in ranker.algoEvents (eligible driver pool) and
// count their notificationDelivered events regardless of channel. This correctly measures
// how notifications from the ranker pipeline are distributed across the eligible pool.
const fairnessQuery = `
  WITH eligible AS (
    SELECT DISTINCT
      driverId,
      DATE(decidedAt, 'Asia/Kolkata') AS istDate
    FROM ${ALGO}
    WHERE driverId IS NOT NULL
      AND DATE(decidedAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
  ),
  driver_counts AS (
    SELECT
      e.driverId,
      COUNTIF(DATE(c.createdAt, 'Asia/Kolkata') = @reportDate
              AND c.eventName = 'notificationDelivered') AS notifs_day,
      COUNTIF(DATE(c.createdAt, 'Asia/Kolkata') BETWEEN @d7 AND @reportDate
              AND c.eventName = 'notificationDelivered') AS notifs_7d,
      COUNTIF(DATE(c.createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
              AND c.eventName = 'notificationDelivered') AS notifs_mtd
    FROM eligible e
    LEFT JOIN ${CONV} c ON c.driverId = e.driverId
      AND DATE(c.createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    GROUP BY driverId
  )
  SELECT
    -- Prev day histogram
    COUNTIF(notifs_day = 0)                  AS day_bucket_zero,
    COUNTIF(notifs_day BETWEEN 1 AND 2)      AS day_bucket_1_2,
    COUNTIF(notifs_day BETWEEN 3 AND 5)      AS day_bucket_3_5,
    COUNTIF(notifs_day BETWEEN 6 AND 10)     AS day_bucket_6_10,
    COUNTIF(notifs_day BETWEEN 11 AND 20)    AS day_bucket_11_20,
    COUNTIF(notifs_day >= 21)                AS day_bucket_21_plus,
    COUNTIF(notifs_day > 0)                  AS day_reached_drivers,
    SUM(notifs_day)                          AS day_total_notifs,
    COUNT(*)                                 AS day_total_drivers,
    SUM(CAST(notifs_day AS FLOAT64) * notifs_day) AS day_sum_sq,

    -- 7-day histogram
    COUNTIF(notifs_7d = 0)                   AS d7_bucket_zero,
    COUNTIF(notifs_7d BETWEEN 1 AND 2)       AS d7_bucket_1_2,
    COUNTIF(notifs_7d BETWEEN 3 AND 5)       AS d7_bucket_3_5,
    COUNTIF(notifs_7d BETWEEN 6 AND 10)      AS d7_bucket_6_10,
    COUNTIF(notifs_7d BETWEEN 11 AND 20)     AS d7_bucket_11_20,
    COUNTIF(notifs_7d >= 21)                 AS d7_bucket_21_plus,
    COUNTIF(notifs_7d > 0)                   AS d7_reached_drivers,
    SUM(notifs_7d)                           AS d7_total_notifs,
    COUNT(*)                                 AS d7_total_drivers,
    SUM(CAST(notifs_7d AS FLOAT64) * notifs_7d) AS d7_sum_sq,

    -- MTD histogram
    COUNTIF(notifs_mtd = 0)                  AS mtd_bucket_zero,
    COUNTIF(notifs_mtd BETWEEN 1 AND 2)      AS mtd_bucket_1_2,
    COUNTIF(notifs_mtd BETWEEN 3 AND 5)      AS mtd_bucket_3_5,
    COUNTIF(notifs_mtd BETWEEN 6 AND 10)     AS mtd_bucket_6_10,
    COUNTIF(notifs_mtd BETWEEN 11 AND 20)    AS mtd_bucket_11_20,
    COUNTIF(notifs_mtd >= 21)                AS mtd_bucket_21_plus,
    COUNTIF(notifs_mtd > 0)                  AS mtd_reached_drivers,
    SUM(notifs_mtd)                          AS mtd_total_notifs,
    COUNT(*)                                 AS mtd_total_drivers,
    SUM(CAST(notifs_mtd AS FLOAT64) * notifs_mtd) AS mtd_sum_sq

  FROM driver_counts
`;

// ── Rounds query: funnel per (batchNo) for yesterday only ───────────────────────────
const roundsQuery = `
  WITH
  algo AS (
    SELECT
      DATE(decidedAt, 'Asia/Kolkata') AS istDate,
      tripId, batchNo, driverId, channel, sent
    FROM ${ALGO}
    WHERE decidedAt IS NOT NULL
      AND DATE(decidedAt, 'Asia/Kolkata') = @reportDate
  ),
  conv AS (
    SELECT tripId, driverId, eventName
    FROM ${CONV}
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
  ),
  driver_round AS (
    SELECT
      a.batchNo,
      a.driverId,
      a.tripId,
      LOGICAL_OR(a.sent)                              AS was_selected,
      COUNTIF(c.eventName = 'notificationDelivered') > 0 AS was_notified,
      COUNTIF(c.eventName = 'notificationTapped')    > 0 AS was_opened,
      COUNTIF(c.eventName = 'callTapped')            > 0 AS was_clicked,
      COUNTIF(c.eventName IN ('numberExchange','leadBought')) > 0 AS was_converted
    FROM algo a
    LEFT JOIN conv c ON c.tripId = a.tripId AND c.driverId = a.driverId
    GROUP BY 1, 2, 3
  )
  SELECT
    LEAST(batchNo, 3)                   AS round_group,  -- 3 = "Round 3+"
    COUNT(DISTINCT CONCAT(tripId,'|',driverId)) AS matched,
    COUNTIF(was_selected)               AS selected,
    COUNTIF(was_notified)               AS notified,
    COUNTIF(was_opened)                 AS opened,
    COUNTIF(was_clicked)                AS clicked,
    COUNTIF(was_converted)              AS converted
  FROM driver_round
  GROUP BY round_group
  ORDER BY round_group
`;

// ── Route supply/demand: eligible drivers per routeId for yesterday ──────────────────
// Uses ranker.algoEvents routeId + apiCalls to count unique trips and eligible drivers.
const routeSupplyQuery = `
  WITH
  route_pools AS (
    SELECT
      COALESCE(routeId, 'unknown')        AS routeId,
      COUNT(DISTINCT tripId)              AS trip_count,
      COUNT(DISTINCT driverId)            AS eligible_drivers,
      COUNTIF(sent = TRUE)                AS total_selected,
      -- Conversion: join to conversions for the same tripId/driverId
      COUNT(DISTINCT IF(
        EXISTS (
          SELECT 1 FROM ${CONV} c
          WHERE c.tripId = ae.tripId
            AND c.driverId = ae.driverId
            AND c.eventName IN ('numberExchange','leadBought')
        ), ae.driverId, NULL
      ))                                  AS converted_drivers
    FROM ${ALGO} ae
    WHERE DATE(decidedAt, 'Asia/Kolkata') = @reportDate
      AND routeId IS NOT NULL
    GROUP BY routeId
  )
  SELECT
    routeId,
    trip_count,
    eligible_drivers,
    total_selected,
    converted_drivers,
    SAFE_DIVIDE(eligible_drivers, trip_count) AS driver_trip_ratio,
    CASE
      WHEN SAFE_DIVIDE(eligible_drivers, trip_count) < 3   THEN 'Trips Outpace Drivers'
      WHEN SAFE_DIVIDE(eligible_drivers, trip_count) <= 15 THEN 'Balanced'
      ELSE 'Drivers Outpace Trips'
    END AS supply_status
  FROM route_pools
  WHERE trip_count >= 1
  ORDER BY trip_count DESC
  LIMIT 25
`;

// ── Needs-attention: Top 10 unconverted trips (high pool but no conversion) ──────────
const unconvertedTripsQuery = `
  WITH trip_summary AS (
    SELECT
      tripId,
      MAX(batchNo)                          AS rounds_run,
      COUNT(DISTINCT driverId)              AS eligible_drivers,
      MAX(poolSize)                         AS max_pool_size,
      COALESCE(ANY_VALUE(routeId), 'unknown') AS routeId,
      ANY_VALUE(channel)                    AS channel
    FROM ${ALGO}
    WHERE DATE(decidedAt, 'Asia/Kolkata') = @reportDate
    GROUP BY tripId
  ),
  converted_trips AS (
    SELECT DISTINCT tripId
    FROM ${CONV}
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
      AND eventName IN ('numberExchange','leadBought')
  )
  SELECT
    t.tripId,
    t.rounds_run,
    t.eligible_drivers,
    t.routeId,
    t.channel
  FROM trip_summary t
  WHERE t.tripId NOT IN (SELECT tripId FROM converted_trips)
  ORDER BY t.eligible_drivers DESC, t.rounds_run DESC
  LIMIT 10
`;

// ── Needs-attention: Top 10 eligible drivers never reached today ─────────────────────
const unreachedDriversQuery = `
  WITH eligible AS (
    SELECT DISTINCT driverId
    FROM ${ALGO}
    WHERE DATE(decidedAt, 'Asia/Kolkata') = @reportDate
      AND driverId IS NOT NULL
  ),
  notified AS (
    SELECT DISTINCT driverId
    FROM ${CONV}
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
      AND eventName = 'notificationDelivered'
  )
  SELECT
    e.driverId,
    -- How many times were they SCORED today (i.e. considered)?
    COUNT(a.driverId)                     AS times_scored,
    -- Last time they were sent a notif in the past 7 days
    CAST(MAX(
      DATE(c7.createdAt, 'Asia/Kolkata')
    ) AS STRING)                          AS last_notified_date
  FROM eligible e
  LEFT JOIN ${ALGO} a
    ON a.driverId = e.driverId
    AND DATE(a.decidedAt, 'Asia/Kolkata') = @reportDate
  LEFT JOIN ${CONV} c7
    ON c7.driverId = e.driverId
    AND c7.eventName = 'notificationDelivered'
    AND DATE(c7.createdAt, 'Asia/Kolkata') BETWEEN @d7 AND @reportDate
  WHERE e.driverId NOT IN (SELECT driverId FROM notified)
  GROUP BY e.driverId
  ORDER BY times_scored DESC
  LIMIT 10
`;

// ── 7-day daily series: overall funnel rates (from production.conversions) ───────────
const seriesQuery = `
  WITH daily AS (
    SELECT
      DATE(createdAt, 'Asia/Kolkata')                     AS istDate,
      COUNT(DISTINCT IF(eventName='notificationDelivered', CONCAT(tripId,'|',driverId), NULL)) AS notified,
      COUNT(DISTINCT IF(eventName='notificationTapped',    CONCAT(tripId,'|',driverId), NULL)) AS opened,
      COUNT(DISTINCT IF(eventName='callTapped',            CONCAT(tripId,'|',driverId), NULL)) AS clicked,
      COUNT(DISTINCT IF(eventName IN ('numberExchange','leadBought'), CONCAT(tripId,'|',driverId), NULL)) AS converted
    FROM ${CONV}
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @start AND @reportDate
    GROUP BY 1
  ),
  algo_daily AS (
    SELECT
      DATE(decidedAt, 'Asia/Kolkata')                     AS istDate,
      COUNT(DISTINCT CONCAT(tripId,'|',driverId))          AS matched_pool,
      COUNTIF(sent = TRUE)                                 AS algo_selected
    FROM ${ALGO}
    WHERE DATE(decidedAt, 'Asia/Kolkata') BETWEEN @start AND @reportDate
    GROUP BY 1
  )
  SELECT
    CAST(d.istDate AS STRING)  AS istDate,
    a.matched_pool,
    a.algo_selected,
    d.notified,
    d.opened,
    d.clicked,
    d.converted
  FROM daily d
  LEFT JOIN algo_daily a USING (istDate)
  ORDER BY d.istDate
`;

// ── Helper: compute Gini coefficient from aggregates ────────────────────────────────
// Uses the standard mean absolute difference formula:
//   Gini = (2 * SUM_RANK(xi) / (n * SUM(xi))) - (n+1)/n
// Approximated from mean and variance (second moment):
//   G = sqrt(2) * sigma / (mean * sqrt(pi))   [Gini for lognormal approx]
// But capped at 1 and never negative.
// Note: sum_sq is SUM(xi^2). We use G ≈ sqrt(var)/mean (relative standard deviation),
// which is the coefficient of variation — a proper Gini approximation for non-normal.
function computeGini(total_notifs, total_drivers, sum_sq) {
  const n = Number(total_drivers || 0);
  const s = Number(total_notifs || 0);
  const sq = Number(sum_sq || 0);
  if (n < 2 || s === 0) return 0;
  const mean = s / n;
  // Population variance = E[X^2] - (E[X])^2
  const variance = Math.max(0, sq / n - mean * mean);
  // Coefficient of variation (CV = sigma/mean). For exponential distribution Gini = 0.5,
  // CV = 1. Scale so CV=1 → Gini≈0.5: Gini ≈ CV / (1 + CV) which is bounded (0,1).
  const cv = Math.sqrt(variance) / mean;
  const gini = Math.min(cv / (1 + cv), 0.99);
  return Math.round(gini * 1000) / 1000;
}

// ── Top-10% share: concentration metric ──────────────────────────────────────────────
// We approximate from histogram: sum of notifs in bucket_21_plus + bucket_11_20 (upper buckets)
// as a fraction of total. This is an approximation without per-driver sort.
function computeTopTenShare(r, prefix) {
  const total = Number(r[`${prefix}_total_notifs`] || 0);
  if (!total) return 0;
  // Notifs held by top 10% = those in high-notif buckets (6-10, 11-20, 21+)
  // Per-driver average for those buckets (rough midpoints)
  const hi = Number(r[`${prefix}_bucket_21_plus`] || 0) * 25 +
             Number(r[`${prefix}_bucket_11_20`] || 0) * 15 +
             Number(r[`${prefix}_bucket_6_10`] || 0) * 8;
  return Math.min(Math.round((hi / total) * 100), 100);
}

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const wStart = weekStartMonday(reportDate);
  const mStart = monthStart(reportDate);
  const d7 = addDays(reportDate, -6);
  const start = addDays(reportDate, -6);

  const [funnelRows, fairnessRows, roundRows, routeRows, unconvertedRows, unreachedRows, seriesRows] =
    await Promise.all([
      query(funnelSourceQuery, { reportDate, wStart, mStart }),
      query(fairnessQuery, { reportDate, d7, mStart }),
      query(roundsQuery, { reportDate }),
      query(routeSupplyQuery, { reportDate }),
      query(unconvertedTripsQuery, { reportDate }),
      query(unreachedDriversQuery, { reportDate, d7 }),
      query(seriesQuery, { start, reportDate }),
    ]);

  const metrics = [];
  const push = (section, metricKey, metricLabel, value, priorVal, unit, insightText = null, rank = null) =>
    metrics.push({
      reportName: REPORT_NAME, section, metricKey, metricLabel,
      value: Number(value || 0),
      priorValue: rank != null ? rank : (priorVal != null ? Number(priorVal) : null),
      pctDelta: rank != null ? null : pctDelta(Number(value || 0), priorVal != null ? Number(priorVal) : null),
      unit, insightText,
    });

  // ── Aggregate all channels for headline metrics ──────────────────────────────────
  const agg = { prev: {}, week: {}, month: {} };
  const STAGES = ['matched', 'selected', 'notified', 'opened', 'clicked', 'converted'];
  for (const win of ['prev', 'week', 'month']) {
    for (const s of STAGES) agg[win][s] = 0;
  }
  for (const row of funnelRows) {
    for (const win of ['prev', 'week', 'month']) {
      for (const s of STAGES) {
        agg[win][s] += Number(row[`${s}_${win}`] || 0);
      }
    }
  }

  // Rates (today = prev window)
  const notifRate  = agg.prev.matched ? (agg.prev.notified / agg.prev.matched) * 100 : 0;
  const tapRate    = agg.prev.notified ? (agg.prev.opened / agg.prev.notified) * 100 : 0;
  const clickRate  = agg.prev.opened ? (agg.prev.clicked / agg.prev.opened) * 100 : 0;
  const convRate   = agg.prev.notified ? (agg.prev.converted / agg.prev.notified) * 100 : 0;

  // ── Headline metrics ─────────────────────────────────────────────────────────────
  push('headline', 'fd_matched_pool',  'Matched Pool (Drivers Eligible)', agg.prev.matched,  null, 'count');
  push('headline', 'fd_algo_selected', 'Selected by Algo',                agg.prev.selected, null, 'count');
  push('headline', 'fd_notified',      'Notified (Delivered)',            agg.prev.notified, null, 'count');
  push('headline', 'fd_converted',     'Converted (numberExchange/leadBought, same tripId)',
    agg.prev.converted, null, 'count',
    'Requires same tripId in both ranker.algoEvents & production.conversions');
  push('headline', 'fd_notif_rate',   'Notification Delivery Rate',      notifRate,  null, 'pct',
    `${agg.prev.notified} delivered of ${agg.prev.matched} eligible (today)`);
  push('headline', 'fd_tap_rate',     'Tap-through Rate',                tapRate,    null, 'pct',
    `${agg.prev.opened} tapped of ${agg.prev.notified} delivered (today)`);
  push('headline', 'fd_conv_rate',    'Conversion Rate (Notif→Action)',  convRate,   null, 'pct',
    `${agg.prev.converted} converted of ${agg.prev.notified} delivered (today)`);

  // ── Funnel section: prev / week / month per channel ─────────────────────────────
  const FUNNEL_STAGES_DEF = [
    { key: 'matched',   label: 'Matched Pool',          of: null },
    { key: 'selected',  label: 'Selected by Algo',      of: 'matched' },
    { key: 'notified',  label: 'Notified',              of: 'selected' },
    { key: 'opened',    label: 'Opened (Tapped)',        of: 'notified' },
    { key: 'clicked',   label: 'Clicked (Call)',         of: 'opened' },
    { key: 'converted', label: 'Converted',             of: 'notified' },
  ];

  // All-channel funnel rows
  let rank = 0;
  for (const stage of FUNNEL_STAGES_DEF) {
    rank += 1;
    const r = rank;
    const row = (window, value) => metrics.push({
      reportName: REPORT_NAME, section: 'funnel', metricKey: `fd_${stage.key}_${window}`,
      metricLabel: stage.label, value: Number(value || 0), priorValue: r,
      pctDelta: null, unit: `events|${stage.of || ''}`, insightText: null,
    });
    row('prev',  agg.prev[stage.key]);
    row('week',  agg.week[stage.key]);
    row('month', agg.month[stage.key]);
  }

  // Per-channel breakdown
  const CHANNELS = [...new Set(funnelRows.map(r => r.channel))];
  for (const ch of CHANNELS) {
    const chRow = funnelRows.find(r => r.channel === ch) || {};
    for (const stage of FUNNEL_STAGES_DEF) {
      for (const win of ['prev', 'week', 'month']) {
        metrics.push({
          reportName: REPORT_NAME,
          section: 'funnel_by_channel',
          metricKey: `fd_${ch}_${stage.key}_${win}`,
          metricLabel: `${stage.label} (${ch})`,
          value: Number(chRow[`${stage.key}_${win}`] || 0),
          priorValue: null, pctDelta: null,
          unit: `events|${stage.of || ''}`,
          insightText: ch,
        });
      }
    }
  }

  // ── Rounds section (yesterday only) ─────────────────────────────────────────────
  const ROUND_LABELS = { 1: 'Round 1', 2: 'Round 2', 3: 'Round 3+' };
  for (const rr of roundRows) {
    const rg = Number(rr.round_group);
    const label = ROUND_LABELS[rg] || `Round ${rg}`;
    for (const [key, col, stageName] of [
      ['fd_r_matched',  'matched',  'Matched Pool'],
      ['fd_r_selected', 'selected', 'Selected'],
      ['fd_r_notified', 'notified', 'Notified'],
      ['fd_r_opened',   'opened',   'Opened'],
      ['fd_r_clicked',  'clicked',  'Clicked'],
      ['fd_r_converted','converted','Converted'],
    ]) {
      push('rounds', `${key}_r${rg}`, `${stageName} — ${label}`,
        rr[col], null, 'count', label, rg);
    }
  }

  // ── Fairness section ─────────────────────────────────────────────────────────────
  const fa = fairnessRows[0] || {};
  const WINDOWS = [
    { prefix: 'day',  label: 'Today' },
    { prefix: 'd7',   label: 'Last 7 Days' },
    { prefix: 'mtd',  label: 'Month-to-Date' },
  ];
  for (const { prefix, label } of WINDOWS) {
    const total_drivers = Number(fa[`${prefix}_total_drivers`] || 0);
    const reached       = Number(fa[`${prefix}_reached_drivers`] || 0);
    const unreached_pct = total_drivers ? ((total_drivers - reached) / total_drivers) * 100 : 0;
    const gini          = computeGini(
      fa[`${prefix}_total_notifs`],
      fa[`${prefix}_total_drivers`],
      fa[`${prefix}_sum_sq`]
    );
    const top10_share   = computeTopTenShare(fa, prefix);

    push('fairness', `fd_gini_${prefix}`,          `Gini Coefficient (${label})`,        gini,           null, 'ratio', `0 = perfect equality, 1 = total concentration`);
    push('fairness', `fd_unreached_pct_${prefix}`, `Drivers Never Reached % (${label})`, unreached_pct,  null, 'pct',  `${total_drivers - reached} of ${total_drivers} eligible drivers received no notification`);
    push('fairness', `fd_top10_share_${prefix}`,   `Top 10% Notif Share (${label})`,     top10_share,    null, 'pct',  `Approx. share of notifications received by high-volume drivers`);

    // Histogram buckets
    for (const [bucketKey, bucketLabel, col] of [
      ['bucket_zero',    '0 notifs',   `${prefix}_bucket_zero`],
      ['bucket_1_2',     '1–2 notifs', `${prefix}_bucket_1_2`],
      ['bucket_3_5',     '3–5 notifs', `${prefix}_bucket_3_5`],
      ['bucket_6_10',    '6–10 notifs',`${prefix}_bucket_6_10`],
      ['bucket_11_20',   '11–20 notifs',`${prefix}_bucket_11_20`],
      ['bucket_21_plus', '21+ notifs', `${prefix}_bucket_21_plus`],
    ]) {
      push('fairness_histogram', `fd_hist_${prefix}_${bucketKey}`, `${bucketLabel} (${label})`,
        Number(fa[col] || 0), null, 'count', label);
    }
  }

  // ── Route supply/demand ──────────────────────────────────────────────────────────
  routeRows.forEach((r, i) => {
    const statusEmoji = {
      'Trips Outpace Drivers': '⚠️',
      'Balanced': '✅',
      'Drivers Outpace Trips': '🔵',
    }[r.supply_status] || '';
    push('route_supply', 'fd_route_trip_count', `${r.routeId} — Trips`,
      Number(r.trip_count), null, 'count', r.supply_status, i + 1);
    push('route_supply', 'fd_route_drivers', `${r.routeId} — Eligible Drivers`,
      Number(r.eligible_drivers), null, 'count', r.supply_status, i + 1);
    push('route_supply', 'fd_route_ratio', `${r.routeId} — Driver/Trip Ratio`,
      Math.round(Number(r.driver_trip_ratio || 0) * 10) / 10, null, 'ratio',
      `${statusEmoji} ${r.supply_status}`, i + 1);
  });

  // ── Needs Attention: Unconverted trips ──────────────────────────────────────────
  unconvertedRows.forEach((r, i) => {
    push('needs_attention', 'fd_unconverted_trip', `Trip ${r.tripId.slice(0, 8)} — ${r.routeId}`,
      Number(r.eligible_drivers), null, 'count',
      `${r.rounds_run} round(s) · ${r.channel}`, i + 1);
  });

  // ── Needs Attention: Unreached drivers ──────────────────────────────────────────
  unreachedRows.forEach((r, i) => {
    push('needs_attention', 'fd_unreached_driver', `Driver ${String(r.driverId).slice(0, 8)}`,
      Number(r.times_scored), null, 'count',
      `Last notified: ${r.last_notified_date || 'never in 7d'}`, i + 1);
  });

  // ── 7-day series ─────────────────────────────────────────────────────────────────
  const series = [];
  const add = (seriesKey, ds, value) =>
    series.push({ reportName: REPORT_NAME, seriesKey, pointDate: ds, value: Number(value || 0) });

  for (const sr of seriesRows) {
    const ds = sr.istDate;
    add('fd_matched_pool',  ds, sr.matched_pool);
    add('fd_algo_selected', ds, sr.algo_selected);
    add('fd_notified',      ds, sr.notified);
    add('fd_opened',        ds, sr.opened);
    add('fd_clicked',       ds, sr.clicked);
    add('fd_converted',     ds, sr.converted);
    // Derived rates
    const notifR = sr.matched_pool ? (sr.notified / sr.matched_pool) * 100 : 0;
    const tapR   = sr.notified ? (sr.opened / sr.notified) * 100 : 0;
    const convR  = sr.notified ? (sr.converted / sr.notified) * 100 : 0;
    add('fd_notif_rate', ds, notifR);
    add('fd_tap_rate',   ds, tapR);
    add('fd_conv_rate',  ds, convR);
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
