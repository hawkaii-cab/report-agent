-- Ad-hoc: SOLD leads grouped by route, and by origin / destination city.
--
-- NOT a reporting view — a plain SELECT, so applyViews() in reports/run.js ignores this
-- folder. Run it with:
--     node reports/sql/analysis/export-csv.js sold_leads_by_route
--
-- The companion row-level export is sold_leads_detail.sql (same population, one row per
-- lead). The two MUST agree: both read the `sold` definition below.
--
-- ── POPULATION: what counts as SOLD ──
-- `production.trips` WHERE leadAssigned = TRUE AND leadAssignedToAt IS NOT NULL — exactly
-- the `sold` CTE in reports/sql/v_lead_model_daily.sql, so this file and the leads_sold
-- chart can never disagree. As of 2026-08-18 that is 118 leads over 105 distinct routes.
--
-- ⚠ Three different numbers exist for "leads sold". Do not mix them up:
--   137  production.trips WHERE leadAssigned = TRUE            <- WRONG, includes artifacts
--   118  ...AND leadAssignedToAt IS NOT NULL                   <- THIS FILE
--   110  paid rows in businessDataset.LeadPayments             <- complete days only
-- The 19 dropped rows are a stale flag (processType='noExchange', status='pending', no
-- assignee at all); the 8 extra vs LeadPayments are real 2026-08-18 sales whose payment row
-- had not synced yet. Full reasoning in sold_leads_detail.sql.
--
-- One lead has exactly one buyer (110 paid rows = 110 distinct tripIds = 22 buyers), so
-- COUNT(*) is both "purchases" and "leads sold" and no de-duplication is applied. Re-check
-- that if the panel ever resells a lead.
--
-- ⚠ ROUTE-LEVEL COUNTS ARE ALMOST ALL 1. 118 leads spread over 105 distinct routes; the
-- biggest single route is 4. So "which route do sold leads belong to" has no meaningful
-- answer at route level yet — read the city rollups instead. The `dimension` column is why
-- all four live in one query.
--
-- ⚠ CITY NAMES ARE RAW CUSTOMER INPUT and are NOT canonicalised upstream:
--   * 'Delhi' and 'New Delhi' are separate values (so are Gurugram / Noida / Faridabad,
--     which are one travel market) — the 'pickup_metro' dimension folds the obvious
--     NCR / MMR / Pune clusters together, and is the only one that does so.
--   * a few rows carry Devanagari names ('हवाईअड्डा' = "airport", 'शिर्डी' = Shirdi), which
--     will never match their Latin-script twins.
-- Treat every raw city figure as a floor, not an exact count.
--
-- revenue_inr is the LIST price (trips.leadPrice), not cash received — it therefore covers
-- all 118 including the 8 whose payment row is still in flight. Paid-only revenue is
-- Rs.5,248 across the 110 settled leads.

WITH sold AS (
  SELECT
    LOWER(TRIM(customerPickupCity)) AS pickup_raw,
    LOWER(TRIM(customerDropCity))   AS drop_raw,
    leadPrice                       AS price,
    leadAssignedToId                AS buyer_id
  FROM `bwi-cabswalle.production.trips`
  WHERE leadAssigned = TRUE
    AND leadAssignedToAt IS NOT NULL
),

-- Fold the city clusters that are one travel market but many spellings. Only applied to the
-- 'pickup_metro' dimension, so the plain 'pickup' rollup stays a faithful view of the source.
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
    price, buyer_id
  FROM sold
)

SELECT 'route' AS dimension,
       CONCAT(INITCAP(pickup_raw), ' -> ', INITCAP(drop_raw)) AS label,
       COUNT(*)                          AS leads_sold,
       ROUND(SUM(price))                 AS revenue_inr,
       COUNT(DISTINCT buyer_id)          AS buyers
FROM sold GROUP BY label

UNION ALL
SELECT 'pickup', INITCAP(pickup_raw), COUNT(*), ROUND(SUM(price)), COUNT(DISTINCT buyer_id)
FROM sold GROUP BY 2

UNION ALL
SELECT 'drop', INITCAP(drop_raw), COUNT(*), ROUND(SUM(price)), COUNT(DISTINCT buyer_id)
FROM sold GROUP BY 2

UNION ALL
SELECT 'pickup_metro', label, COUNT(*), ROUND(SUM(price)), COUNT(DISTINCT buyer_id)
FROM metro GROUP BY 2

ORDER BY dimension, leads_sold DESC, revenue_inr DESC;
