CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_guaranteed_bookings_combined` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS created_at,
  COUNT(DISTINCT tripId) AS bookings,
  COUNT(DISTINCT IF(status = 'pending', tripId, NULL)) AS pending,
  COUNT(DISTINCT IF(status = 'paid', tripId, NULL)) AS paid,
  COUNT(DISTINCT IF(status in( 'driverAssigned','driverAssigningManually'), tripId, NULL)) AS driver_assigned,
  COUNT(DISTINCT IF(status = 'tripLocked', tripId, NULL)) AS trip_locked,
  COUNT(DISTINCT IF(status = 'started', tripId, NULL)) AS trip_started,
  COUNT(DISTINCT IF(status = 'completed', tripId, NULL)) AS trip_completed,
  COUNT(DISTINCT IF(status IN ('cancelled', 'cancelledByDriver', 'cancelledByCustomer'), tripId, NULL)) AS cancelled_trips
FROM `bwi-cabswalle.businessDataset.guaranteedTrips`
WHERE isTest IS NOT TRUE
GROUP BY created_at;
