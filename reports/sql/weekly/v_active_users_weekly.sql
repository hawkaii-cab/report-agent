-- Weekly snapshot metrics: STOCK counts from DriverDailySnapshot (active 7d/30d + activeToday)
-- from the latest snapshot row within each week, and average premium drivers count over the week.
-- Covers both the users weekly module (premiumDrivers) and the active_users weekly module.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_active_users_weekly` AS
WITH aggregated AS (
  SELECT
    DATE_TRUNC(snapshotDate, WEEK(MONDAY)) AS weekStart,
    AVG(premiumDrivers) AS avgPremiumDrivers
  FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot`
  GROUP BY 1
),
latest AS (
  SELECT
    DATE_TRUNC(snapshotDate, WEEK(MONDAY)) AS weekStart,
    activeToday,
    activeUsers7d,
    activeUsers30d
  FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot`
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY DATE_TRUNC(snapshotDate, WEEK(MONDAY)) ORDER BY snapshotDate DESC) = 1
)
SELECT
  l.weekStart,
  a.avgPremiumDrivers AS premiumDrivers,
  l.activeToday,
  l.activeUsers7d,
  l.activeUsers30d
FROM latest l
JOIN aggregated a ON l.weekStart = a.weekStart;
