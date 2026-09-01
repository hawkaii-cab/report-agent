-- Suvidha wallet consumption split by subcategory, per IST day. Same source + net logic as
-- v_consumption_daily (Wallet category 'suvidha', test drivers excluded, refunded charges dropped
-- at source — see that view for the full rationale) — this view just keeps the subcategory
-- dimension so the Suvidha report can show per-service wallet spend (Border Tax / State Tax Check
-- / Challan Check). Drivers can only pay the challan CHECK from wallet (not the full challan), so
-- subcategory 'challanRequests' here is the challan-check spend. Bucketed by createdAt (the Wallet
-- table has no completedAt).
--
-- REFUNDS: a debit counts only while no refund credit points at it (refund.referenceId =
-- debit.walletTxId); the refund credit is then ignored. This keeps each subcategory ≥ 0, so the
-- Suvidha total can never fall below one of its own parts. Legacy refunds with no referenceId
-- (pre-Apr 2026) fall back to the old same-day netting.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_suvidha_wallet_daily` AS
SELECT
  DATE(w.createdAt, 'Asia/Kolkata') AS istDate,
  w.subcategory,
  SUM(
    CASE
      WHEN w.type = 'debit' THEN w.amount
      WHEN w.type = 'credit' AND w.refund = TRUE THEN -w.amount
      ELSE 0
    END
  ) AS amount
FROM `bwi-cabswalle.businessDataset.Wallet` w
WHERE w.category = 'suvidha'
  AND w.driverId NOT IN (SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId`)
  AND (
    -- an un-refunded debit (a refunded one drops out entirely, together with its refund credit)
    (
      w.type = 'debit'
      AND NOT EXISTS (
        SELECT 1 FROM `bwi-cabswalle.businessDataset.Wallet` r
        WHERE r.referenceId = w.walletTxId AND r.type = 'credit' AND r.refund = TRUE
      )
    )
    -- legacy refund with nothing to link back to → old same-day netting
    OR (w.type = 'credit' AND w.refund = TRUE AND w.referenceId IS NULL)
  )
GROUP BY 1, 2;
