CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_state_wise_suvidha` AS
WITH date_params AS (
  SELECT
    CURRENT_DATE("Asia/Kolkata") AS today,

    CASE 
      WHEN EXTRACT(MONTH FROM CURRENT_DATE("Asia/Kolkata")) >= 4 
      THEN DATE(EXTRACT(YEAR FROM CURRENT_DATE("Asia/Kolkata")), 4, 1)
      ELSE DATE(EXTRACT(YEAR FROM CURRENT_DATE("Asia/Kolkata")) - 1, 4, 1)
    END AS financial_year_start
),

tabl1 AS (
  SELECT 
    driverId
  FROM `bwi-cabswalle.businessDataset.Wallet`, date_params
  WHERE category = "suvidha"
    AND DATE(createdAt, "Asia/Kolkata") 
        BETWEEN financial_year_start AND today

  UNION ALL

  SELECT 
    driverId
  FROM `bwi-cabswalle.businessDataset.Payments`, date_params
  WHERE category = "suvidha"
    AND DATE(createdAt, "Asia/Kolkata") 
        BETWEEN financial_year_start AND today
),

base AS (
  SELECT
    TRIM(SPLIT(d.city, ',')[SAFE_OFFSET(1)]) AS state
  FROM tabl1 AS t
  LEFT JOIN `bwi-cabswalle.businessDataset.drivers` AS d 
    ON t.driverId = d.driverId
  WHERE d.city IS NOT NULL
    AND TRIM(d.city) != ''
)

SELECT
  state,
  COUNT(*) AS suvidha_count
FROM base
WHERE state IS NOT NULL
  AND state != ''
GROUP BY state
ORDER BY suvidha_count DESC;