-- Ad-hoc: SOLD leads grouped by route, and by origin / destination city.
--
-- NOT a reporting view — a plain SELECT, so applyViews() in reports/run.js ignores this
-- folder. Run it with:
--     node reports/sql/analysis/export-csv.js sold_leads_by_route
--
-- Population = a SOLD lead is a PAID row in businessDataset.LeadPayments
-- (paymentDetails_status = TRUE). Pending/failed rows are not a sale. Same definition the
-- lead_purchase_routes.sql analysis uses.
--
-- No de-duplication is needed and none is applied: as of 2026-08-18 the 110 paid rows are
-- 110 DISTINCT tripIds bought by 22 distinct drivers — every lead has exactly one buyer, so
-- COUNT(*) is both "purchases" and "leads sold". Re-check that if the panel ever resells a
-- lead; then this would need COUNT(DISTINCT tripDetails_tripId).
--
-- The route comes straight off the payment row (tripDetails_customer_pickupCity /
-- _dropCity), so no join to production.trips is required — the same reason
-- lead_purchase_routes.sql reads it inline.
--
-- Counted on the PAYMENT day (paymentDetails_at), the event-day convention used by the
-- leads_sold / lead_revenue charts.
--
-- ⚠ ROUTE-LEVEL COUNTS ARE ALMOST ALL 1. 110 leads spread over 98 distinct routes, 89 of
-- them sold exactly once; the biggest single route is 4. So "which route do sold leads
-- belong to" has no meaningful answer at route level yet — read the city rollups instead.
-- The `dimension` column is why all four live in one query.
--
-- ⚠ CITY NAMES ARE RAW CUSTOMER INPUT and are NOT canonicalised upstream:
--   * 'Delhi' and 'New Delhi' are separate values (so are Gurugram / Noida / Faridabad,
--     which are one travel market) — the 'pickup_metro' grouping below folds the obvious
--     NCR / MMR / Pune clusters together, and is the only grouping that does so.
--   * three rows carry Devanagari names ('हवाईअड्डा' = "airport", 'शिर्डी' = Shirdi), which
--     will never match their Latin-script twins.
-- Treat every city figure as a floor, not an exact count.

WITH sold AS (
  SELECT
    LOWER(TRIM(tripDetails_customer_pickupCity)) AS pickup_raw,
    LOWER(TRIM(tripDetails_customer_dropCity))   AS drop_raw,
    amount,
    driverDetails_id                             AS driver_id
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE
),

-- Fold the city clusters that are one travel market but many spellings. Only applied to the
-- 'pickup_metro' grouping, so the plain 'pickup' rollup stays a faithful view of the source.
metro AS (
  SELECT
    CASE
      WHEN pickup_raw IN ('delhi', 'new delhi', 'gurugram', 'gurgaon', 'noida',
                          'greater noida', 'patwari greater noida west',
                          'faridabad', 'ghaziabad', 'palwal')          THEN 'DELHI-NCR'
      WHEN pickup_raw IN ('mumbai', 'navi mumbai', 'thane', 'vasai-virar',
                          'badlapur', 'dombivli', 'saphale', 'kalyan') THEN 'MUMBAI-MMR'
      WHEN pickup_raw IN ('pune', 'pimpri-chinchwad', 'lonavala')      THEN 'PUNE'
      ELSE INITCAP(pickup_raw)
    END AS label,
    amount, driver_id
  FROM sold
)

SELECT 'route' AS dimension,
       CONCAT(INITCAP(pickup_raw), ' -> ', INITCAP(drop_raw)) AS label,
       COUNT(*)                          AS leads_sold,
       ROUND(SUM(amount))                AS revenue_inr,
       COUNT(DISTINCT driver_id)         AS buyers
FROM sold GROUP BY label

UNION ALL
SELECT 'pickup', INITCAP(pickup_raw), COUNT(*), ROUND(SUM(amount)), COUNT(DISTINCT driver_id)
FROM sold GROUP BY 2

UNION ALL
SELECT 'drop', INITCAP(drop_raw), COUNT(*), ROUND(SUM(amount)), COUNT(DISTINCT driver_id)
FROM sold GROUP BY 2

UNION ALL
SELECT 'pickup_metro', label, COUNT(*), ROUND(SUM(amount)), COUNT(DISTINCT driver_id)
FROM metro GROUP BY 2

ORDER BY dimension, leads_sold DESC, revenue_inr DESC;
