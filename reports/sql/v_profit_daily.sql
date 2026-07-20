-- Report 10 (profit) metric definition: daily profit.
-- Source views: v_subscription_daily, v_booking_daily, v_collection_daily, v_expense_daily,
--               v_tech_expense_daily, v_other_expense_daily.
-- Net Revenue = (Subscription + Booking + Suvidha Net) / 1.18.
-- Total Expense = Marketing Expense + Tech Expense + Other Expense.
-- Profit = Net Revenue - Total Expense.
--
-- The day spine is the UNION DISTINCT of every component's dates — NOT any single view.
-- Previously `rev` was driven FROM v_subscription_daily and the final SELECT FROM rev, so a
-- day with no subscription row produced no profit row at all, and reports/profit.js reported
-- revenue, total_expense AND profit as 0 — hiding real expense and a real loss. A component
-- with no row for a day must contribute 0 to that day, not delete the day.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_profit_daily` AS
WITH su AS (
  SELECT istDate, SUM(net_revenue) AS net_revenue
  FROM `bwi-cabswalle.reporting.v_suvidha_daily`
  GROUP BY istDate
),
gt AS (
  SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, SUM(advanceAmount) AS guaranteed_revenue
  FROM `bwi-cabswalle.businessDataset.guaranteedTrips`
  WHERE status = 'completed'
  GROUP BY istDate
),
spine AS (
  SELECT istDate FROM `bwi-cabswalle.reporting.v_subscription_daily`
  UNION DISTINCT SELECT istDate FROM `bwi-cabswalle.reporting.v_booking_daily`
  UNION DISTINCT SELECT istDate FROM su
  UNION DISTINCT SELECT istDate FROM gt
  UNION DISTINCT SELECT istDate FROM `bwi-cabswalle.reporting.v_expense_daily`
  UNION DISTINCT SELECT istDate FROM `bwi-cabswalle.reporting.v_tech_expense_daily`
  UNION DISTINCT SELECT istDate FROM `bwi-cabswalle.reporting.v_other_expense_daily`
),
joined AS (
  SELECT
    sp.istDate,
    IFNULL(s.revenue, 0) / 1.18
      + IFNULL(b.booking_revenue, 0) / 1.18
      + IFNULL(su.net_revenue, 0)
      + IFNULL(gt.guaranteed_revenue, 0) / 1.18   AS revenue,
    IFNULL(e.total_expense, 0)                    AS marketing_expense,
    IFNULL(t.total_tech_expense, 0)               AS tech_expense,
    IFNULL(o.total_other_expense, 0)              AS other_expense
  FROM spine sp
  LEFT JOIN `bwi-cabswalle.reporting.v_subscription_daily`  s ON s.istDate = sp.istDate
  LEFT JOIN `bwi-cabswalle.reporting.v_booking_daily`       b ON b.istDate = sp.istDate
  LEFT JOIN su                                                ON su.istDate = sp.istDate
  LEFT JOIN gt                                                ON gt.istDate = sp.istDate
  LEFT JOIN `bwi-cabswalle.reporting.v_expense_daily`       e ON e.istDate = sp.istDate
  LEFT JOIN `bwi-cabswalle.reporting.v_tech_expense_daily`  t ON t.istDate = sp.istDate
  LEFT JOIN `bwi-cabswalle.reporting.v_other_expense_daily` o ON o.istDate = sp.istDate
)
SELECT
  istDate,
  revenue,
  marketing_expense,
  tech_expense,
  other_expense,
  marketing_expense + tech_expense + other_expense AS total_expense,
  revenue - (marketing_expense + tech_expense + other_expense) AS profit
FROM joined;
