-- Monthly users: onboarded_users is a flow -> SUM wrapper. (premium is a snapshot stock,
-- read from v_active_users_monthly by the module, not here.)
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_users_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  SUM(onboarded_users) AS onboarded_users
FROM `bwi-cabswalle.reporting.v_users_daily`
GROUP BY 1;
