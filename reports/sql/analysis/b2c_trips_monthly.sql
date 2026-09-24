-- Row-level B2C trip export: one row per trip, for the IST month bounded by @from / @to.
-- Consumed by service/b2c-trips-sheet.js (npm run sheet:b2c-trips) — one Google Sheet per month.
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips this
-- analysis/ folder.
--
-- SOURCE = production.trips, not businessDataset.Trips. Verified 501,742 rows = 501,742 distinct
-- tripId, so it is already one row per trip and needs no GROUP BY. The businessDataset mirror is
-- unusable here: it carries neither numberExchangedCount, quotationsAcceptedCount nor
-- callMetaConnectedCallCount, and it holds duplicate rows per tripId.
--
-- "B2C" needs no filter. B2C vs B2B is a separate-tables split, not a column: every row in
-- production.trips is a B2C trip (a customer created it and drivers call). tripType here is
-- 'one-way' / 'round-trip' and is NOT a B2B/B2C discriminator. The B2B marketplace lives in
-- production.leads / businessDataset.B2bCalls, keyed on leadId, and is not touched by this query.
--
-- QUOTATION AMOUNTS come from `reporting.TripQuotations`, a HAND-LOADED table — they are not in the
-- warehouse natively. An exhaustive INFORMATION_SCHEMA.COLUMNS scan of production + businessDataset
-- finds no quotation table and no per-quotation amount; dead ends checked against live data:
--   production.trips.amount                      → 0 on 463,779 of 501,742 trips (92%), min -1
--   production.driverWalletTransactions.quotationPrice → -1 on every row, tripId empty
--   businessDataset.TripFares                    → vehicle-class base-fare BANDS, not driver quotes
--   production.tripsRaw (3.4M snapshots)         → quotationsAcceptedCount moves over time but
--                                                  amount never does (1 distinct value per trip)
--
-- ⚠ reporting.TripQuotations is HAND-LOADED on 2026-08-26 and now frozen (the loader was removed), NOT synced, so it only
-- covers what has been loaded into it. Built up in two passes, both on 2026-08-26:
--   1. CSV dump                     44,819 trips (8.9%), almost all in 2026-06 / 2026-07
--   2. merge of testing1.qut_trip_stats  +393,333 trips -> 438,152 rows, 87.0% of all trips
-- The merge was INSERT-MISSING-ONLY: the 42,883 trips present in both sources kept their ORIGINAL
-- values, including the 1,305 where the two disagree. That also preserved 1,932 trips in 2026-07 that
-- the newer table lacks — replacing outright would have cut that month from 91.7% to 55.9%.
-- Coverage now: 75–94% in every month from 2025-09 on, 45.3% in 2025-08, ~0% in 2026-08 (1 of 15,107).
-- A blank quotation cell therefore means "not loaded", NOT "no quotations on this trip".
--
-- ⚠ Values are stored AS-IS with no outlier filtering, by request. The merged source holds implausible
-- amounts — 8 trips above Rs 10 crore (max Rs 54,84,85,45,45,454) and 486 below Rs 100 — which will
-- skew any average or chart computed over these columns. Filter downstream if that matters.
--
-- ⚠ The three columns are already MAX / MIN / AVG per trip in the source dump — this query does not
-- aggregate them, it passes them through. If a future dump is per-quotation rather than per-trip,
-- aggregate it in the loader, not here.
--
-- ⚠ quotations_sent is quotationsAcceptedCount — that is quotations ACCEPTED, not strictly sent.
-- It is the only per-trip quotation fact that exists. Do not silently relabel it elsewhere.
--
-- ⚠ trips.callsCount is UNSOUND and deliberately unused. Measured over 330,073 trips (2026 onward)
-- joined to the real call log production.realTimeCall: callsCount averages 0.70 while the log
-- carries 3.68 call rows per trip. The callMeta* counters are sound — callMetaConnectedCallCount
-- matches the log's connected count EXACTLY on 254,243/330,073 trips (77%), 1.08 vs 1.05 avg, and
-- calls_missed derived below averages 1.63 against the log's true 1.67 (within 2.4%). realTimeCall
-- is not used as the primary source because it only begins 2025-11-26 and would leave the 54,148
-- trips created Aug–Nov 2025 (11%) blank.
--
-- Both CTEs below are pre-aggregated to one row per tripId, so neither LEFT JOIN can fan the trip
-- grain out.
--
-- Amounts are GROSS (GST-inclusive), matching the source tables. Note this differs from
-- service/b2c-sheet.js, which divides the same figures by 1.18 — see BUSINESS_REPORT_LOGIC.md §28.
WITH nx AS (
  -- Number exchange, payment-backed. One TripsConfirmed row = one paid phone-number exchange;
  -- 48,979 rows over 46,982 tripIds, so a trip genuinely can have several exchanges and
  -- COUNT(*) != COUNT(DISTINCT tripId). numberExchangedCount on the trip is a live flag with no
  -- timestamp and disagrees slightly (45,654 trips), so the money table wins on all four columns.
  SELECT
    tripId,
    COUNT(*)        AS exchange_count,
    MIN(createdAt)  AS first_exchange_at,
    SUM(amount)     AS exchange_amount
  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  WHERE tripId IS NOT NULL AND tripId != ''
  GROUP BY tripId
),
ld AS (
  -- Lead sale, PAYMENT-BACKED — never production.trips.leadAssigned. That flag is TRUE on ~22 trips
  -- with no successful payment (429 flagged vs 407 paid today); commit 36f25ab moved the whole
  -- report off it for exactly this reason.
  -- ⚠ The lead panel launched 2026-08-11 and LeadPayments was truncated that day, so these columns
  -- are empty for every earlier month and no earlier lead data can be reconstructed.
  SELECT
    tripDetails_tripId       AS tripId,
    MAX(amount)              AS lead_amount,
    MIN(paymentDetails_at)   AS lead_paid_at
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE
    AND tripDetails_tripId IS NOT NULL
  GROUP BY tripId
),
qt AS (
  -- Per-trip quotation aggregates, hand-loaded (see the header). One row per tripId already; the
  -- QUALIFY guard only ensures a future dump with duplicates could not fan the trip grain out.
  SELECT tripId, maxQut, minQut, avgQut
  FROM `bwi-cabswalle.reporting.TripQuotations`
  QUALIFY ROW_NUMBER() OVER (PARTITION BY tripId ORDER BY tripId) = 1
)
SELECT
  t.tripId                                                          AS trip_id,
  t.customerId                                                      AS customer_id,
  -- ⚠ Cities are RAW CUSTOMER INPUT, never canonicalised: 'Delhi' and 'New Delhi' stay distinct,
  -- and a few rows carry Devanagari names that can never match their Latin twins. INITCAP only
  -- tidies the casing; it does not merge anything.
  INITCAP(LOWER(TRIM(t.customerPickupCity)))                        AS pickup_city,
  INITCAP(LOWER(TRIM(t.customerDropCity)))                          AS drop_city,
  -- createdAt is a bare DATE; createdAtTimestamp is the real instant. Same IST coalesce as
  -- reports/lead-model.js:104.
  IFNULL(DATETIME(t.createdAtTimestamp, 'Asia/Kolkata'),
         DATETIME(t.createdAt))                                     AS trip_created_at,

  IFNULL(t.quotationsAcceptedCount, 0)                              AS quotations_sent,
  qt.maxQut                                                         AS highest_quotation,
  qt.minQut                                                         AS lowest_quotation,
  ROUND(qt.avgQut, 2)                                               AS avg_quotation,

  IFNULL(t.callMetaTriggerCallCount, 0)                             AS total_calls,
  IFNULL(t.callMetaConnectedCallCount, 0)                           AS calls_connected,
  GREATEST(IFNULL(t.callMetaTriggerCallCount, 0)
         - IFNULL(t.callMetaConnectedCallCount, 0), 0)              AS calls_missed,
  IFNULL(t.callMetaDriverTriggeredCallCount, 0)                     AS triggered_by_driver,
  IFNULL(t.callMetaCustomerTriggeredCallCount, 0)                   AS triggered_by_customer,

  nx.tripId IS NOT NULL                                             AS number_exchanged,
  IFNULL(nx.exchange_count, 0)                                      AS number_exchange_count,
  DATETIME(nx.first_exchange_at, 'Asia/Kolkata')                    AS number_exchange_at,
  nx.exchange_amount                                                AS number_exchange_amount,

  ld.tripId IS NOT NULL                                             AS sold_as_lead,
  ld.lead_amount                                                    AS lead_amount,
  DATETIME(ld.lead_paid_at, 'Asia/Kolkata')                         AS lead_purchased_at
FROM `bwi-cabswalle.production.trips` t
LEFT JOIN nx ON nx.tripId = t.tripId
LEFT JOIN ld ON ld.tripId = t.tripId
LEFT JOIN qt ON qt.tripId = t.tripId
WHERE IFNULL(DATE(t.createdAtTimestamp, 'Asia/Kolkata'), t.createdAt) BETWEEN @from AND @to
ORDER BY trip_created_at, trip_id;
