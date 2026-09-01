-- View to group subscription payments into plans based on payment amount.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_payment_distribution_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  COUNTIF(amount = 549) AS count_1m,
  COUNTIF(amount IN (749, 999)) AS count_3m,
  COUNTIF(amount = 1299) AS count_6m,
  COUNTIF(amount = 2099) AS count_yearly
FROM `bwi-cabswalle.businessDataset.Payments`
WHERE category = 'subscription'
GROUP BY istDate;
