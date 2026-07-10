-- L3 view for the Challan Analytics section (source: businessDataset.SubChallanRequests).
-- One row per (IST created-day × challan type × settlement party). Every count column is a
-- plain COUNTIF and every money column a SUM, so the report module rolls a day/week/month
-- total by summing these rows over a date range (each request has exactly one created day,
-- type and settlement party, so summing never double-counts).
--
-- subStatus lifecycle enum (observed values are lowercase — matched case-insensitively):
--   pending    -> request created, not yet worked
--   processing -> being worked (not yet seen in data, reserved by the funnel spec)
--   completed  -> challan paid / settled
--   cancelled / refunded -> combined into a single funnel stage (refunded never shown alone)
--
-- Service-charge rule (mirrors the app): when a challan is settled by Cabswale the Challanwala
-- service charge is 0; when settled by Challanwala both the Cabswale and Challanwala service
-- charges apply. The source already stores 0 for cabswale settlements, but challanwala_sc
-- enforces it defensively so the Total SC = cabswale_sc + challanwala_sc always holds.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_challan_requests_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata')                          AS created_at,
  -- Challan type is a fixed set of three: Virtual / Physical / Online (matched by keyword so a
  -- 'VIRTUAL COURT' / 'ONLINE COURT' style suffix or any casing still maps correctly). Anything
  -- else (e.g. legacy null rows) falls to 'Other' and is not shown in the type distribution.
  CASE
    WHEN UPPER(type) LIKE '%VIRTUAL%'  THEN 'Virtual'
    WHEN UPPER(type) LIKE '%PHYSICAL%' THEN 'Physical'
    WHEN UPPER(type) LIKE '%ONLINE%'   THEN 'Online'
    ELSE 'Other'
  END                                                      AS challan_type,
  LOWER(IFNULL(NULLIF(TRIM(settlementBy), ''), 'unknown')) AS settlement_by,

  COUNT(*)                                                 AS total,

  -- Funnel stages (current subStatus).
  COUNTIF(LOWER(subStatus) = 'pending')                    AS pending,
  COUNTIF(LOWER(subStatus) = 'processing')                 AS processing,
  COUNTIF(LOWER(subStatus) = 'completed')                  AS completed,
  COUNTIF(LOWER(subStatus) IN ('cancelled', 'refunded'))   AS cancelled_refunded,

  -- Service charges (all-time, split by party). Cabswale SC is always its stored value;
  -- Challanwala SC is forced to 0 for cabswale settlements per the rule above.
  SUM(IFNULL(amountBreakdown_cabswaleServiceCharge, 0))    AS cabswale_sc,
  SUM(IF(LOWER(settlementBy) = 'cabswale', 0,
         IFNULL(amountBreakdown_challanWalaServiceCharge, 0))) AS challanwala_sc,

  -- Total challan (fine) amount for COMPLETED challans only — the "amount collected" figure.
  SUM(IF(LOWER(subStatus) = 'completed', IFNULL(challanAmount, 0), 0)) AS completed_challan_amount

FROM `bwi-cabswalle.businessDataset.SubChallanRequests`
GROUP BY created_at, challan_type, settlement_by;
