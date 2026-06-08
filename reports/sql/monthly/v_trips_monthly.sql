-- Monthly Trips Analytics: SUM wrapper over v_trips_daily
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_trips_monthly` AS
WITH trips_dedup AS (
  SELECT
    DATE_TRUNC(DATE(MIN(CAST(createdAt AS TIMESTAMP)), 'Asia/Kolkata'), MONTH) AS month_start_date,
    tripId,

    ANY_VALUE(tripType) AS tripType,

    MAX(COALESCE(Connected_Call_Count, 0)) AS connected_call_count,
    MAX(COALESCE(callMetaCustomerTriggeredCallCount, 0)) AS trigger_call_count,
    MAX(COALESCE(callsCount, 0)) AS calls_count

  FROM `bwi-cabswalle.businessDataset.Trips`
  GROUP BY tripId
),

trips_monthly AS (
  SELECT
    month_start_date,

    COUNT(DISTINCT tripId) AS created_trips,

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
    )) AS round_trips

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
  COALESCE(c.confirmed_trips, 0) AS confirmed_trips,
  t.connected_trips,
  t.tried_trips,
  t.missed_trips,

  t.one_way_trips,
  t.round_trips,


FROM trips_monthly t
LEFT JOIN confirmed_monthly c
  ON t.month_start_date = c.month_start_date

ORDER BY t.month_start_date;