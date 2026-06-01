-- Weekly users: onboarded_users is a flow -> SUM wrapper. (premium is a snapshot stock,
-- read from v_active_users_weekly by the module, not here.)
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_users_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(onboarded_users) AS onboarded_users
FROM `bwi-cabswalle.reporting.v_users_daily`
GROUP BY 1;
