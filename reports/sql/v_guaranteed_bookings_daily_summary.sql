CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_guaranteed_bookings_daily_summary` AS

SELECT
  DATE(createdAt, 'Asia/Kolkata') AS created_at,

  COUNT(DISTINCT tripId) AS total_created_trips,

  COUNT(DISTINCT IF(
    status NOT IN ("cancelledByCustomer", "cancelledByDriver", "cancelled"),
    tripId,
    NULL
  )) AS total_active_bookings,

  COUNT(DISTINCT IF(
    assignedDriverId IS NOT NULL
    AND status NOT IN ("cancelledByCustomer", "cancelledByDriver","cancelled"),
    tripId,
    NULL
  )) AS driver_assigned,

  COUNT(DISTINCT IF(
    LOWER(status) IN ("started", "tripstarted", "trip_started", "completed", "tripcompleted", "trip_completed"),
    tripId,
    NULL
  )) AS trip_started,

  COUNT(DISTINCT IF(
    LOWER(status) IN ("completed", "tripcompleted", "trip_completed"),
    tripId,
    NULL
  )) AS trip_completed,

  COUNT(DISTINCT IF(
    status = "cancelledByCustomer",
    tripId,
    NULL
  )) AS cancelled_by_customer,

  COUNT(DISTINCT IF(
    status = "cancelledByDriver",
    tripId,
    NULL
  )) AS cancelled_by_driver,

  COUNT(DISTINCT IF(
    status IN ("cancelledByCustomer", "cancelledByDriver","cancelled")
    AND cancelledAt IS NOT NULL
    AND startDate IS NOT NULL
    AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) > 60,
    tripId,
    NULL
  )) AS trips_cancelled_before_60_min,

  COUNT(DISTINCT IF(
    status IN ("cancelledByCustomer", "cancelledByDriver","cancelled")
    AND cancelledAt IS NOT NULL
    AND startDate IS NOT NULL
    AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) BETWEEN 0 AND 60,
    tripId,
    NULL
  )) AS trips_cancelled_within_60_min

FROM `bwi-cabswalle.businessDataset.guaranteedTrips`

GROUP BY created_at
ORDER BY created_at DESC;