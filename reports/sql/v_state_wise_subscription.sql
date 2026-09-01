CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_state_wise_subscription` AS
WITH date_params AS (
  SELECT
    CURRENT_DATE("Asia/Kolkata") AS today,

    CASE 
      WHEN EXTRACT(MONTH FROM CURRENT_DATE("Asia/Kolkata")) >= 4 
      THEN DATE(EXTRACT(YEAR FROM CURRENT_DATE("Asia/Kolkata")), 4, 1)
      ELSE DATE(EXTRACT(YEAR FROM CURRENT_DATE("Asia/Kolkata")) - 1, 4, 1)
    END AS financial_year_start
),

base AS (
  SELECT
    DATE(p.createdAt, "Asia/Kolkata") AS payment_date,
    TRIM(SPLIT(d.city, ',')[SAFE_OFFSET(1)]) AS state
  FROM `bwi-cabswalle.businessDataset.Payments` AS p
  LEFT JOIN `bwi-cabswalle.businessDataset.drivers` AS d 
    ON p.driverId = d.driverId
  WHERE p.category = "subscription"
    AND d.city IS NOT NULL
    AND TRIM(d.city) != ''
    AND TRIM(SPLIT(d.city, ',')[SAFE_OFFSET(1)]) IS NOT NULL
)

SELECT 
  b.state,

  COUNTIF(
    b.payment_date BETWEEN dp.financial_year_start AND dp.today
  ) AS financial_year_to_date_subscription_count

FROM base b
CROSS JOIN date_params dp
GROUP BY b.state
ORDER BY financial_year_to_date_subscription_count DESC;