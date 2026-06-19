-- Per-service Suvidha breakdown: one row per IST day per individual Suvidha service.
-- Unlike v_suvidha_daily (which groups into 'challan' / 'non_challan'), this view
-- preserves the 7 individual source tables so the Suvidha PDF can render a per-service
-- revenue table and trend charts. Also tracks wallet payment amounts for Border Tax and Challan Check.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_per_service_daily` AS
WITH all_suvidha AS (
          SELECT createdAt, amount, serviceCharge, 0 AS walletAmount, 'aitp'              AS service FROM `bwi-cabswalle.businessDataset.SuvidhaAitp`
UNION ALL SELECT createdAt, amount, serviceCharge, IF(payment_source='wallet', amount, 0) AS walletAmount, 'border_tax' FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
UNION ALL SELECT createdAt, amount, serviceCharge, 0 AS walletAmount, 'puc'                         FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
UNION ALL SELECT createdAt, amount, serviceCharge, 0 AS walletAmount, 'state_tax'                   FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
UNION ALL SELECT createdAt, amount, serviceCharge, 0 AS walletAmount, 'state_tax_check'             FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
UNION ALL SELECT createdAt, amount, serviceCharge, 0 AS walletAmount, 'challan_requests'            FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
UNION ALL SELECT createdAt, amount, serviceCharge, IF(checkingPaymentSource='wallet', amount, 0) AS walletAmount, 'challan_check' FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
)
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  service,
  SUM(amount)                     AS amount,
  SUM(IFNULL(serviceCharge, 0))   AS serviceCharge,
  SUM(walletAmount)               AS walletAmount
FROM all_suvidha
WHERE createdAt IS NOT NULL
GROUP BY 1, 2;
