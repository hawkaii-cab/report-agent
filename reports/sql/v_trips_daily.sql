-- Trips Analytics: trips created per IST day from businessDataset.Trips,
-- split by tripType (one-way / round-trip). NULL tripType rows are excluded.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_trips_daily` AS
SELECT
  istDate,

  SUM(created_trips) AS created_trips,
  SUM(confirmed_trips) AS confirmed_trips,
  SUM(connected_trips) AS connected_trips,
  SUM(one_way_trips) AS one_way_trips,
  SUM(round_trips) AS round_trips,
  SUM(missed_trips) AS missed_trips,
  SUM(tried_trips) AS tried_trips

FROM (
  -- Created, connected, one-way, round, missed, tried from Trips table
  SELECT
    DATE(CAST(createdAt AS TIMESTAMP), 'Asia/Kolkata') AS istDate,

    COUNT(DISTINCT tripId) AS created_trips,

    0 AS confirmed_trips,

    COUNT(DISTINCT IF(COALESCE(Connected_Call_Count, 0) > 0, tripId, NULL)) AS connected_trips,

    COUNT(DISTINCT IF(tripType = 'one-way', tripId, NULL)) AS one_way_trips,

    COUNT(DISTINCT IF(tripType = 'round-trip', tripId, NULL)) AS round_trips,

    COUNT(DISTINCT IF(
      COALESCE(callMetaCustomerTriggeredCallCount, 0) <= 0
      AND COALESCE(callsCount, 0) <= 0 AND COALESCE(Connected_Call_Count, 0) <=0,
      tripId,
      NULL
    )) AS missed_trips,

    COUNT(DISTINCT IF(
      COALESCE(callMetaCustomerTriggeredCallCount, 0) > 0 AND COALESCE(Connected_Call_Count, 0) <=0,
      tripId,
      NULL
    )) AS tried_trips

  FROM `bwi-cabswalle.businessDataset.Trips`
  GROUP BY 1

  UNION ALL

  -- Confirmed trips from TripsConfirmed table
  SELECT
    DATE(CAST(createdAt AS TIMESTAMP), 'Asia/Kolkata') AS istDate,

    0 AS created_trips,

    COUNT(DISTINCT tripId) AS confirmed_trips,

    0 AS connected_trips,
    0 AS one_way_trips,
    0 AS round_trips,
    0 AS missed_trips,
    0 AS tried_trips

  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  GROUP BY 1
)

GROUP BY istDate
ORDER BY istDate;