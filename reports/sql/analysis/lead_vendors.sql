-- One row per lead VENDOR (a driver on the lead-buying panel), with their purchase totals.
-- Consumed by service/lead-purchase-sheet.js (npm run sheet:leads) -> the "Lead Vendors" Sheet
-- in the Drive "Leads Purchase" folder. BUSINESS_REPORT_LOGIC.md §34 documents it for humans.
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW — applyViews() in
-- reports/run.js skips this analysis/ folder.
--
-- ── WHO IS A VENDOR ──
-- The UNION of two populations, so no purchase can ever be orphaned out of this sheet:
--   businessDataset.LeadAdvanceDeposit  a driver who paid the Rs 5,000 advance deposit and thereby
--                                       entered the lead panel — 66 drivers as of 2026-08-31.
--   businessDataset.LeadPayments        a driver who has actually PAID for a lead.
-- Those two sets are almost identical but not quite: 1 buyer has no deposit row and 1 depositor has
-- never bought. Taking the union gives 67 vendors and guarantees that every row of
-- lead_purchases.sql has a vendor here. Using the deposit table alone would silently drop a buyer;
-- using the payments table alone would hide a depositor who paid Rs 5,000 and then never converted
-- — the single most interesting row on the sheet.
--
-- ⚠ A vendor with leads_purchased = 0 is REAL, not a join failure: they hold a deposit and have not
-- bought. Their Total Amount Spent is 0 and Last Purchase is blank. The Rs 5,000 deposit itself is
-- NOT counted as amount spent — it is a refundable float, not lead spend. reports/lead-model.js
-- tracks that float separately.
--
-- ── VENDOR JOINING DATE ──
-- production.drivers.createdAt — the driver's APP SIGNUP date, i.e. when they joined CabsWale, NOT
-- when they joined the lead panel. Chosen deliberately (2026-08-31); the panel-join date lives in
-- LeadAdvanceDeposit.createdAt if it is ever wanted instead.
-- All 67 vendors exist in production.drivers; ONE has a NULL createdAt and its cell is blank.
--
-- ⚠ Amounts are what the driver actually PAID per lead (LeadPayments.amount), GROSS, summed over
-- successful payments only. Pending/failed payment rows are not spend and are excluded.

WITH deposits AS (
  SELECT DISTINCT driverDetails_id AS vendor_id
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  WHERE driverDetails_id IS NOT NULL AND driverDetails_id != ''
),

buys AS (
  SELECT
    driverDetails_id                                  AS vendor_id,
    -- DISTINCT tripId, not COUNT(*): if a duplicate payment row ever appears for one trip it must
    -- not inflate the lead count. Total spend below stays a straight SUM of money that moved.
    COUNT(DISTINCT tripDetails_tripId)                AS leads_purchased,
    SUM(amount)                                       AS total_amount_spent_inr,
    MAX(DATETIME(paymentDetails_at, 'Asia/Kolkata'))  AS last_purchase_at
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE
    AND driverDetails_id IS NOT NULL AND driverDetails_id != ''
  GROUP BY vendor_id
),

vendors AS (
  SELECT vendor_id FROM deposits
  UNION DISTINCT
  SELECT vendor_id FROM buys
),

-- The vendor's display name, preferring the deposit row (captured at panel signup) and falling back
-- to whatever a payment row carried. production.drivers is joined only for the signup date.
names AS (
  SELECT vendor_id, ANY_VALUE(nm) AS vendor_name
  FROM (
    SELECT driverDetails_id AS vendor_id, driverDetails_name AS nm
    FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
    WHERE driverDetails_name IS NOT NULL AND driverDetails_name != ''
    UNION ALL
    SELECT driverDetails_id, driverDetails_name
    FROM `bwi-cabswalle.businessDataset.LeadPayments`
    WHERE driverDetails_name IS NOT NULL AND driverDetails_name != ''
  )
  GROUP BY vendor_id
)

SELECT
  v.vendor_id,
  IFNULL(n.vendor_name, '')                        AS vendor_name,
  DATE(d.createdAt, 'Asia/Kolkata')                AS vendor_joining_date,
  IFNULL(b.leads_purchased, 0)                     AS leads_purchased,
  IFNULL(b.total_amount_spent_inr, 0)              AS total_amount_spent_inr,
  b.last_purchase_at                               AS last_purchase_lead_at
FROM vendors v
LEFT JOIN buys  b USING (vendor_id)
LEFT JOIN names n USING (vendor_id)
LEFT JOIN `bwi-cabswalle.production.drivers` d
  ON d.driverId = v.vendor_id
ORDER BY leads_purchased DESC, total_amount_spent_inr DESC, v.vendor_id;
