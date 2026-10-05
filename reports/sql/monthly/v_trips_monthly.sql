-- Monthly Trips Analytics: SUM wrapper over v_trips_daily
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_trips_monthly` AS
WITH trips_dedup AS (
  SELECT
    DATE_TRUNC(DATE(MIN(CAST(createdAt AS TIMESTAMP)), 'Asia/Kolkata'), MONTH) AS month_start_date,
    tripId,

    ARRAY_AGG(customerId IGNORE NULLS ORDER BY CAST(createdAt AS TIMESTAMP) LIMIT 1)[SAFE_OFFSET(0)] AS customerId,
    ANY_VALUE(tripType) AS tripType,

    MAX(COALESCE(Connected_Call_Count, 0)) AS connected_call_count,
    MAX(COALESCE(callMetaCustomerTriggeredCallCount, 0)) AS trigger_call_count,

    -- Marketing attribution, first non-null value for the trip. Populated only from
    -- 2026-09-01 (the day attribution capture shipped); NULL for every earlier trip.
    ARRAY_AGG(attribution_trafficSource IGNORE NULLS ORDER BY CAST(createdAt AS TIMESTAMP) LIMIT 1)[SAFE_OFFSET(0)] AS attribution_source

  FROM `bwi-cabswalle.businessDataset.Trips`
  GROUP BY tripId
),

trips_monthly AS (
  SELECT
    month_start_date,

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
  GROUP BY month_start_date
),

confirmed_monthly AS (
  SELECT
    DATE_TRUNC(DATE(CAST(createdAt AS TIMESTAMP), 'Asia/Kolkata'), MONTH) AS month_start_date,
    COUNT(DISTINCT tripId) AS confirmed_trips
  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  GROUP BY month_start_date
)

SELECT
  t.month_start_date,
  LAST_DAY(t.month_start_date) AS month_end_date,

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


FROM trips_monthly t
LEFT JOIN confirmed_monthly c
  ON t.month_start_date = c.month_start_date

ORDER BY t.month_start_date;