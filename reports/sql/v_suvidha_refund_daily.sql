-- Suvidha refunds per IST day per service — money returned to the driver after a Suvidha
-- request failed or was cancelled. Feeds reports/suvidha-refunds.js (the Refunds KPI group and
-- the Refund Analytics section of the Suvidha PDF).
--
-- Scope: the four payable Suvidha services — Border Tax, Challan, State Tax, PUC. The check-fee
-- services (Challan Check, State Tax Check) and RC Mobile Update are deliberately out of scope.
-- The wallet rail also carries `aitpRequests` (All-India Tourist Permit) refunds; they are filtered
-- out with the rest by the service whitelist at the bottom.
--
-- ⚠ THREE REFUND RAILS, AND CHALLAN DOES NOT USE THE OTHERS. Verified 2026-09-01:
--   1. WALLET  — businessDataset.Wallet, category='suvidha', type='credit', refund=TRUE. Money put
--      back into the driver's wallet. Carries an exact refund timestamp, so it is dated by that.
--   2. GATEWAY — production.paymentsV2, referenceSource='suvidha', refundedAmount>0 (PAISE, /100).
--      Money returned to the original UPI/card. Has NO refund timestamp, so each refund is dated by
--      its request's updatedAt (when status became 'refunded'), falling back to the payment date.
--   3. CHALLAN — businessDataset.SubChallanRequests, subStatus='refunded', by updatedAt.
--
-- ⚠ CHALLAN MUST NOT BE TAKEN FROM paymentsV2 — that column is wrong for it. A challan request pays
-- for MANY sub-challans at once, and refundedAmount was written as the FULL payment amount once per
-- refunded sub-challan. Worked example (2026-08-18, vehicle HR55AC0985): one ₹34,028 payment covering
-- 18 challans, of which 13 completed, 1 stayed processing and 4 were refunded. The driver got back
-- ₹8,926 — but paymentsV2 recorded ₹1,36,112, exactly 4 × ₹34,028. Reading the sub-challan rows
-- instead gives ₹38,599 for the month against ₹1,75,767 raw / ₹69,757 even after capping each row at
-- the amount paid. The payment's `amount` IS trustworthy: it equals the sum of its sub-challans'
-- amountBreakdown_totalAmount on all 15 refunded requests, which is how the bug was proved.
-- Challan is therefore counted ONE REFUND PER REFUNDED SUB-CHALLAN, so refund_count and
-- refund_amount come from the same rows and always reconcile.
--
-- ⚠ businessDataset.Suvidha* CANNOT be used here. Those tables hold COMPLETED rows only — no refund,
-- status or cancellation column, and every row has a non-NULL completedAt. Refunds therefore come
-- from the production request tables and the sub-challan ledger, never from the Suvidha* mirrors.
--
-- refund_amount is the GROSS amount returned to the driver (government tax + service charge
-- together), i.e. money that actually left cabswale. It is NOT split into a revenue portion:
-- the wallet and gateway rails do not both carry a reliable tax/serviceCharge breakdown.
--
-- ─────────────────────────────────────────────────────────────────────────────────────────────
-- THE TWO INVARIANTS THIS VIEW ENFORCES (added 2026-09-02)
--
-- I1. A COMPLETED REQUEST IS NOT REFUNDED. A refund only happens out of a non-completed state
--     (pending / processing / paymentInitiated / cancelled). This keeps refunds and revenue from
--     ever describing the same request, so the two can be read on the same page even though they
--     bucket on different dates (revenue by completedAt, a refund by its refund event).
--     The source data agrees on 99.9% of rows and the view drops the rest: of 19,291 refunded
--     requests only 19 also carry a completedAt (17 border tax, 1 PUC, 1 state tax), reaching the
--     rails as 29 payment rows / ₹16,329. Those are excluded via `completed_and_refunded` below.
--     Challan needs no such filter: SubChallanRequests.subStatus is a single current state, so
--     'completed' and 'refunded' are mutually exclusive per row by construction.
--
-- I2. EACH REFUND IS COUNTED EXACTLY ONCE. Two ways a refund could otherwise be counted twice:
--     (a) the same wallet refund credit written twice against one original debit — 6 referenceIds
--         carry two identical credits (e.g. a ₹24 debit refunded as ₹24 + ₹24 on 2026-05-05),
--         ₹294 in total. Deduped by `referenceId` in `wallet_dedup` below.
--     (b) one request refunded on BOTH the wallet and the gateway rail — 5 requests, ₹6,700. The
--         wallet chain proves the request was wallet-paid, so the gateway copy is the duplicate and
--         is dropped (`wallet_docid` exclusion on the gateway rail).
--
--     ⚠ DO NOT dedupe the NULL-referenceId wallet credits by (driver, subcategory, amount, day).
--     2,271 of 6,504 refund credits carry no referenceId, and identical same-day amounts there are
--     GENUINE separate refunds, not duplicates: the PUC fee is a flat ₹24, so a driver with three
--     refunded PUC requests on one day legitimately receives ₹24 three times. That key would
--     collapse 216 pairs, 67 triples and 22 quadruples of real refunds. The dedup partition below
--     falls back to `walletTxId` (unique per row) precisely so those rows each keep their identity.
--
-- Combined, the two invariants remove 40 rows / ₹23,323 — 0.34% of refund events and 0.83% of
-- refunded rupees. Everything they remove is a data anomaly, not a business case.
-- ─────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_refund_daily` AS
WITH
-- I1: requests that are marked refunded but ALSO carry a completedAt. Excluded from both the
-- wallet and the gateway rail, so a request can never contribute to revenue and to refunds.
completed_and_refunded AS (
            SELECT 'borderTaxRequests' AS svc, docId FROM `bwi-cabswalle.production.borderTaxRequests` WHERE LOWER(status) = 'refunded' AND completedAt IS NOT NULL AND docId IS NOT NULL
  UNION ALL SELECT 'stateTaxRequests',        docId FROM `bwi-cabswalle.production.stateTaxRequests`  WHERE LOWER(status) = 'refunded' AND completedAt IS NOT NULL AND docId IS NOT NULL
  UNION ALL SELECT 'pucRequests',             docId FROM `bwi-cabswalle.production.pucRequests`       WHERE LOWER(status) = 'refunded' AND completedAt IS NOT NULL AND docId IS NOT NULL
),
-- one deduped row per wallet DEBIT, so the credit -> debit join below cannot fan out
wallet_debit AS (
  SELECT walletTxId, ANY_VALUE(referenceId) AS docId
  FROM `bwi-cabswalle.businessDataset.Wallet`
  WHERE type = 'debit' AND walletTxId IS NOT NULL
  GROUP BY walletTxId
),
-- rail 1, deduped (I2a): one refund credit per original debit. Rows with no referenceId partition
-- on their own walletTxId so they all survive — see the NULL-referenceId warning above.
wallet_dedup AS (
  SELECT walletTxId, referenceId, subcategory AS svc,
         DATE(createdAt, 'Asia/Kolkata') AS istDate, amount AS amt
  FROM `bwi-cabswalle.businessDataset.Wallet`
  WHERE category = 'suvidha' AND type = 'credit' AND refund = TRUE
    AND driverId NOT IN (SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId`)
  QUALIFY ROW_NUMBER() OVER (PARTITION BY IFNULL(referenceId, walletTxId) ORDER BY createdAt) = 1
),
-- the request each wallet refund ultimately paid for: credit.referenceId -> debit.walletTxId,
-- then debit.referenceId -> the request docId. Used by I1 (drop completed) and I2b (drop the
-- gateway copy of a wallet-refunded request).
wallet_docid AS (
  SELECT w.walletTxId, d.docId
  FROM wallet_dedup w
  JOIN wallet_debit d ON d.walletTxId = w.referenceId
  WHERE d.docId IS NOT NULL
),
wallet AS (
  -- I1 anti-join. A credit that traces to no request (wd.docId NULL) is kept: 2,271 of the refund
  -- credits carry no referenceId at all and cannot be checked against a request status.
  SELECT w.svc, w.istDate, w.amt
  FROM wallet_dedup w
  LEFT JOIN wallet_docid wd ON wd.walletTxId = w.walletTxId
  LEFT JOIN (SELECT DISTINCT docId FROM completed_and_refunded) c ON c.docId = wd.docId
  WHERE c.docId IS NULL
),
-- refunded requests, used only to DATE a gateway refund (paymentsV2 has no refund timestamp)
req AS (
            SELECT 'borderTaxRequests' AS svc, docId, updatedAt FROM `bwi-cabswalle.production.borderTaxRequests` WHERE LOWER(status) = 'refunded'
  UNION ALL SELECT 'stateTaxRequests',        docId, updatedAt FROM `bwi-cabswalle.production.stateTaxRequests`  WHERE LOWER(status) = 'refunded'
  UNION ALL SELECT 'pucRequests',             docId, updatedAt FROM `bwi-cabswalle.production.pucRequests`       WHERE LOWER(status) = 'refunded'
),
-- rail 2: gateway refunds. Challan is EXCLUDED here on purpose — see the note above.
-- The join is safe from fan-out: docIds are unique among refunded rows in all three tables
-- (16,205 / 1,597 / 1,489 rows, same number of distinct docIds), verified 2026-09-02.
-- paymentsV2 with its JSON fields extracted once, so the anti-joins below can be de-correlated
-- (BigQuery rejects a correlated NOT EXISTS whose key is a JSON_VALUE call).
pay AS (
  SELECT JSON_VALUE(notes, '$.subType')            AS svc,
         JSON_VALUE(notes, '$.driverUtilityDocId') AS docId,
         createdAt, refundedAmount
  FROM `bwi-cabswalle.production.paymentsV2`
  WHERE referenceSource = 'suvidha' AND refundedAmount > 0
    AND JSON_VALUE(notes, '$.subType') != 'challanRequestsV2'
),
gateway AS (
  SELECT p.svc,
         DATE(COALESCE(r.updatedAt, p.createdAt), 'Asia/Kolkata') AS istDate,
         p.refundedAmount / 100 AS amt
  FROM pay p
  LEFT JOIN req r ON r.docId = p.docId AND r.svc = p.svc
  -- I1 anti-join: the request also completed, so this is not a refund we recognise
  LEFT JOIN completed_and_refunded c ON c.docId = p.docId AND c.svc = p.svc
  -- I2b anti-join: already counted on the wallet rail
  LEFT JOIN (SELECT DISTINCT docId FROM wallet_docid) wd ON wd.docId = p.docId
  WHERE c.docId IS NULL AND wd.docId IS NULL
),
-- rail 3: challan, from the sub-challan ledger — one row per refunded sub-challan.
-- subStatus is a single current state, so a row cannot be both completed and refunded (I1 holds
-- by construction) and each sub-challan appears once (I2 holds by construction).
challan AS (
  SELECT 'challanRequestsV2' AS svc, DATE(updatedAt, 'Asia/Kolkata') AS istDate,
         amountBreakdown_totalAmount AS amt
  FROM `bwi-cabswalle.businessDataset.SubChallanRequests`
  WHERE LOWER(subStatus) = 'refunded'
),
refunds AS (
            SELECT * FROM wallet
  UNION ALL SELECT * FROM gateway
  UNION ALL SELECT * FROM challan
)
SELECT
  istDate,
  -- normalised service tag, matching the four cards in the report
  CASE svc
    WHEN 'borderTaxRequests' THEN 'border_tax'
    WHEN 'challanRequestsV2' THEN 'challan'
    WHEN 'stateTaxRequests'  THEN 'state_tax'
    WHEN 'pucRequests'       THEN 'puc'
  END                            AS service,
  COUNT(*)                       AS refund_count,
  ROUND(SUM(IFNULL(amt, 0)), 2)  AS refund_amount
FROM refunds
WHERE istDate IS NOT NULL
  AND svc IN ('borderTaxRequests', 'challanRequestsV2', 'stateTaxRequests', 'pucRequests')
GROUP BY 1, 2;
