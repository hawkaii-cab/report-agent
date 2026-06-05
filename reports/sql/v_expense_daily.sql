-- Report 8 (expenses) metric definition: daily marketing expenses (Google Ads + Influencer).
-- Source: expenses.marketingExpense (native table).
-- Both Google Ads and Influencer are monthly-averaged and displayed daily: sum(month_so_far) / mtd.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_expense_daily` AS
WITH monthly_calc AS (
  SELECT
    Date                               AS istDate,
    SUM(IFNULL(Google_Ads, 0)) OVER(
      PARTITION BY DATE_TRUNC(Date, MONTH)
      ORDER BY Date
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS month_total_google_ads,
    SUM(IFNULL(Influencer, 0)) OVER(
      PARTITION BY DATE_TRUNC(Date, MONTH)
      ORDER BY Date
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS month_total_influencer,
    EXTRACT(DAY FROM Date) AS mtd
  FROM `bwi-cabswalle.expenses.marketingExpense`
)
SELECT
  istDate,
  SAFE_DIVIDE(month_total_google_ads, mtd) AS google_ads,
  SAFE_DIVIDE(month_total_influencer, mtd) AS influencer,
  SAFE_DIVIDE(month_total_google_ads, mtd) + SAFE_DIVIDE(month_total_influencer, mtd) AS total_expense
FROM monthly_calc;
