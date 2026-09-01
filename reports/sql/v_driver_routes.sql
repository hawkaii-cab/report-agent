-- Top Driver Routes: groups routes by lowercased route name, calculating active driver counts.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_driver_routes` AS
WITH base AS (
  SELECT
    DATE(CAST(lastUpdatedAt AS TIMESTAMP), 'Asia/Kolkata') AS istDate,
    CONCAT(LOWER(TRIM(pickupCity)), '-', LOWER(TRIM(dropCity))) AS route,
    driverId
  FROM `bwi-cabswalle.businessDataset.DriverRoutesCurrent`
  WHERE pickupCity IS NOT NULL 
    AND TRIM(pickupCity) != ''
    AND dropCity IS NOT NULL 
    AND TRIM(dropCity) != ''
    AND lastUpdatedAt IS NOT NULL
),

date_spine AS (
  SELECT date AS istDate
  FROM UNNEST(
    GENERATE_DATE_ARRAY(
      (SELECT MIN(istDate) FROM base),
      CURRENT_DATE('Asia/Kolkata')
    )
  ) AS date
),

routes AS (
  SELECT DISTINCT route
  FROM base
),

daily_counts AS (
  SELECT
    istDate,
    route,
    COUNT(DISTINCT driverId) AS driverCount
  FROM base
  GROUP BY istDate, route
)

SELECT
  d.istDate,
  r.route,
  COALESCE(dc.driverCount, 0) AS driverCount
FROM date_spine d
CROSS JOIN routes r
LEFT JOIN daily_counts dc
  ON d.istDate = dc.istDate
 AND r.route = dc.route
ORDER BY d.istDate, r.route
