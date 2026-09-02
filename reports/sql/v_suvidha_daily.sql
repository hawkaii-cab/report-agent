-- Report 4 (suvidha) metric definition: pre-GST suvidha revenue per IST day
-- (serviceCharge / 1.18), tagged by service group.
--   challan      = SubChallanRequests (current app) + SuvidhaChallanRequests + SuvidhaChallanCheck (legacy apps)
--   non_challan  = SuvidhaBorderTax + SuvidhaPuc + SuvidhaStateTax + SuvidhaStateTaxCheck
-- The module sums both groups for the total — no double-counting in the view.
-- req_count = 1 per source row → SUM gives the completed-request count per IST day per group.
--
-- CHALLAN SOURCES — all three are unioned on purpose. Challan processing moved to
-- businessDataset.SubChallanRequests around 2026-07-16, but drivers still on an older app
-- build keep writing to the two legacy Suvidha* tables, so those must keep contributing.
-- The legacy tables are NOT dead code to be cleaned up; they are a live tail. Between
-- 2026-07-17 and 2026-07-19 Challan Revenue read a false 0 precisely because this view still
-- read only the legacy pair after the migration.
--
-- SubChallanRequests differs from the legacy tables in three ways, all handled below:
--   1. amountBreakdown_cabswaleServiceCharge is ALREADY EX-GST — `amountBreakdown_gst` is a
--      separate column holding exactly 18% of `amountBreakdown_serviceCharge`. So it must NOT
--      be divided by 1.18 (that would under-report by 15%) and must NOT use the legacy
--      +18%/+2% formula. It is taken as-is.
--   2. Only the CABSWALE share counts as our revenue. amountBreakdown_serviceCharge is the
--      combined fee; `_challanWalaServiceCharge` is the partner's cut and is excluded.
--   3. There is no completedAt column. Rows are bucketed by `updatedAt`, which for a
--      completed row is effectively the completion time — matching the legacy tables'
--      completedAt bucketing so both sources land on the same day basis. Only
--      subStatus='completed' counts, mirroring the legacy `completedAt IS NOT NULL` filter;
--      pending/processing are unearned and cancelled/refunded are not revenue.
--
-- Govt portion (feeds Suvidha Govt Amount / Suvidha Tax Amount via the `tax` column):
-- `amountBreakdown_amount` — the challan money the driver ACTUALLY paid, which is passed to
-- the government. This is the analogue of the legacy tables' SuvidhaTax. Do NOT use
-- `challanAmount`: that is the challan's face value and on some rows exceeds what was
-- settled (across completed rows: challanAmount sums to 63,024 vs amountBreakdown_amount
-- 38,834), so it would overstate money that never moved.
-- `amount` mirrors the legacy meaning "full transaction amount" (legacy: amount = SuvidhaTax
-- + serviceCharge), hence amountBreakdown_totalAmount — what the driver paid all-in.
--
-- ⚠ THE TWO "CHECK" SERVICES ARE COUNTED BY `status`, NOT `completedAt`, AND BUCKET ON createdAt.
-- Corrected 2026-09-02. SuvidhaStateTaxCheck (7,194 rows) and SuvidhaChallanCheck (7,123 rows) have
-- `completedAt` NULL on EVERY row — the column exists but is never written — so the
-- `completedAt IS NOT NULL` filter below silently dropped 100% of both services and they read a
-- permanent zero. They are not dead: State Tax Check was still taking 1,246 checks / Rs 29,904 in
-- August 2026 and had rows arriving on 2026-09-02.
--
-- A check is a LOOKUP, not a request with a fulfilment step, so it has no 'completed' state. Its
-- `status` carries the outcome instead, and the business rule is:
--     amountAdded    -> the check found a tax/challan amount. The fee is EARNED — this is ours.
--     amountMissing  -> the check found nothing. Only a request was created; NOT counted.
--     checkSettlement -> ChallanCheck only, 159 rows. Meaning unconfirmed, so NOT counted.
-- Only `amountAdded` rows are taken. They bucket on `createdAt`, aliased to the `completedAt`
-- column below so the outer filter still passes — the same aliasing SubChallanRequests already uses
-- for `updatedAt`.
--
-- Both tables carry SuvidhaTax = 0 on every row (verified: SUM is 0 across all 7,194 / 7,123 rows)
-- because a check fee is pure service charge with no government pass-through, so `tax` is 0 and
-- `amount` equals `serviceCharge`. StateTaxCheck's `payment_source` is NULL on every row, so its
-- wallet split is 0; ChallanCheck keeps its `checkingPaymentSource` split.
--
-- ⚠ THIS MOVES TOTAL SUVIDHA REVENUE. Both check services also feed v_suvidha_daily (state_tax_check
-- into 'non_challan', challan_check into 'challan'), where they likewise contributed nothing. Keep
-- the two views in step — a fix applied to only one would stop the per-service numbers reconciling
-- with the headline total.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_daily` AS
WITH all_suvidha AS (
            SELECT updatedAt AS completedAt,
                   amountBreakdown_amount AS SuvidhaTax,
                   amountBreakdown_totalAmount AS amount,
                   amountBreakdown_cabswaleServiceCharge AS serviceCharge,
                   amountBreakdown_cabswaleServiceCharge AS net_revenue,
                   1 AS req_count, 'challan' AS grp
              FROM `bwi-cabswalle.businessDataset.SubChallanRequests`
             WHERE LOWER(subStatus) = 'completed'
  UNION ALL SELECT completedAt, SuvidhaTax, amount, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS serviceCharge, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS net_revenue, 1 AS req_count, 'challan' AS grp FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
  -- check services: status-driven, bucketed on createdAt — see the note above
  UNION ALL SELECT createdAt AS completedAt, 0 AS SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'challan'            FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck` WHERE LOWER(status) = 'amountadded'
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
  UNION ALL SELECT createdAt AS completedAt, 0 AS SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck` WHERE LOWER(status) = 'amountadded'
)
SELECT
  DATE(completedAt, 'Asia/Kolkata') AS istDate,
  grp,
  SUM(amount)                     AS amount,
  SUM(SuvidhaTax)                 AS tax,
  SUM(IFNULL(serviceCharge, 0))   AS serviceCharge,
  SUM(IFNULL(net_revenue, 0))     AS net_revenue,
  SUM(req_count)                  AS request_count
FROM all_suvidha
WHERE completedAt IS NOT NULL
GROUP BY 1, 2;
