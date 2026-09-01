-- Ad-hoc: EVERY sold lead, one row each, with its route and buyer.
--
-- NOT a reporting view — a plain SELECT, so applyViews() in reports/run.js ignores this
-- folder. Run it with:
--     node reports/sql/analysis/export-csv.js sold_leads_detail
--
-- The companion rollup is sold_leads_by_route.sql (same population, grouped).
--
-- ── POPULATION: what counts as SOLD ──
-- `production.trips` WHERE leadAssigned = TRUE AND leadAssignedToAt IS NOT NULL — exactly
-- the `sold` CTE in reports/sql/v_lead_model_daily.sql, so this file and the leads_sold
-- chart can never disagree. As of 2026-08-18 that is 118 leads.
--
-- ⚠ Three different numbers exist for "leads sold". Do not mix them up:
--   137  production.trips WHERE leadAssigned = TRUE            <- WRONG, includes artifacts
--   118  ...AND leadAssignedToAt IS NOT NULL                   <- THIS FILE
--   110  paid rows in businessDataset.LeadPayments             <- complete days only
--
-- The 137 - 118 = 19 dropped rows are a STALE FLAG, not sales: every one is
-- processType='noExchange' (not 'lead'), status='pending', with leadAssignedToId AND
-- leadAssignedToName both NULL and no leadAssignedToAt — i.e. leadAssigned was set true on
-- a trip nobody was ever assigned. All were created 2026-07-29 .. 08-11, around the panel's
-- 08-11 launch. Requiring leadAssignedToAt drops them cleanly.
--
-- The 118 - 110 = 8 extra vs LeadPayments are REAL sales made on 2026-08-18 (processType
-- 'lead', named buyers, priced) that had not yet synced into LeadPayments when this was
-- written. So `paid` is FALSE for them and revenue_inr is NULL — the lead is sold, the
-- payment row is just in flight. Expect this tail on any partially-elapsed day.
--
-- ── ROUTE ──
-- customerPickupCity / customerDropCity off the trip. Verified identical to the
-- tripDetails_customer_*City copy carried on LeadPayments for all 110 overlapping rows,
-- and non-empty on all 118 — so the trip is the safe single source.
--
-- ⚠ City names are RAW CUSTOMER INPUT, never canonicalised: 'Delhi' and 'New Delhi' are
-- different values (so are Gurugram / Noida / Faridabad, one travel market), and a few rows
-- carry Devanagari names ('हवाईअड्डा' = "airport", 'शिर्डी' = Shirdi) that can never match
-- their Latin twins. See sold_leads_by_route.sql for the metro-folded rollup.

SELECT
  CAST(DATE(t.leadAssignedToAt, 'Asia/Kolkata') AS STRING)  AS sold_date,
  t.tripId                                                  AS trip_id,
  INITCAP(LOWER(TRIM(t.customerPickupCity)))                AS pickup_city,
  INITCAP(LOWER(TRIM(t.customerDropCity)))                  AS drop_city,
  CONCAT(INITCAP(LOWER(TRIM(t.customerPickupCity))), ' -> ',
         INITCAP(LOWER(TRIM(t.customerDropCity))))          AS route,
  t.leadAssignedToName                                      AS buyer_name,
  t.leadAssignedToId                                        AS buyer_driver_id,
  t.leadPrice                                               AS list_price_inr,
  lp.amount                                                 AS paid_inr,
  lp.id IS NOT NULL                                         AS paid,
  CAST(DATE(t.startDate, 'Asia/Kolkata') AS STRING)         AS travel_date,
  DATE_DIFF(DATE(t.startDate, 'Asia/Kolkata'),
            DATE(t.leadAssignedToAt, 'Asia/Kolkata'), DAY)  AS days_sold_before_travel,
  CAST(t.createdAt AS STRING)                               AS trip_created_date,
  t.status                                                  AS trip_status
FROM `bwi-cabswalle.production.trips` t
LEFT JOIN (
  SELECT tripDetails_tripId AS id, MAX(amount) AS amount
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE
  GROUP BY id
) lp ON lp.id = t.tripId
WHERE t.leadAssigned = TRUE
  AND t.leadAssignedToAt IS NOT NULL
ORDER BY sold_date DESC, route;
