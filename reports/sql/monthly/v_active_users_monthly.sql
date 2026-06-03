-- Monthly snapshot metrics: STOCK counts from DriverDailySnapshot (active 7d/30d + activeToday)
-- from the latest snapshot row within each month, and average premium drivers count over the month.
-- Covers both the users monthly module (premiumDrivers) and the active_users monthly module.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_active_users_monthly` AS
WITH aggregated AS (
  SELECT
    DATE_TRUNC(snapshotDate, MONTH) AS monthStart,
    AVG(premiumDrivers) AS avgPremiumDrivers
  FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot`
  GROUP BY 1
),
latest AS (
  SELECT
    DATE_TRUNC(snapshotDate, MONTH) AS monthStart,
    activeToday,
    activeUsers7d,
    activeUsers30d
  FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot`
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY DATE_TRUNC(snapshotDate, MONTH) ORDER BY snapshotDate DESC) = 1
)
SELECT
  l.monthStart,
  a.avgPremiumDrivers AS premiumDrivers,
  l.activeToday,
  l.activeUsers7d,
  l.activeUsers30d
FROM latest l
JOIN aggregated a ON l.monthStart = a.monthStart;
