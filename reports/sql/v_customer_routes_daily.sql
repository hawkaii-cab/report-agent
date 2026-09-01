-- Top Customer Routes: groups routes by lowercased pickup and drop cities, calculating daily trip counts.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_customer_routes_daily` AS
SELECT
  DATE(CAST(createdAt AS TIMESTAMP), 'Asia/Kolkata') AS istDate,
  LOWER(TRIM(customerPickupCity)) AS fromCity,
  LOWER(TRIM(customerDropCity)) AS toCity,
  COUNT(*) AS tripCount
FROM `bwi-cabswalle.businessDataset.Trips`
WHERE customerPickupCity IS NOT NULL
  AND customerDropCity IS NOT NULL
GROUP BY 1, 2, 3;
