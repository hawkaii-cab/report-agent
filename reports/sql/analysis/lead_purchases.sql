-- Row-level lead purchase export: one row per lead a driver PAID for.
-- Consumed by service/lead-purchase-sheet.js (npm run sheet:leads) -> the "Lead Purchases" Sheet
-- in the Drive "Leads Purchase" folder. BUSINESS_REPORT_LOGIC.md §33 documents it for humans.
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips this
-- analysis/ folder.
--
-- ── POPULATION: what counts as a PURCHASE ──
-- businessDataset.LeadPayments WHERE paymentDetails_status = TRUE — the money actually moved.
-- This is the PAYMENT-BACKED definition, the same one reports/lead-model.js switched its funnel to
-- on 2026-08-21 after `production.trips.leadAssigned` was found TRUE on 22 trips with no successful
-- payment row. Do NOT swap in the leadAssigned flag: it overstates sales by ~10% and can never tie
-- to lead revenue.
--
-- ⚠ Three different numbers exist for "leads sold" — see the header of sold_leads_detail.sql before
-- reconciling this sheet against anything else. This file is the `paid` one.
--
-- ⚠ ONE ROW PER PAYMENT ROW, deliberately un-deduped. As of 2026-08-31 that is exactly 1:1 with
-- trips (629 paid rows, 629 distinct tripIds, no duplicates), so no collapsing is needed. If a
-- second paid row ever appears for one trip it will show up here as a second row — which is the
-- correct behaviour for an audit sheet: a double-charge must be visible, not silently MAX()'d away.
--
-- ── THE TRIP DATETIME ──
-- LeadPayments carries the trip's cities inline but NOT its creation time, so production.trips is
-- joined for that one column. All 629 paid rows resolve to a trip and all 629 carry a
-- createdAtTimestamp, so the join drops nothing today; it is an INNER join because a purchase whose
-- trip has vanished has no trip datetime to report and would be a data bug worth noticing.
--
-- ⚠ Cities are RAW CUSTOMER INPUT. INITCAP+LOWER normalises only the CASING ('DELHI', 'delhi' ->
-- 'Delhi'), exactly as sold_leads_detail.sql does. It does NOT canonicalise places: 'Delhi' and
-- 'New Delhi' stay different rows, Gurugram/Noida/Faridabad stay separate from Delhi, and a few
-- values are in Devanagari and can never match their Latin twins.
--
-- ⚠ Purchase Cost is `amount` off the payment row — what the driver actually paid, GROSS. It is NOT
-- production.trips.leadPrice, which is the list price the lead was advertised at and can differ.

SELECT
  p.tripDetails_tripId                                       AS trip_id,
  DATETIME(t.createdAtTimestamp, 'Asia/Kolkata')             AS trip_created_at,
  INITCAP(LOWER(TRIM(p.tripDetails_customer_pickupCity)))    AS pickup_city,
  INITCAP(LOWER(TRIM(p.tripDetails_customer_dropCity)))      AS drop_city,
  p.driverDetails_id                                         AS purchased_by_driver_id,
  p.driverDetails_name                                       AS purchased_by_driver_name,
  DATETIME(p.paymentDetails_at, 'Asia/Kolkata')              AS purchased_at,
  p.amount                                                   AS purchase_cost_inr
FROM `bwi-cabswalle.businessDataset.LeadPayments` p
JOIN `bwi-cabswalle.production.trips` t
  ON t.tripId = p.tripDetails_tripId
WHERE p.paymentDetails_status = TRUE
ORDER BY purchased_at DESC;
