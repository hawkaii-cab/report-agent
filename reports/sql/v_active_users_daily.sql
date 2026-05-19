-- Report 6 (active_users) metric definition: distinct drivers who opened the app per day.
-- driverDailyStats.date is the IST calendar day; appAccess marks an app open.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_active_users_daily` AS
SELECT
  date                     AS istDate,
  COUNT(DISTINCT driverId) AS active_drivers
FROM `bwi-cabswalle.production.driverDailyStats`
WHERE appAccess = TRUE
GROUP BY 1;
