-- Report 1 (collection) metric definition: gross money collected per IST day, by category.
-- Payments.createdAt is a UTC timestamp; bucket it into the Asia/Kolkata calendar day.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_collection_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  category,
  SUM(amount)                     AS amount,
  SUM(IFNULL(suvidhaTax, 0))      AS suvidhaTax
FROM `bwi-cabswalle.businessDataset.Payments`
GROUP BY 1, 2;
