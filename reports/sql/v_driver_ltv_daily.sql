-- Driver LTV: cumulative pre-GST revenue per paying driver, as of each IST day.
-- Mirrors reports/revenue.js's Total Revenue definition (3 streams, no Wallet) so that
-- LTV(d) × cum_paying_drivers(d) == cum_total_revenue(d) — internal consistency with
-- the Revenue section.
--
-- Numerator streams (all amounts / 1.18 for pre-GST):
--   Payments.amount                       WHERE category='subscription'   (premium subs)
--   Payments.amount - Payments.suvidhaTax WHERE category='suvidha'        (suvidha take)
--   TripsConfirmed.amount                                                 (booking fees)
-- Denominator: distinct driver IDs with revenue > 0 in any stream, cumulative to date.
--
-- TripsConfirmed has no driverId; it has partnerId. 99.6% of partnerId values overlap
-- with Payments.driverId (probed 2026-05-26) — same identifier space, partnerId is the
-- paying-driver attribution field for booking fees.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_driver_ltv_daily` AS
WITH revenue_events AS (
            SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, driverId,
                   amount / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.Payments`
             WHERE category = 'subscription'
  UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, driverId,
                   (amount - IFNULL(suvidhaTax, 0)) / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.Payments`
             WHERE category = 'suvidha'
  UNION ALL SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, partnerId AS driverId,
                   amount / 1.18 AS revenue
              FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
),
positive_events AS (
  SELECT istDate, driverId, revenue
  FROM revenue_events
  WHERE driverId IS NOT NULL AND revenue > 0
),
daily_revenue AS (
  SELECT istDate, SUM(revenue) AS revenue_day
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
            SELECT istDate FROM daily_revenue
  UNION DISTINCT SELECT istDate FROM daily_new_drivers
)
SELECT
  d.istDate,
  SUM(IFNULL(r.revenue_day, 0))     OVER (ORDER BY d.istDate) AS cum_revenue,
  SUM(IFNULL(n.new_drivers_day, 0)) OVER (ORDER BY d.istDate) AS cum_paying_drivers,
  SAFE_DIVIDE(
    SUM(IFNULL(r.revenue_day, 0))     OVER (ORDER BY d.istDate),
    SUM(IFNULL(n.new_drivers_day, 0)) OVER (ORDER BY d.istDate)
  ) AS ltv
FROM all_days d
LEFT JOIN daily_revenue     r USING (istDate)
LEFT JOIN daily_new_drivers n USING (istDate);
