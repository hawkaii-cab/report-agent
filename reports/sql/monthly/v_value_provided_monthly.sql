-- Monthly value-provided: COUNT(DISTINCT) metrics deduped over the calendar month. These CANNOT be
-- summed from the daily view (a driver active on 3 days would be triple-counted), so this
-- rebuilds from source, mirroring v_value_provided_daily with the IST day replaced by
-- DATE_TRUNC(istDay, MONTH).
-- NOTE: the B2B high-volume filter (HAVING COUNT(senderId) > 3) is evaluated PER MONTH here;
-- at monthly volume it essentially never trips, so it's a harmless parity-preserving mirror.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_value_provided_monthly` AS

WITH b2b_count AS (
  SELECT
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) AS monthStart,
    COUNT(DISTINCT senderId) AS b2b_drivers_count
  FROM `bwi-cabswalle.businessDataset.B2bCalls`
  GROUP BY 1
  HAVING COUNT(senderId) > 3
),

suvidha_count AS (
  WITH tbl2 AS (
    SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, driverId FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
    UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
    UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
    UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaRcMobileUpdate`
    UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
    UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
    UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata'), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
  )
  SELECT
    DATE_TRUNC(istDate, MONTH) AS monthStart,
    COUNT(DISTINCT driverId) AS unique_suvidha_drivers
  FROM tbl2
  GROUP BY 1
),

b2c_count AS (
  SELECT
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) AS monthStart,
    COUNT(DISTINCT partnerId) AS b2c_drivers_count,
    COUNT(DISTINCT phoneNo)   AS unique_customers
  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  GROUP BY 1
),

all_active_drivers AS (
  SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) AS monthStart, senderId AS driverId FROM `bwi-cabswalle.businessDataset.B2bCalls`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaRcMobileUpdate`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), driverId FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
  UNION ALL SELECT DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH), partnerId FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
),

overall_unique_count AS (
  SELECT
    monthStart,
    COUNT(DISTINCT driverId) AS total_unique_drivers
  FROM all_active_drivers
  GROUP BY 1
)

SELECT
  total.monthStart AS monthStart,
  IFNULL(b2b.b2b_drivers_count, 0)          AS b2b_drivers_count,
  IFNULL(suvidha.unique_suvidha_drivers, 0) AS unique_suvidha_drivers,
  IFNULL(b2c.b2c_drivers_count, 0)          AS b2c_drivers_count,
  IFNULL(b2c.unique_customers, 0)           AS unique_customers,
  IFNULL(total.total_unique_drivers, 0)     AS total_unique_drivers
FROM overall_unique_count total
LEFT JOIN b2b_count b2b ON total.monthStart = b2b.monthStart
LEFT JOIN suvidha_count suvidha ON total.monthStart = suvidha.monthStart
LEFT JOIN b2c_count b2c ON total.monthStart = b2c.monthStart;
