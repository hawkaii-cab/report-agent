-- Report 2 (subscription) supporting view: distinct active memberships per IST day, by
-- start/end period overlap. Source: DriversMembershipHistory (one row per period).
-- More accurate than `production.drivers.membershipActive`, which lags by ~1 day for
-- same-day expirations and is a snapshot with no per-day history.
-- NULL endDate is treated as open-ended (rare; ~0.07% of rows). Rows with endDate <
-- startDate (definitionally invalid; ~48 rows) are excluded.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_membership_daily` AS
WITH days AS (
  SELECT day FROM UNNEST(GENERATE_DATE_ARRAY(
    (SELECT MIN(startDate) FROM `bwi-cabswalle.businessDataset.DriversMembershipHistory`),
    CURRENT_DATE('Asia/Kolkata')
  )) AS day
),
periods AS (
  SELECT driverId, startDate, IFNULL(endDate, DATE '9999-12-31') AS endDate
  FROM `bwi-cabswalle.businessDataset.DriversMembershipHistory`
  WHERE startDate IS NOT NULL AND (endDate IS NULL OR endDate >= startDate)
)
SELECT
  d.day                       AS istDate,
  COUNT(DISTINCT p.driverId)  AS active_count
FROM days d
LEFT JOIN periods p
  ON p.startDate <= d.day AND p.endDate >= d.day
GROUP BY d.day;
