-- Per-service Suvidha breakdown: one row per IST day per individual Suvidha service.
-- Unlike v_suvidha_daily (which groups into 'challan' / 'non_challan'), this view
-- preserves the 7 individual source tables so the Suvidha PDF can render a per-service
-- revenue table and trend charts. Also tracks wallet payment amounts for Border Tax and Challan Check.
-- req_count = 1 per source row → SUM gives the completed-request count per IST day per service.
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
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_per_service_daily` AS
WITH all_suvidha AS (
  SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, IF(payment_source='wallet', amount, 0) AS walletAmount, 1 AS req_count, 'border_tax' AS service FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'puc'                         FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'state_tax'                   FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
-- check services: status-driven, bucketed on createdAt — see the note above
UNION ALL SELECT createdAt AS completedAt, 0 AS SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'state_tax_check'             FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck` WHERE LOWER(status) = 'amountadded'
-- Both challan-request sources feed the SAME 'challan_requests' service tag: SubChallanRequests
-- is the current app, SuvidhaChallanRequests the legacy app still in use by un-upgraded
-- clients. See v_suvidha_daily.sql for why the cabswale share is taken ex-GST as-is and why
-- these rows bucket by updatedAt. Keep the two views in step.
UNION ALL SELECT updatedAt AS completedAt, amountBreakdown_amount AS SuvidhaTax, amountBreakdown_totalAmount AS amount, amountBreakdown_cabswaleServiceCharge AS serviceCharge, amountBreakdown_cabswaleServiceCharge AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'challan_requests'  FROM `bwi-cabswalle.businessDataset.SubChallanRequests` WHERE LOWER(subStatus) = 'completed'
UNION ALL SELECT completedAt, SuvidhaTax, amount, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS serviceCharge, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'challan_requests'            FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
UNION ALL SELECT createdAt AS completedAt, 0 AS SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, IF(checkingPaymentSource='wallet', amount, 0) AS walletAmount, 1 AS req_count, 'challan_check' FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck` WHERE LOWER(status) = 'amountadded'
)
SELECT
  DATE(completedAt, 'Asia/Kolkata') AS istDate,
  service,
  SUM(amount)                     AS amount,
  SUM(SuvidhaTax)                 AS tax,
  SUM(IFNULL(serviceCharge, 0))   AS serviceCharge,
  SUM(IFNULL(net_revenue, 0))     AS net_revenue,
  SUM(walletAmount)               AS walletAmount,
  SUM(req_count)                  AS request_count
FROM all_suvidha
WHERE completedAt IS NOT NULL
GROUP BY 1, 2;
