-- Trips Analytics: trips created per IST day from businessDataset.Trips, split by
-- tripType (one-way / round-trip) and by marketing attribution (Google Ads / organic).
-- NULL tripType rows are excluded from the type split. Attribution capture only began
-- 2026-09-01, so earlier days report 0 Google Ads and land all trips in organic.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_trips_daily` AS
WITH trips_dedup AS (
  SELECT
    DATE(MIN(CAST(createdAt AS TIMESTAMP)), 'Asia/Kolkata') AS istDate,
    tripId,

    ARRAY_AGG(customerId IGNORE NULLS ORDER BY CAST(createdAt AS TIMESTAMP) LIMIT 1)[SAFE_OFFSET(0)] AS customerId,
    ARRAY_AGG(tripType IGNORE NULLS ORDER BY CAST(createdAt AS TIMESTAMP) LIMIT 1)[SAFE_OFFSET(0)] AS tripType,

    MAX(COALESCE(Connected_Call_Count, 0)) AS connected_call_count,
    MAX(COALESCE(callMetaCustomerTriggeredCallCount, 0)) AS trigger_call_count,

    -- Marketing attribution, first non-null value for the trip. Populated only from
    -- 2026-09-01 (the day attribution capture shipped); NULL for every earlier trip.
    ARRAY_AGG(attribution_trafficSource IGNORE NULLS ORDER BY CAST(createdAt AS TIMESTAMP) LIMIT 1)[SAFE_OFFSET(0)] AS attribution_source

  FROM `bwi-cabswalle.businessDataset.Trips`
  GROUP BY tripId
),

trips_daily AS (
  SELECT
    istDate,

    COUNT(DISTINCT tripId) AS created_trips,
    COUNT(DISTINCT customerId) AS customers_creating_trips,

    COUNT(DISTINCT IF(
      connected_call_count > 0,
      tripId,
      NULL
    )) AS connected_trips,

    COUNT(DISTINCT IF(
      connected_call_count = 0
      AND trigger_call_count > 0,
      tripId,
      NULL
    )) AS tried_trips,

    COUNT(DISTINCT IF(
      connected_call_count = 0
      AND trigger_call_count = 0,
      tripId,
      NULL
    )) AS missed_trips,

    COUNT(DISTINCT IF(
      tripType = 'one-way',
      tripId,
      NULL
    )) AS one_way_trips,

    COUNT(DISTINCT IF(
      tripType = 'round-trip',
      tripId,
      NULL
    )) AS round_trips,

    -- Google Ads sourced trips. 'googleads_ads' is a typo variant emitted by the tracker
    -- for the same source, so both spellings count.
    COUNT(DISTINCT IF(
      LOWER(attribution_source) IN ('google_ads', 'googleads_ads'),
      tripId,
      NULL
    )) AS google_ads_trips

  FROM trips_dedup
  GROUP BY istDate
),

confirmed_daily AS (
  SELECT
    DATE(MIN(CAST(createdAt AS TIMESTAMP)), 'Asia/Kolkata') AS istDate,
    tripId
  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  GROUP BY tripId
),

confirmed_daily_count AS (
  SELECT
    istDate,
    COUNT(DISTINCT tripId) AS confirmed_trips
  FROM confirmed_daily
  GROUP BY istDate
)

SELECT
  t.istDate,

  t.created_trips,
  t.customers_creating_trips,
  COALESCE(c.confirmed_trips, 0) AS confirmed_trips,

  t.connected_trips,
  t.tried_trips,
  t.missed_trips,

  t.one_way_trips,
  t.round_trips,

  -- Google Ads vs organic split of created trips. Organic is the residual by definition
  -- (total - Google Ads), so untagged trips count as organic.
  t.google_ads_trips,
  t.created_trips - t.google_ads_trips AS organic_trips,

FROM trips_daily t
LEFT JOIN confirmed_daily_count c
  ON t.istDate = c.istDate

ORDER BY t.istDate;