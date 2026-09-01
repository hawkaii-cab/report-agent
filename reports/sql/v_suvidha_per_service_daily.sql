-- Per-service Suvidha breakdown: one row per IST day per individual Suvidha service.
-- Unlike v_suvidha_daily (which groups into 'challan' / 'non_challan'), this view
-- preserves the 7 individual source tables so the Suvidha PDF can render a per-service
-- revenue table and trend charts. Also tracks wallet payment amounts for Border Tax and Challan Check.
-- req_count = 1 per source row → SUM gives the completed-request count per IST day per service.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_per_service_daily` AS
WITH all_suvidha AS (
  SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, IF(payment_source='wallet', amount, 0) AS walletAmount, 1 AS req_count, 'border_tax' AS service FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'puc'                         FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'state_tax'                   FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'state_tax_check'             FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
-- Both challan-request sources feed the SAME 'challan_requests' service tag: SubChallanRequests
-- is the current app, SuvidhaChallanRequests the legacy app still in use by un-upgraded
-- clients. See v_suvidha_daily.sql for why the cabswale share is taken ex-GST as-is and why
-- these rows bucket by updatedAt. Keep the two views in step.
UNION ALL SELECT updatedAt AS completedAt, amountBreakdown_amount AS SuvidhaTax, amountBreakdown_totalAmount AS amount, amountBreakdown_cabswaleServiceCharge AS serviceCharge, amountBreakdown_cabswaleServiceCharge AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'challan_requests'  FROM `bwi-cabswalle.businessDataset.SubChallanRequests` WHERE LOWER(subStatus) = 'completed'
UNION ALL SELECT completedAt, SuvidhaTax, amount, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS serviceCharge, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS net_revenue, 0 AS walletAmount, 1 AS req_count, 'challan_requests'            FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, IF(checkingPaymentSource='wallet', amount, 0) AS walletAmount, 1 AS req_count, 'challan_check' FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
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
