-- Report 8 (expenses) metric definition: daily marketing expenses (Google Ads + Influencer).
-- Source: expenses.marketingExpense (native table).
-- Both Google Ads and Influencer are monthly-averaged and displayed daily: sum(month) / days_in_month.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_expense_daily` AS
WITH monthly_calc AS (
  SELECT
    Date_                               AS istDate,
    SUM(IFNULL(Google_Ads, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_total_google_ads,
    SUM(IFNULL(Influencer, 0)) OVER(PARTITION BY DATE_TRUNC(Date_, MONTH)) AS month_total_influencer,
    EXTRACT(DAY FROM LAST_DAY(Date_, MONTH)) AS month_days
  FROM `bwi-cabswalle.expenses.marketingExpense`
)
SELECT
  istDate,
  SAFE_DIVIDE(month_total_google_ads, month_days) AS google_ads,
  SAFE_DIVIDE(month_total_influencer, month_days) AS influencer,
  SAFE_DIVIDE(month_total_google_ads, month_days)
    + SAFE_DIVIDE(month_total_influencer, month_days) AS total_expense
FROM monthly_calc;
