-- Weekly suvidha: SUM wrapper over v_suvidha_daily. amount & serviceCharge are flow;
-- the module derives revenue = serviceCharge/1.18 from the weekly sum.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  grp,
  SUM(amount)        AS amount,
  SUM(tax)           AS tax,
  SUM(serviceCharge) AS serviceCharge,
  SUM(net_revenue)   AS net_revenue
FROM `bwi-cabswalle.reporting.v_suvidha_daily`
GROUP BY 1, 2;
