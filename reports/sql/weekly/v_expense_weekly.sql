-- Weekly marketing expense: SUM wrapper over v_expense_daily (monthly-averaged daily -> weekly sum).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_expense_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(google_ads)    AS google_ads,
  SUM(influencer)    AS influencer,
  SUM(total_expense) AS total_expense
FROM `bwi-cabswalle.reporting.v_expense_daily`
GROUP BY 1;
