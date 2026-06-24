-- Weekly driver value: two grains in one view, keyed by weekStart.
--   weekly_arpu  (RATIO)  = weekly_revenue / weekly_paying_drivers, recomputed from source
--                          (distinct drivers can't be summed from the daily view).
--   ltv/cum_*    (LAST)   = cumulative-to-date lifetime metric sampled at the week's last day.
-- Numerator streams mirror v_driver_ltv_daily.revenue_events exactly.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_driver_ltv_weekly` AS
WITH events AS (
            SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, driverId, amount / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.Payments` WHERE category = 'subscription'
  UNION ALL SELECT DATE(completedAt, 'Asia/Kolkata') AS istDate, driverId,
                   round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS revenue
              FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
             WHERE completedAt IS NOT NULL
  UNION ALL SELECT DATE(completedAt, 'Asia/Kolkata') AS istDate, driverId,
                   serviceCharge / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
             WHERE completedAt IS NOT NULL
  UNION ALL SELECT DATE(completedAt, 'Asia/Kolkata') AS istDate, driverId,
                   serviceCharge / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.SuvidhaAitp`
             WHERE completedAt IS NOT NULL
  UNION ALL SELECT DATE(completedAt, 'Asia/Kolkata') AS istDate, driverId,
                   serviceCharge / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
             WHERE completedAt IS NOT NULL
  UNION ALL SELECT DATE(completedAt, 'Asia/Kolkata') AS istDate, driverId,
                   serviceCharge / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
             WHERE completedAt IS NOT NULL
  UNION ALL SELECT DATE(completedAt, 'Asia/Kolkata') AS istDate, driverId,
                   serviceCharge / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
             WHERE completedAt IS NOT NULL
  UNION ALL SELECT DATE(completedAt, 'Asia/Kolkata') AS istDate, driverId,
                   serviceCharge / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
             WHERE completedAt IS NOT NULL
  UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, partnerId AS driverId, amount / 1.18
              FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
),
weekly_arpu AS (
  SELECT
    DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
    SUM(revenue)             AS weekly_revenue,
    COUNT(DISTINCT driverId) AS weekly_paying_drivers
  FROM events
  WHERE driverId IS NOT NULL AND revenue > 0
  GROUP BY 1
),
ltv_last AS (
  SELECT
    DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
    cum_revenue, cum_paying_drivers, ltv
  FROM `bwi-cabswalle.reporting.v_driver_ltv_daily`
  QUALIFY ROW_NUMBER() OVER (
    PARTITION BY DATE_TRUNC(istDate, WEEK(MONDAY)) ORDER BY istDate DESC) = 1
)
SELECT
  a.weekStart,
  a.weekly_revenue,
  a.weekly_paying_drivers,
  SAFE_DIVIDE(a.weekly_revenue, a.weekly_paying_drivers) AS weekly_arpu,
  l.cum_revenue,
  l.cum_paying_drivers,
  l.ltv
FROM weekly_arpu a
LEFT JOIN ltv_last l USING (weekStart);
