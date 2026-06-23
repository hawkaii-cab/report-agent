-- Report 1 (collection) metric definition: gross money collected per IST day, by category.
-- Payments.createdAt is a UTC timestamp; bucket it into the Asia/Kolkata calendar day.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_collection_daily` AS
WITH combined AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata') AS istDate,
    category,
    amount,
    IFNULL(suvidhaTax, 0) AS suvidhaTax,
    IFNULL(suvidhaTax, 0) AS suvidhaTaxPayments
  FROM `bwi-cabswalle.businessDataset.Payments`

  UNION ALL

  SELECT
    DATE(createdAt, 'Asia/Kolkata') AS istDate,
    'suvidha' AS category,
    0 AS amount,
    CASE
      WHEN type = 'debit' AND refund = false THEN amount
      WHEN type = 'credit' AND refund = true THEN -amount
      ELSE 0
    END AS suvidhaTax,
    0 AS suvidhaTaxPayments
  FROM `bwi-cabswalle.businessDataset.Wallet`
  WHERE category = 'suvidha'
)
SELECT
  istDate,
  category,
  SUM(amount) AS amount,
  SUM(suvidhaTax) AS suvidhaTax,
  SUM(suvidhaTaxPayments) AS suvidhaTaxPayments
FROM combined
GROUP BY 1, 2;
