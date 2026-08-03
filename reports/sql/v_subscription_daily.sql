-- Report 2 (subscription) metric definition: subscription-payment revenue per IST day,
-- split into new (the driver's first-ever subscription) vs old (a renewal) revenue.
--
-- driverId IS NULL rows are EXCLUDED (2026-08-03). A subscription with no driver attached is
-- not a driver subscription: the large ones (> Rs.5,000) are vendor money and are reported
-- separately as Vendor Revenue (reporting.v_vendor_revenue_daily, BUSINESS_REPORT_LOGIC §3);
-- the rest are a tail of ~32 tiny FY-to-date rows (Rs.12,802 gross) that belong to no driver.
-- The exclusion also repairs the new-vs-old split below: PARTITION BY driverId used to lump
-- every driver-less payment into one NULL partition, so exactly one of them counted as "new"
-- and the rest as renewals of a driver that does not exist.
-- NOTE: v_subscription_weekly / v_subscription_monthly are SUM wrappers over this view and
-- inherit the exclusion automatically.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_subscription_daily` AS
WITH sub AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata') AS istDate,
    amount,
    MIN(DATE(createdAt, 'Asia/Kolkata')) OVER (PARTITION BY driverId) AS firstDate
  FROM `bwi-cabswalle.businessDataset.Payments`
  WHERE category = 'subscription'
    AND driverId IS NOT NULL
)
SELECT
  istDate,
  SUM(amount)                              AS revenue,
  COUNT(*)                                 AS payment_count,
  SUM(IF(istDate =  firstDate, amount, 0)) AS new_user_revenue,
  SUM(IF(istDate >  firstDate, amount, 0)) AS old_user_revenue
FROM sub
GROUP BY istDate;
