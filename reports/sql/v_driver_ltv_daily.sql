-- Per-driver value view: cumulative Driver LTV + Daily ARPU, from the same 3 streams.
-- Mirrors reports/revenue.js's Total Revenue definition (Payments + TripsConfirmed, no
-- Wallet) so the per-driver metrics are arithmetically consistent with the Revenue
-- section: LTV(d) × cum_paying_drivers(d) ≈ cum_total_revenue(d) (small ~1% tail from
-- historical NULL-driverId rows).
--
-- Numerator streams (all amounts / 1.18 for pre-GST):
--   Payments.amount                       WHERE category='subscription'   (premium subs)
--   Payments.amount - Payments.suvidhaTax WHERE category='suvidha'        (suvidha take)
--   TripsConfirmed.amount                                                 (booking fees)
--
-- Output columns:
--   daily_revenue        — pre-GST revenue summed on that IST day
--   daily_paying_drivers — distinct driverIds with revenue > 0 on that day (denominator for ARPU)
--   daily_arpu           — daily_revenue / daily_paying_drivers (single-day ₹ / paying driver)
--   cum_revenue          — running total of daily_revenue from t=0 to d
--   cum_paying_drivers   — running total of distinct first-revenue drivers (the LTV cohort)
--   ltv                  — cum_revenue / cum_paying_drivers (lifetime ₹ / paying driver)
--
-- TripsConfirmed has no driverId; it has partnerId. 99.6% of partnerId values overlap
-- with Payments.driverId (probed 2026-05-26) — partnerId is the paying-driver attribution
-- field for booking fees.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_driver_ltv_daily` AS
WITH revenue_events AS (
            SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, driverId,
                   amount / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.Payments`
             WHERE category = 'subscription'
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
  UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, partnerId AS driverId,
                   amount / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
),

positive_events AS (
    SELECT istDate, driverId, revenue
    FROM revenue_events
    WHERE driverId IS NOT NULL 
      AND revenue > 0
),

daily_totals AS (
    SELECT 
        istDate,
        SUM(revenue) AS daily_revenue,
        COUNT(DISTINCT driverId) AS daily_paying_drivers
    FROM positive_events
    GROUP BY istDate
),

driver_first AS (
    SELECT driverId, MIN(istDate) AS firstDate
    FROM positive_events
    GROUP BY driverId
),

daily_new_drivers AS (
    SELECT firstDate AS istDate, COUNT(*) AS new_drivers_day
    FROM driver_first
    GROUP BY firstDate
),

all_days AS (
    SELECT istDate FROM daily_totals
    UNION DISTINCT 
    SELECT istDate FROM daily_new_drivers
)

SELECT
    d.istDate,
    IFNULL(t.daily_revenue, 0) AS daily_revenue,
    IFNULL(t.daily_paying_drivers, 0) AS daily_paying_drivers,
    SAFE_DIVIDE(t.daily_revenue, t.daily_paying_drivers) AS daily_arpu,
    
    -- Window functions for cumulative metrics
    SUM(IFNULL(t.daily_revenue, 0)) OVER (ORDER BY d.istDate) AS cum_revenue,
    SUM(IFNULL(n.new_drivers_day, 0)) OVER (ORDER BY d.istDate) AS cum_paying_drivers,
    
    -- LTV Calculation
    SAFE_DIVIDE(
        SUM(IFNULL(t.daily_revenue, 0)) OVER (ORDER BY d.istDate),
        SUM(IFNULL(n.new_drivers_day, 0)) OVER (ORDER BY d.istDate)
    ) AS ltv
    
FROM all_days d
LEFT JOIN daily_totals t USING (istDate)
LEFT JOIN daily_new_drivers n USING (istDate);