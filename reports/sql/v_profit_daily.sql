-- Report 10 (profit) metric definition: daily profit.
-- Source views: v_subscription_daily, v_booking_daily, v_collection_daily, v_expense_daily,
--               v_tech_expense_daily, v_other_expense_daily.
-- Net Revenue = (Subscription + Booking + Suvidha Net) / 1.18.
-- Total Expense = Marketing Expense + Tech Expense + Other Expense.
-- Profit = Net Revenue - Total Expense.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_profit_daily` AS
WITH rev AS (
  SELECT
    s.istDate,
    (s.revenue + IFNULL(b.booking_revenue, 0) + IFNULL(su.net_revenue, 0) + IFNULL(gt.guaranteed_revenue, 0)) / 1.18 AS revenue
  FROM `bwi-cabswalle.reporting.v_subscription_daily` s
  LEFT JOIN `bwi-cabswalle.reporting.v_booking_daily` b ON s.istDate = b.istDate
  LEFT JOIN (
    SELECT istDate, SUM(amount - IFNULL(suvidhaTaxPayments, 0)) AS net_revenue
    FROM `bwi-cabswalle.reporting.v_collection_daily`
    WHERE category = 'suvidha' GROUP BY istDate
  ) su ON s.istDate = su.istDate
  LEFT JOIN (
    SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, SUM(advanceAmount) AS guaranteed_revenue
    FROM `bwi-cabswalle.businessDataset.guaranteedTrips`
    WHERE status = 'completed'
    GROUP BY istDate
  ) gt ON s.istDate = gt.istDate
),
exp AS (
  SELECT
    e.istDate,
    e.total_expense AS marketing_expense,
    IFNULL(t.total_tech_expense, 0) AS tech_expense,
    IFNULL(o.total_other_expense, 0) AS other_expense
  FROM `bwi-cabswalle.reporting.v_expense_daily` e
  LEFT JOIN `bwi-cabswalle.reporting.v_tech_expense_daily` t ON e.istDate = t.istDate
  LEFT JOIN `bwi-cabswalle.reporting.v_other_expense_daily` o ON e.istDate = o.istDate
)
SELECT
  r.istDate,
  r.revenue,
  IFNULL(e.marketing_expense, 0) AS marketing_expense,
  IFNULL(e.tech_expense, 0) AS tech_expense,
  IFNULL(e.other_expense, 0) AS other_expense,
  IFNULL(e.marketing_expense, 0) + IFNULL(e.tech_expense, 0) + IFNULL(e.other_expense, 0) AS total_expense,
  r.revenue - (IFNULL(e.marketing_expense, 0) + IFNULL(e.tech_expense, 0) + IFNULL(e.other_expense, 0)) AS profit
FROM rev r
LEFT JOIN exp e ON r.istDate = e.istDate;
