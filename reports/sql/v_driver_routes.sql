-- Top Driver Routes: groups routes by lowercased route name, calculating active driver counts.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_driver_routes` AS
SELECT
  LOWER(TRIM(route1)) AS route,
  COUNT(DISTINCT driverId) AS driverCount
FROM `bwi-cabswalle.businessDataset.DriverRoutes`
WHERE route1 IS NOT NULL AND route1 != ''
GROUP BY 1;
