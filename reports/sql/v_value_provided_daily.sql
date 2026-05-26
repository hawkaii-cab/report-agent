CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_value_provided_daily` AS

-- 1. Get high-volume B2B Drivers
WITH b2b_count AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata') AS istDate,
    COUNT(DISTINCT senderId) AS b2b_drivers_count
  FROM `bwi-cabswalle.businessDataset.B2bCalls`
  GROUP BY 1
  HAVING COUNT(senderId) > 3
),

-- 2. Get Unique Suvidha Drivers
suvidha_count AS (
  WITH tbl2 AS (
    SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, driverId FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
    UNION ALL
    SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
    UNION ALL
    SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
    UNION ALL
    SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaRcMobileUpdate`
    UNION ALL
    SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
    UNION ALL
    SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
    UNION ALL
    SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
  )
  SELECT 
    istDate, 
    COUNT(DISTINCT driverId) AS unique_suvidha_drivers 
  FROM tbl2 
  GROUP BY istDate
),

-- 3. Get B2C Trip Counts (+ unique customers = distinct phoneNo per day)
b2c_count AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata') AS istDate,
    COUNT(DISTINCT partnerId) AS b2c_drivers_count,    -- distinct drivers (paid the booking fee)
    COUNT(DISTINCT phoneNo)   AS unique_customers      -- distinct customers (got phone no. exchanged)
  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  GROUP BY 1
),

-- 4. Combine all driver IDs globally to get a true deduplicated daily count
all_active_drivers AS (
  SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, senderId AS driverId FROM `bwi-cabswalle.businessDataset.B2bCalls`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaRcMobileUpdate`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
  UNION ALL
  SELECT DATE(createdAt, 'Asia/Kolkata'), partnerId FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
),

overall_unique_count AS (
  SELECT 
    istDate,
    COUNT(DISTINCT driverId) AS total_unique_drivers
  FROM all_active_drivers
  GROUP BY 1
)

-- 5. Final Master Join
SELECT
  COALESCE(b2b.istDate, suvidha.istDate, b2c.istDate, total.istDate) AS istDate,
  IFNULL(b2b.b2b_drivers_count, 0) AS b2b_drivers_count,
  IFNULL(suvidha.unique_suvidha_drivers, 0) AS unique_suvidha_drivers,
  IFNULL(b2c.b2c_drivers_count, 0) AS b2c_drivers_count,
  IFNULL(b2c.unique_customers, 0) AS unique_customers,
  IFNULL(total.total_unique_drivers, 0) AS total_unique_drivers
FROM overall_unique_count total
LEFT JOIN b2b_count b2b ON total.istDate = b2b.istDate
LEFT JOIN suvidha_count suvidha ON total.istDate = suvidha.istDate
LEFT JOIN b2c_count b2c ON total.istDate = b2c.istDate;