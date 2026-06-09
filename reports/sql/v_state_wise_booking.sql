CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_state_wise_booking` AS
WITH date_params AS (
  SELECT
    CURRENT_DATE("Asia/Kolkata") AS today,

    CASE 
      WHEN EXTRACT(MONTH FROM CURRENT_DATE("Asia/Kolkata")) >= 4 
      THEN DATE(EXTRACT(YEAR FROM CURRENT_DATE("Asia/Kolkata")), 4, 1)
      ELSE DATE(EXTRACT(YEAR FROM CURRENT_DATE("Asia/Kolkata")) - 1, 4, 1)
    END AS financial_year_start
),

wallet_booking AS (
  SELECT 
    driverId
  FROM `bwi-cabswalle.businessDataset.Wallet`, date_params
  WHERE category = "booking"
    AND type = "debit"
    AND DATE(createdAt, "Asia/Kolkata") 
        BETWEEN financial_year_start AND today
),

base AS (
  SELECT
    TRIM(SPLIT(d.city, ',')[SAFE_OFFSET(1)]) AS state
  FROM wallet_booking AS w
  JOIN `bwi-cabswalle.businessDataset.drivers` AS d 
    ON w.driverId = d.driverId
  WHERE d.city IS NOT NULL
    AND TRIM(d.city) != ''
)

SELECT
  state,
  COUNT(*) AS booking_count
FROM base
WHERE state IS NOT NULL
  AND state != ''
GROUP BY state
ORDER BY booking_count DESC;