-- Report 4 (suvidha) metric definition: pre-GST suvidha revenue per IST day
-- (serviceCharge / 1.18), tagged by service group.
--   challan      = SuvidhaChallanRequests + SuvidhaChallanCheck
--   non_challan  = SuvidhaAitp + SuvidhaBorderTax + SuvidhaPuc + SuvidhaRcMobileUpdate
--                  + SuvidhaStateTax + SuvidhaStateTaxCheck
-- The module sums both groups for the total — no double-counting in the view.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_daily` AS
WITH all_suvidha AS (
            SELECT createdAt, amount, serviceCharge, 'challan'     AS grp FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests`
  UNION ALL SELECT createdAt, amount, serviceCharge, 'challan'            FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck`
  UNION ALL SELECT createdAt, amount, serviceCharge, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaAitp`
  UNION ALL SELECT createdAt, amount, serviceCharge, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax`
  UNION ALL SELECT createdAt, amount, serviceCharge, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaPuc`
  UNION ALL SELECT createdAt, amount, serviceCharge, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaRcMobileUpdate`
  UNION ALL SELECT createdAt, amount, serviceCharge, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax`
  UNION ALL SELECT createdAt, amount, serviceCharge, 'non_challan'        FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck`
)
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  grp,
  SUM(amount)                     AS amount,
  SUM(IFNULL(serviceCharge, 0))   AS serviceCharge
FROM all_suvidha
WHERE createdAt IS NOT NULL
GROUP BY 1, 2;
