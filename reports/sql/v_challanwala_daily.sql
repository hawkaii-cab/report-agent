-- L3 view for the Challanwala report (source: businessDataset.SubChallanRequests).
-- One row per (IST created-day × settlement party). Every column is a COUNTIF or a SUM, so the
-- report module rolls a day/week/month total by summing rows over a date range — each
-- sub-challan has exactly one created day and one settlement party, so summing never
-- double-counts.
--
-- WHAT THIS TABLE IS. `SubChallanRequests` is the LIVE challan pipeline that replaced
-- `production.challanRequests` (which stopped receiving rows on 2026-07-17 and whose docIds
-- match zero requestIds here). One row = one SUB-CHALLAN; a driver's request can carry several
-- (180 sub-challans / 102 requests / 92 drivers over 2026-07-15 → 2026-08-12, 1.76 per request).
--
-- ⚠ TESTING DRIVERS ARE EXCLUDED — `businessDataset.TestingDriverId` (30 driver ids). This
-- matters more here than anywhere else in the repo: of the 213 raw rows, 31 are test traffic,
-- and ALL SIX `cancelled` rows and ALL SIX `pending` rows are test-only. Reporting the raw
-- table therefore invents a cancellation problem that does not exist in live data. Two further
-- rows carry a NULL partner (one is literally `id = 'test123'`) and are dropped with them —
-- `partnerDetails_id NOT IN (...)` is NULL-rejecting, which is the behaviour we want.
--
-- THE TWO SETTLEMENT PARTIES are the point of the report:
--   cabswale     — we pay the challan ourselves; the AI agent runs on this side only
--   challanwala  — routed to the Challanwala partner, who runs their own approval pipeline
--
-- `challanWalaStatus` is that partner's internal pipeline and is EMPTY STRING (not NULL) on
-- cabswale-settled rows, so it is only meaningful where settlement_by = 'challanwala'. Its two
-- rejection states map exactly onto the refunds: ADMIN_REJECTED + CHALLANTEAM_REJECTED = the
-- refunded count, every time.
--
-- Money: `amountBreakdown_totalAmount` = amount + cabswaleServiceCharge + challanWalaServiceCharge
-- + gst + gatewayCharge. Cabswale's net take is `cabswale_sc` on BOTH sides; `challanwala_sc` is
-- what the partner earns and is 0 by construction on cabswale settlements.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_challanwala_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata')                          AS created_at,
  LOWER(IFNULL(NULLIF(TRIM(settlementBy), ''), 'unknown')) AS settlement_by,

  COUNT(*)                                                 AS handled,

  -- Outcome (current subStatus).
  COUNTIF(LOWER(subStatus) = 'completed')                  AS completed,
  COUNTIF(LOWER(subStatus) = 'processing')                 AS processing,
  COUNTIF(LOWER(subStatus) = 'pending')                    AS pending,
  COUNTIF(LOWER(subStatus) = 'refunded')                   AS refunded,
  COUNTIF(LOWER(subStatus) = 'cancelled')                  AS cancelled,

  -- Challanwala's own pipeline. Meaningful only on challanwala-settled rows; blank elsewhere.
  COUNTIF(TRIM(challanWalaStatus) = 'APPROVAL_APPROVED')        AS cw_approved,
  COUNTIF(TRIM(challanWalaStatus) = 'COMPLETED')                AS cw_completed,
  COUNTIF(TRIM(challanWalaStatus) = 'ASSIGNED_TO_CHALLANTEAM')  AS cw_assigned,
  COUNTIF(TRIM(challanWalaStatus) = 'START_WORKING_ON_CHALLAN') AS cw_working,
  COUNTIF(TRIM(challanWalaStatus) = 'PENDING')                  AS cw_pending,
  COUNTIF(TRIM(challanWalaStatus) = 'ADMIN_REJECTED')           AS cw_admin_rejected,
  COUNTIF(TRIM(challanWalaStatus) = 'CHALLANTEAM_REJECTED')     AS cw_team_rejected,

  -- Challan type, kept on the same grain so the routing split is visible per party.
  COUNTIF(UPPER(type) LIKE '%VIRTUAL%')                    AS type_virtual,
  COUNTIF(UPPER(type) LIKE '%PHYSICAL%')                   AS type_physical,
  COUNTIF(UPPER(type) LIKE '%ONLINE%')                     AS type_online,

  -- The AI agent runs on the cabswale side only (zero challanwala rows carry a status).
  COUNTIF(LOWER(aiAgentStatus_status) = 'completed')       AS ai_completed,
  COUNTIF(LOWER(aiAgentStatus_status) = 'failed')          AS ai_failed,
  COUNTIF(LOWER(aiAgentStatus_status) = 'cancelled')       AS ai_cancelled,

  -- Money, on COMPLETED sub-challans only — nothing is earned on a refund.
  --
  -- ⚠ TWO DIFFERENT AMOUNTS, and they do not always agree. `challanAmount` is the challan's FACE
  -- value; `amountBreakdown_amount` is what the driver was actually charged for it. They match on
  -- 119 of the 131 completed live sub-challans — and on every single challanwala/Online row — but
  -- on 12 rows (9 Virtual court, 3 Physical court, all cabswale-settled) the charge is far below
  -- face, ₹45,100 lower in total. That is either a genuine court reduction or a data problem, so
  -- both figures are carried and the gap is reported as its own number rather than folded into
  -- either one. Do not treat the difference as revenue or as a saving until it is confirmed.
  SUM(IF(LOWER(subStatus) = 'completed', IFNULL(challanAmount, 0), 0))
    AS completed_challan_amount,
  SUM(IF(LOWER(subStatus) = 'completed', IFNULL(amountBreakdown_amount, 0), 0))
    AS completed_charged_amount,
  SUM(IF(LOWER(subStatus) = 'completed',
         GREATEST(IFNULL(challanAmount, 0) - IFNULL(amountBreakdown_amount, 0), 0), 0))
    AS completed_reduction,
  COUNTIF(LOWER(subStatus) = 'completed'
          AND IFNULL(challanAmount, 0) > IFNULL(amountBreakdown_amount, 0))
    AS completed_reduced_n,
  SUM(IF(LOWER(subStatus) = 'completed', IFNULL(amountBreakdown_totalAmount, 0), 0))
    AS completed_collected,
  SUM(IF(LOWER(subStatus) = 'completed', IFNULL(amountBreakdown_cabswaleServiceCharge, 0), 0))
    AS cabswale_sc,
  SUM(IF(LOWER(subStatus) = 'completed' AND LOWER(settlementBy) != 'cabswale',
         IFNULL(amountBreakdown_challanWalaServiceCharge, 0), 0))
    AS challanwala_sc,
  SUM(IF(LOWER(subStatus) = 'completed', IFNULL(amountBreakdown_gst, 0), 0))          AS gst,
  SUM(IF(LOWER(subStatus) = 'completed', IFNULL(amountBreakdown_gatewayCharge, 0), 0)) AS gateway,
  -- Refund exposure: challan value on sub-challans that came back.
  SUM(IF(LOWER(subStatus) IN ('refunded', 'cancelled'), IFNULL(challanAmount, 0), 0))
    AS refunded_challan_amount,

  -- Turnaround, created -> last update, on completed rows. Stored as SUM + N (never an average)
  -- so the module can average correctly across any date range.
  SUM(IF(LOWER(subStatus) = 'completed',
         TIMESTAMP_DIFF(updatedAt, createdAt, HOUR), 0))   AS completed_hours_sum,
  COUNTIF(LOWER(subStatus) = 'completed' AND updatedAt IS NOT NULL) AS completed_hours_n

FROM `bwi-cabswalle.businessDataset.SubChallanRequests`
WHERE partnerDetails_id NOT IN (
  SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId`
)
GROUP BY created_at, settlement_by;
