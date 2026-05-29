-- Weekly snapshot metrics: STOCK counts from DriverDailySnapshot (premium drivers + active
-- 7d/30d + activeToday). NOT summable — take the latest snapshot row within each week.
-- Covers both the users weekly module (premiumDrivers) and the active_users weekly module.
-- Sparse for now: snapshots only exist from 2026-05-21, so early weeks have few/no rows.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_active_users_weekly` AS
SELECT
  DATE_TRUNC(snapshotDate, WEEK(MONDAY)) AS weekStart,
  premiumDrivers,
  activeToday,
  activeUsers7d,
  activeUsers30d
FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot`
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY DATE_TRUNC(snapshotDate, WEEK(MONDAY)) ORDER BY snapshotDate DESC) = 1;
