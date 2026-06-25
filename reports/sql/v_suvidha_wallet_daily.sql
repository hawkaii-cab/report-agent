-- Suvidha wallet consumption split by subcategory, per IST day. Same source + net logic as
-- v_consumption_daily (Wallet category 'suvidha': debit +amount, refund-credit -amount, test
-- drivers excluded) — this view just keeps the subcategory dimension so the Suvidha report can
-- show per-service wallet spend (Border Tax / State Tax Check / Challan Check). Drivers can only
-- pay the challan CHECK from wallet (not the full challan), so subcategory 'challanRequests' here
-- is the challan-check spend. Bucketed by createdAt (the Wallet table has no completedAt).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_wallet_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  subcategory,
  SUM(
    CASE
      WHEN type = 'debit' THEN amount
      WHEN type = 'credit' AND refund = true THEN -amount
      ELSE 0
    END
  ) AS amount
FROM `bwi-cabswalle.businessDataset.Wallet`
WHERE category = 'suvidha'
  AND driverId NOT IN (SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId`)
  AND (type = 'debit' OR (type = 'credit' AND refund = true))
GROUP BY 1, 2;
