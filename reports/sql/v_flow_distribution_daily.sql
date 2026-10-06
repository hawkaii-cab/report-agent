-- v_flow_distribution_daily.sql
-- New Flow (Notification Ranker) Distribution Report — daily IST-bucketed view.
--
-- SOURCE TABLES:
--   ranker.algoEvents     — one row per (tripId, batchNo, driverId) ranked decision.
--                           `sent=TRUE` means the driver was selected for notification.
--                           `skipReason` explains why a scored driver was NOT sent.
--   ranker.apiCalls       — one row per (tripId, batchNo) ranking API call.
--                           `poolSize` = eligible drivers considered for that batch.
--                           `status`   = 'ok' | 'emptyPool' | 'error'
--   production.conversions — one event row per (tripId, driverId, eventName).
--                           eventName values: notificationDelivered, notificationTapped,
--                           callTapped, numberExchange, leadBought.
--                           channel values: customerTrip, vendorLead, customerLead.
--
-- FUNNEL DEFINITION (cohort = trip day in IST):
--   matched_pool   — distinct (tripId, driverId) pairs scored by the algo (algoEvents)
--   algo_selected  — matched_pool WHERE sent = TRUE
--   notified       — production.conversions WHERE eventName = 'notificationDelivered'
--   opened         — production.conversions WHERE eventName = 'notificationTapped'
--   clicked        — production.conversions WHERE eventName = 'callTapped'
--   converted      — production.conversions WHERE eventName IN ('numberExchange','leadBought')
--
-- ROUND MAPPING: batchNo = 1 → Round 1, batchNo = 2 → Round 2, etc.
-- CHANNEL: customerTrip, vendorLead, customerLead
-- MODEL VERSION: modelVersion column (e.g. 'notif_ranker_v1')
--
-- Emitted columns: istDate, channel, modelVersion, round,
--   matched_pool, algo_selected, notified, opened, clicked, converted
--
-- Also emits per-driver fairness metrics for the Gini/distribution analysis:
--   driver_notif_count (distinct drivers notified per day, for histogram)

CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_flow_distribution_daily` AS

WITH

-- 1. Algo ranking events — one row per (tripId, batchNo, driverId), IST-bucketed on decidedAt.
algo AS (
  SELECT
    DATE(decidedAt, 'Asia/Kolkata')     AS istDate,
    tripId,
    batchNo,
    driverId,
    channel,
    modelVersion,
    sent,
    skipReason,
    poolSize,
    isFairness
  FROM `bwi-cabswalle.ranker.algoEvents`
  WHERE decidedAt IS NOT NULL
),

-- 2. API calls — one row per (tripId, batchNo), IST-bucketed on receivedAt.
api AS (
  SELECT
    DATE(receivedAt, 'Asia/Kolkata')    AS istDate,
    tripId,
    batchNo,
    modelVersion,
    SAFE_CAST(JSON_VALUE(trip, '$.tripSource') AS STRING) AS tripSource,
    poolSize,
    eligible,
    status
  FROM `bwi-cabswalle.ranker.apiCalls`
  WHERE receivedAt IS NOT NULL
),

-- 3. Conversion events — one row per (tripId, driverId, eventName).
conv AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata')     AS istDate,
    tripId,
    driverId,
    eventName,
    channel
  FROM `bwi-cabswalle.production.conversions`
  WHERE createdAt IS NOT NULL
),

-- 4. Funnel per (istDate, channel, modelVersion, round=batchNo)
-- Matched pool = distinct driverIds scored (all algo rows, regardless of sent).
-- Selected     = sent = TRUE.
funnel AS (
  SELECT
    a.istDate,
    COALESCE(a.channel, 'unknown')                        AS channel,
    COALESCE(a.modelVersion, 'unknown')                   AS modelVersion,
    a.batchNo                                              AS round,
    COUNT(DISTINCT a.driverId)                             AS matched_pool,
    COUNTIF(a.sent = TRUE)                                 AS algo_selected,

    -- Notified: conversions joined by (tripId, driverId) — a driver is "notified" for this
    -- round if their notification was delivered for the same tripId on the same IST date.
    COUNT(DISTINCT IF(
      nc.driverId IS NOT NULL, a.driverId, NULL
    ))                                                     AS notified,

    -- Opened (tapped)
    COUNT(DISTINCT IF(
      tc.driverId IS NOT NULL, a.driverId, NULL
    ))                                                     AS opened,

    -- Clicked (callTapped)
    COUNT(DISTINCT IF(
      cc.driverId IS NOT NULL, a.driverId, NULL
    ))                                                     AS clicked,

    -- Converted (numberExchange or leadBought)
    COUNT(DISTINCT IF(
      xc.driverId IS NOT NULL, a.driverId, NULL
    ))                                                     AS converted

  FROM algo a

  -- notificationDelivered join
  LEFT JOIN (
    SELECT DISTINCT tripId, driverId FROM conv
    WHERE eventName = 'notificationDelivered'
  ) nc ON nc.tripId = a.tripId AND nc.driverId = a.driverId

  -- notificationTapped join
  LEFT JOIN (
    SELECT DISTINCT tripId, driverId FROM conv
    WHERE eventName = 'notificationTapped'
  ) tc ON tc.tripId = a.tripId AND tc.driverId = a.driverId

  -- callTapped join
  LEFT JOIN (
    SELECT DISTINCT tripId, driverId FROM conv
    WHERE eventName = 'callTapped'
  ) cc ON cc.tripId = a.tripId AND cc.driverId = a.driverId

  -- numberExchange or leadBought join
  LEFT JOIN (
    SELECT DISTINCT tripId, driverId FROM conv
    WHERE eventName IN ('numberExchange', 'leadBought')
  ) xc ON xc.tripId = a.tripId AND xc.driverId = a.driverId

  GROUP BY 1, 2, 3, 4
),

-- 5. Aggregate across all rounds per (istDate, channel, modelVersion) — the "total" view.
funnel_total AS (
  SELECT
    istDate,
    channel,
    modelVersion,
    0                                                      AS round,  -- 0 = all rounds combined
    SUM(matched_pool)                                      AS matched_pool,
    SUM(algo_selected)                                     AS algo_selected,
    SUM(notified)                                          AS notified,
    SUM(opened)                                            AS opened,
    SUM(clicked)                                           AS clicked,
    SUM(converted)                                         AS converted
  FROM funnel
  GROUP BY 1, 2, 3
),

-- 6. Per-driver notification counts per day (for Gini / fairness histogram).
driver_daily AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata')     AS istDate,
    driverId,
    COUNTIF(eventName = 'notificationDelivered') AS notifs_received
  FROM `bwi-cabswalle.production.conversions`
  WHERE createdAt IS NOT NULL
    AND driverId IS NOT NULL
  GROUP BY 1, 2
),

-- 7. Fairness histogram buckets per day.
fairness AS (
  SELECT
    istDate,
    COUNTIF(notifs_received = 0)        AS bucket_zero,   -- never notified (today)
    COUNTIF(notifs_received BETWEEN 1 AND 2)  AS bucket_1_2,
    COUNTIF(notifs_received BETWEEN 3 AND 5)  AS bucket_3_5,
    COUNTIF(notifs_received BETWEEN 6 AND 10) AS bucket_6_10,
    COUNTIF(notifs_received BETWEEN 11 AND 20) AS bucket_11_20,
    COUNTIF(notifs_received >= 21)      AS bucket_21_plus,
    COUNT(DISTINCT driverId)            AS unique_drivers_notified,

    -- Gini numerator: SUM(|xi - xj|) / (2 * n^2 * mean)
    -- Approximated via sorted rank method: Gini = (2 * SUM(rank * x)) / (n * SUM(x)) - (n+1)/n
    -- We store the components and compute in JS to avoid BigQuery complexity.
    SUM(notifs_received)                AS total_notifs,
    COUNT(*)                            AS total_drivers,
    SUM(notifs_received * notifs_received) AS sum_sq   -- for variance-based Gini approx

  FROM driver_daily
  GROUP BY 1
)

-- UNION: per-round rows + all-rounds-combined (round=0)
SELECT
  f.istDate,
  f.channel,
  f.modelVersion,
  f.round,
  f.matched_pool,
  f.algo_selected,
  f.notified,
  f.opened,
  f.clicked,
  f.converted,
  fa.bucket_zero,
  fa.bucket_1_2,
  fa.bucket_3_5,
  fa.bucket_6_10,
  fa.bucket_11_20,
  fa.bucket_21_plus,
  fa.unique_drivers_notified,
  fa.total_notifs,
  fa.total_drivers,
  fa.sum_sq
FROM funnel f
LEFT JOIN fairness fa ON fa.istDate = f.istDate

UNION ALL

SELECT
  ft.istDate,
  ft.channel,
  ft.modelVersion,
  ft.round,
  ft.matched_pool,
  ft.algo_selected,
  ft.notified,
  ft.opened,
  ft.clicked,
  ft.converted,
  fa.bucket_zero,
  fa.bucket_1_2,
  fa.bucket_3_5,
  fa.bucket_6_10,
  fa.bucket_11_20,
  fa.bucket_21_plus,
  fa.unique_drivers_notified,
  fa.total_notifs,
  fa.total_drivers,
  fa.sum_sq
FROM funnel_total ft
LEFT JOIN fairness fa ON fa.istDate = ft.istDate;
