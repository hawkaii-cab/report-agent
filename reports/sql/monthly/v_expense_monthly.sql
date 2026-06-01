-- Monthly marketing expense: SUM wrapper over v_expense_daily (monthly-averaged daily -> monthly sum).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_expense_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  SUM(google_ads)    AS google_ads,
  SUM(influencer)    AS influencer,
  SUM(total_expense) AS total_expense
FROM `bwi-cabswalle.reporting.v_expense_daily`
GROUP BY 1;
