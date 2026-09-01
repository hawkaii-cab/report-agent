-- BORDER TAX ONLY — every request CREATED in the window whose outcome is cancelled / refunded /
-- expired, one row each, with the reason, the process type (auto / manual / AI-assisted), the agent
-- who picked it up, the agent who cancelled it, all four amount columns and every timestamp.
--
--   node reports/sql/analysis/export-csv.js border_tax_failed_requests
--       -> out/border_tax_failed_requests.csv
--
-- Ad-hoc analysis: a plain SELECT, NEVER a CREATE OR REPLACE VIEW. applyViews() in reports/run.js
-- skips the analysis/ folder. On no schedule — re-run by hand.
--
-- THE WINDOW IS THE `params` CTE BELOW — the only two lines to edit. Set both to the same date for a
-- single day. Currently 2026-08-01 .. 2026-08-31 (IST).
--
-- Row-level drill-down behind BUSINESS_REPORT_LOGIC.md §23c-ii ranks 21-24, using the SAME
-- definitions so the two always tie:
--   * SOURCE `production.borderTaxRequests` — the ONLY place the failure side exists.
--     ⚠ businessDataset.SuvidhaBorderTax holds only COMPLETED requests and has no status column,
--       so a cancellation can never appear in it.
--     ⚠ the sibling borderTaxRequestsRaw is an append-only change log at ~3 rows per request.
--   * DEDUP `ROW_NUMBER() OVER (PARTITION BY docId ORDER BY updatedAt DESC) = 1`.
--   * STATUS normalised as `LOWER(TRIM(status))`; production carries whitespace/case variants.
--   * DAY = `DATE(createdAt, 'Asia/Kolkata')` — the CREATION day, per the funnel. A request created
--     31 Aug and cancelled 1 Sep IS here; one created 31 Jul and cancelled 1 Aug is NOT.
--
-- CANCELLED + REFUNDED + EXPIRED ARE ONE OUTCOME per the business — the driver did not get the
-- service and the money went back — so all three are pulled together and `status` keeps the label.
-- August 2026 has 4,019 refunded + 2,346 cancelled + 0 expired = 6,365 of 13,963 created.
--
-- ⚠⚠ `cancelled` AND `refunded` ARE NOT THE SAME OUTCOME — see the `outcome_class` column below.
-- The business rule §23c-ii records ("cancelled and refunded are one outcome, the money went back")
-- does NOT hold for the cancelled rows: they never took a payment. Verified 2026-09-01 over August:
-- 2 of 2,346 cancelled rows carry a payment transaction vs 3,506 of 4,019 refunded, and 2,338 of the
-- 2,346 close in under a second. Group by `outcome_class`, not by `status`, for any money question.
--
-- ⚠ THE CANCEL REASON LIVES ON THE `refunded` ROWS, NOT THE `cancelled` ONES — the cancelled rows are
-- near-empty of reason, AI reason, cancelled-at and cancelling agent. That is the SAME fact seen from
-- another angle: no payment was taken, so no agent ever handled or reversed one. A reason_group of
-- 'not recorded' on a cancelled row is correct, not missing instrumentation.
--
-- ⚠ `cancelled` IS ALSO A TRANSIENT STATE. In the raw change log 3,747 of the 4,019 finally-refunded
-- requests passed THROUGH 'cancelled' on their way to 'refunded'. This export reports the FINAL
-- deduped state, so those 3,747 are counted once, as refunded — they are not in the cancelled 2,346.
-- 25 finally-cancelled docIds do show a 'refunded' event in the raw log that never reached the
-- curated table; they are curation lag, and at 1% of the bucket they change nothing.
--
-- ⚠ THERE IS NO SECOND BASE-AMOUNT COLUMN ANYWHERE IN THE WAREHOUSE, so the panel's "Real Base
-- Amount" cannot be reproduced here. production.borderTaxRequests carries exactly four amount
-- columns and they are internally exact: amountTotalAmount = amountBaseAmount + amountServiceCharge
-- on all 13,963 August rows, and amountGst is the GST INSIDE the service charge (not an addition to
-- it), which is why the service charge column is labelled "incl. GST". The amounts also never move:
-- across every raw event of all 13,963 requests, base / service charge / total each have exactly one
-- distinct value, so "real" cannot mean a corrected figure either. And
-- businessDataset.SuvidhaBorderTax.SuvidhaTax equals amountBaseAmount on all 7,592 matched completed
-- rows, so that table holds no alternative base either. If the panel computes a "real base", it does
-- so outside BigQuery — supply the formula and it can be added here.
--
-- ⚠ base_amount = 0 on exactly the 2,349 rows whose processType = 'auto' (and those are exactly the
-- rows with an empty paymentSplitTax). Auto requests carry no government tax component — do not read
-- their zero as missing data when averaging.
WITH params AS (
  SELECT DATE '2026-08-01' AS start_day,
         DATE '2026-08-31' AS end_day
),
req AS (
  SELECT *
  FROM `bwi-cabswalle.production.borderTaxRequests`
  WHERE DATE(createdAt, 'Asia/Kolkata')
        BETWEEN (SELECT start_day FROM params) AND (SELECT end_day FROM params)
  QUALIFY ROW_NUMBER() OVER (PARTITION BY docId ORDER BY updatedAt DESC) = 1
),
failed AS (
  SELECT
    *,
    -- The agent's free-text reason, else the AI-written one. Both are raw text.
    NULLIF(TRIM(COALESCE(cancelledDetailsCancelReason, cancelledDetailsCancelReasonAi)), '') AS reason_text
  FROM req
  WHERE LOWER(TRIM(status)) IN ('cancelled', 'refunded', 'expired')
)
SELECT
  f.docId                                   AS request_id,
  LOWER(TRIM(f.status))                     AS status,

  -- ⚠ THE SINGLE MOST IMPORTANT COLUMN HERE — READ THE BLOCK ABOVE BEFORE GROUPING BY `status`.
  -- `cancelled` and `refunded` are NOT two labels for one outcome. Verified over August 2026:
  --   refunded   4,019 rows — 3,506 carry a paymentDetailsTransactionId, median 475s from creation
  --              to final state. Money went in, the request was worked, then it was reversed.
  --   cancelled  2,346 rows — 2 carry a payment transaction, and 2,338 reach their final state in
  --              UNDER ONE SECOND (p50 and p90 both 0s). No payment, no agent, no cancel reason, no
  --              cancel timestamp. These are shells: the request row was written, the payment never
  --              completed, the row closed instantly. NOTHING WAS EVER REFUNDED.
  -- So summing the two as "money returned" overstates refunds by 2,346 requests / ~₹7.4L.
  CASE
    WHEN LOWER(TRIM(f.status)) = 'refunded' THEN 'refund (money moved, then returned)'
    WHEN LOWER(TRIM(f.status)) = 'expired'  THEN 'expired'
    WHEN f.paymentDetailsTransactionId IS NOT NULL AND TRIM(f.paymentDetailsTransactionId) != ''
      THEN 'cancelled after payment'
    ELSE 'abandoned before payment (no money moved)'
  END                                       AS outcome_class,
  (f.paymentDetailsTransactionId IS NOT NULL AND TRIM(f.paymentDetailsTransactionId) != '') AS money_moved,
  -- 0 on an abandoned shell, minutes-to-hours on a real refund — the cleanest separator of the two.
  TIMESTAMP_DIFF(f.updatedAt, f.createdAt, SECOND) AS seconds_to_final_state,

  -- how the request was processed ------------------------------------------------------------
  -- TWO INDEPENDENT DIMENSIONS, deliberately kept as two columns.
  --   processType                 'auto' = machine-processed end to end, 'manual' = an agent ran it.
  --                               Matches SUVIDHA_LOGIC.md's Manual/Auto split (NULL counts manual).
  --   assignedPartnerWithAiAgent  whether the assigned agent worked it WITH the AI agent.
  -- They are not the same thing: August has 2,175 rows that are processType 'manual' AND
  -- assignedPartnerWithAiAgent = true — AI-ASSISTED MANUAL work. Collapsing the two into one
  -- "AI or manual" flag loses that whole middle category.
  IFNULL(NULLIF(LOWER(TRIM(f.processType)), ''), 'manual')      AS process_type,
  IFNULL(f.assignedPartnerWithAiAgent, FALSE)                   AS ai_agent_assisted,
  CASE
    WHEN LOWER(TRIM(IFNULL(f.processType, 'manual'))) = 'auto' THEN 'auto (AI processed)'
    WHEN IFNULL(f.assignedPartnerWithAiAgent, FALSE)           THEN 'manual + AI agent'
    ELSE 'manual'
  END                                                           AS process_mode,
  f.externalRequest                         AS external_request,

  -- who touched it ----------------------------------------------------------------------------
  f.assignedPartnerName                     AS picked_by_agent,
  f.assignedPartnerId                       AS picked_by_agent_id,
  DATETIME(f.assignedPartnerAt, 'Asia/Kolkata')           AS picked_up_at_ist,
  -- The "completed by" slot: on this set completedAt is set on only 5 of 6,365 rows (these requests
  -- never completed), so the agent who closed the request is the CANCELLING agent.
  f.cancelledDetailsCancelledByName         AS cancelled_by,
  f.cancelledDetailsCancelledById           AS cancelled_by_id,
  f.teamId                                  AS team_lead_id,

  -- why ---------------------------------------------------------------------------------------
  -- Free text, typed by a different agent every time, so the raw strings are many spellings of a few
  -- causes ('server error' / 'Server issue' / 'SERVER ISSUE' / 'serve error' / 'sever error').
  -- `other` is the exact complement, so a cause this list has never seen stays visible instead of
  -- being folded into a wrong bucket.
  CASE
    WHEN f.reason_text IS NULL THEN 'not recorded'
    -- 'sever' is not a typo in this pattern: the agents type it that way, and without it the row
    -- lands in `other` and the server-down count reads low.
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)serv(er|e|ice)|sever|site|portal|down|technical') THEN 'government/server down'
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)bank')                     THEN 'pending at bank side'
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)already paid|already done') THEN 'tax already paid'
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)expire')                   THEN 'road tax / document expired'
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)receipt')                  THEN 'receipt not generated'
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)data (no|not) found')      THEN 'vehicle data not found'
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)amount mismatch')          THEN 'amount mismatch'
    WHEN REGEXP_CONTAINS(f.reason_text, r'(?i)try after|later|sometime') THEN 'asked to retry later'
    ELSE 'other'
  END                                       AS reason_group,
  f.cancelledDetailsCancelReason            AS reason_raw,
  f.cancelledDetailsCancelReasonAi          AS reason_ai,

  -- the vehicle / the tax ---------------------------------------------------------------------
  f.vehicleDetailsRegNo                     AS vehicle_no,
  f.vehicleDetailsType                      AS vehicle_type,
  f.vehicleDetailsSeatCapacity              AS seat_capacity,
  f.state                                   AS state,
  -- duration is a COUNT and `label` is its UNIT — 3 + 'weekly' is three weeks. Reporting duration
  -- without the label silently compares a 1-day permit against a 1-year one.
  f.duration                                AS duration,
  f.label                                   AS duration_unit,

  -- money -------------------------------------------------------------------------------------
  f.amountServiceCharge                     AS service_charge_incl_gst_txn,
  f.amountGst                               AS gst_within_service_charge,
  f.amountBaseAmount                        AS base_amount,
  f.amountTotalAmount                       AS total_amount,
  f.paymentSplitServiceCharge               AS payment_split_service_charge,
  f.paymentSplitTax                         AS payment_split_tax,
  f.paymentSource                           AS payment_source,
  f.transactionId                           AS transaction_id,
  f.agentPaymentCompleted                   AS agent_payment_completed,

  -- the driver --------------------------------------------------------------------------------
  d.name                                    AS driver_name,
  COALESCE(NULLIF(TRIM(f.partnerDetailsPhoneNo), ''), d.phoneNo) AS driver_phone,
  f.partnerDetailsId                        AS driver_id,
  d.city                                    AS driver_city,

  -- timestamps, all IST -----------------------------------------------------------------------
  DATETIME(f.createdAt, 'Asia/Kolkata')                   AS created_at_ist,
  DATETIME(f.completedAt, 'Asia/Kolkata')                 AS completed_at_ist,
  DATETIME(f.updatedAt, 'Asia/Kolkata')                   AS updated_at_ist,
  -- The refund/cancellation moment. A cancelled request is refunded automatically, so this one
  -- timestamp is both the cancel date and the refund date — there is no separate refunded_at.
  DATETIME(f.cancelledDetailsCancelledAt, 'Asia/Kolkata') AS cancelled_refunded_at_ist,
  -- How long the driver's money was tied up before it went back. NULL wherever the cancel timestamp
  -- is missing, which is most of the `cancelled` rows.
  TIMESTAMP_DIFF(f.cancelledDetailsCancelledAt, f.createdAt, MINUTE) AS minutes_to_cancel
FROM failed f
LEFT JOIN `bwi-cabswalle.production.drivers` d
  ON d.driverId = f.partnerDetailsId
ORDER BY created_at_ist;
