-- Report 6 (active_users) per-day trend: count of drivers whose lastAccess fell
-- on a given IST calendar day, captured at the post-midnight snapshot.
-- Source: businessDataset.DriverDailySnapshot (written by syncTableDaily in
-- bwi-cabswalle/functions/process/bigQuerySync.js after syncBusinessDrivers).
-- The snapshot is the only sanctioned per-day activity source; production.driverDailyStats
-- is no longer used.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_active_users_daily` AS
SELECT
  snapshotDate AS istDate,
  activeToday  AS active_drivers
FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot`;
