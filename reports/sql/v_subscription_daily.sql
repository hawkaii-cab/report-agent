-- Report 2 (subscription) metric definition: subscription-payment revenue per IST day,
-- split into new (the driver's first-ever subscription) vs old (a renewal) revenue.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_subscription_daily` AS
WITH sub AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata') AS istDate,
    amount,
    MIN(DATE(createdAt, 'Asia/Kolkata')) OVER (PARTITION BY driverId) AS firstDate
  FROM `bwi-cabswalle.businessDataset.Payments`
  WHERE category = 'subscription'
)
SELECT
  istDate,
  SUM(amount)                              AS revenue,
  COUNT(*)                                 AS payment_count,
  SUM(IF(istDate =  firstDate, amount, 0)) AS new_user_revenue,
  SUM(IF(istDate >  firstDate, amount, 0)) AS old_user_revenue
FROM sub
GROUP BY istDate;
