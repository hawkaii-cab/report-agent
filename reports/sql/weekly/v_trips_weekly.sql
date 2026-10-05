-- Weekly Trips Analytics: SUM wrapper over v_trips_daily
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_trips_weekly` AS
WITH trips_dedup AS (
  SELECT
    DATE_TRUNC(DATE(MIN(CAST(createdAt AS TIMESTAMP)), 'Asia/Kolkata'), WEEK(MONDAY)) AS week_start_date,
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

trips_weekly AS (
  SELECT
    week_start_date,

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
  GROUP BY week_start_date
),

confirmed_weekly AS (
  SELECT
    DATE_TRUNC(DATE(MIN(CAST(createdAt AS TIMESTAMP)), 'Asia/Kolkata'), WEEK(MONDAY)) AS week_start_date,
    tripId
  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  GROUP BY tripId
),

confirmed_weekly_count AS (
  SELECT
    week_start_date,
    COUNT(DISTINCT tripId) AS confirmed_trips
  FROM confirmed_weekly
  GROUP BY week_start_date
)

SELECT
  t.week_start_date,
  DATE_ADD(t.week_start_date, INTERVAL 6 DAY) AS week_end_date,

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

FROM trips_weekly t
LEFT JOIN confirmed_weekly_count c
  ON t.week_start_date = c.week_start_date

ORDER BY t.week_start_date;