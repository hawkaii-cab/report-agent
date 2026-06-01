-- Monthly suvidha: SUM wrapper over v_suvidha_daily. amount & serviceCharge are flow;
-- the module derives revenue = serviceCharge/1.18 from the monthly sum.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  grp,
  SUM(amount)        AS amount,
  SUM(serviceCharge) AS serviceCharge
FROM `bwi-cabswalle.reporting.v_suvidha_daily`
GROUP BY 1, 2;
