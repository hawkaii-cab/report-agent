-- Report 4 (suvidha) metric definition: cabswale's NET suvidha revenue per IST day
-- (amount minus the government tax pass-through), split into challan vs taxes/permit/PUC.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  IF(subcategory = 'challanRequests', 'challan', 'taxes_permit_puc') AS line,
  SUM(amount - IFNULL(suvidhaTax, 0)) AS net_revenue
FROM `bwi-cabswalle.businessDataset.Payments`
WHERE category = 'suvidha'
GROUP BY 1, 2;
