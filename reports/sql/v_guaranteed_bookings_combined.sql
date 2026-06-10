CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_guaranteed_bookings_combined` AS
SELECT
  -- BOOKINGS (total_active_bookings)
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)
    AND status NOT IN ("cancelledByCustomer", "cancelledByDriver"), tripId, NULL
  )) AS bookings_prev,
  
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)
    AND status NOT IN ("cancelledByCustomer", "cancelledByDriver"), tripId, NULL
  )) AS bookings_week,

  COUNT(DISTINCT IF(
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) = DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
    AND status NOT IN ("cancelledByCustomer", "cancelledByDriver"), tripId, NULL
  )) AS bookings_month,

  -- DRIVER ASSIGNED
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)
    AND assignedDriverId IS NOT NULL AND status NOT IN ("cancelledByCustomer", "cancelledByDriver"), tripId, NULL
  )) AS driver_assigned_prev,
  
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)
    AND assignedDriverId IS NOT NULL AND status NOT IN ("cancelledByCustomer", "cancelledByDriver"), tripId, NULL
  )) AS driver_assigned_week,

  COUNT(DISTINCT IF(
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) = DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
    AND assignedDriverId IS NOT NULL AND status NOT IN ("cancelledByCustomer", "cancelledByDriver"), tripId, NULL
  )) AS driver_assigned_month,

  -- TRIP STARTED
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)
    AND LOWER(status) IN ("started", "tripstarted", "trip_started", "completed", "tripcompleted", "trip_completed"), tripId, NULL
  )) AS trip_started_prev,

  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)
    AND LOWER(status) IN ("started", "tripstarted", "trip_started", "completed", "tripcompleted", "trip_completed"), tripId, NULL
  )) AS trip_started_week,

  COUNT(DISTINCT IF(
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) = DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
    AND LOWER(status) IN ("started", "tripstarted", "trip_started", "completed", "tripcompleted", "trip_completed"), tripId, NULL
  )) AS trip_started_month,

  -- TRIP COMPLETED
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)
    AND LOWER(status) IN ("completed", "tripcompleted", "trip_completed"), tripId, NULL
  )) AS trip_completed_prev,

  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)
    AND LOWER(status) IN ("completed", "tripcompleted", "trip_completed"), tripId, NULL
  )) AS trip_completed_week,

  COUNT(DISTINCT IF(
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) = DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
    AND LOWER(status) IN ("completed", "tripcompleted", "trip_completed"), tripId, NULL
  )) AS trip_completed_month,

  -- TRIPS CANCELLED BEFORE 60 MIN
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)
    AND status IN ("cancelledByCustomer", "cancelledByDriver") AND cancelledAt IS NOT NULL AND startDate IS NOT NULL AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) > 60, tripId, NULL
  )) AS cancelled_before_60_prev,

  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)
    AND status IN ("cancelledByCustomer", "cancelledByDriver") AND cancelledAt IS NOT NULL AND startDate IS NOT NULL AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) > 60, tripId, NULL
  )) AS cancelled_before_60_week,

  COUNT(DISTINCT IF(
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) = DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
    AND status IN ("cancelledByCustomer", "cancelledByDriver") AND cancelledAt IS NOT NULL AND startDate IS NOT NULL AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) > 60, tripId, NULL
  )) AS cancelled_before_60_month,

  -- TRIPS CANCELLED WITHIN 60 MIN
  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)
    AND status IN ("cancelledByCustomer", "cancelledByDriver") AND cancelledAt IS NOT NULL AND startDate IS NOT NULL AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) BETWEEN 0 AND 60, tripId, NULL
  )) AS cancelled_within_60_prev,

  COUNT(DISTINCT IF(
    DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)
    AND status IN ("cancelledByCustomer", "cancelledByDriver") AND cancelledAt IS NOT NULL AND startDate IS NOT NULL AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) BETWEEN 0 AND 60, tripId, NULL
  )) AS cancelled_within_60_week,

  COUNT(DISTINCT IF(
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) = DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
    AND status IN ("cancelledByCustomer", "cancelledByDriver") AND cancelledAt IS NOT NULL AND startDate IS NOT NULL AND TIMESTAMP_DIFF(startDate, cancelledAt, MINUTE) BETWEEN 0 AND 60, tripId, NULL
  )) AS cancelled_within_60_month

FROM `bwi-cabswalle.businessDataset.guaranteedTrips`;
