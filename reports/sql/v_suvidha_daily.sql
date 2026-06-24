-- Report 4 (suvidha) metric definition: pre-GST suvidha revenue per IST day
-- (serviceCharge / 1.18), tagged by service group.
--   challan      = SuvidhaChallanRequests + SuvidhaChallanCheck
--   non_challan  = SuvidhaAitp + SuvidhaBorderTax + SuvidhaPuc + SuvidhaStateTax + SuvidhaStateTaxCheck
-- The module sums both groups for the total — no double-counting in the view.
-- req_count = 1 per source row → SUM gives the completed-request count per IST day per group.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_daily` AS
WITH all_suvidha AS (
            SELECT completedAt, SuvidhaTax, amount, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS serviceCharge, round(serviceCharge + ((amount*0.02)+(serviceCharge*0.18)),0) AS net_revenue, 1 AS req_count, 'challan' AS grp FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'challan'            FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaAitp`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
  UNION ALL SELECT completedAt, SuvidhaTax, amount, serviceCharge, serviceCharge / 1.18 AS net_revenue, 1 AS req_count, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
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
