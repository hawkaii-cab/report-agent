-- Report 7 (consumption) metric definition: daily wallet movement by category, IST day.
-- 'booking', 'suvidha', 'others' are debit categories (outflow → wallet_consumption).
-- 'walletTopUp' is the credit-only inflow category (money in) — kept separate, not summed
-- into wallet_consumption; consumption.js picks it up as its own series (wallet_topup).
--
-- REFUNDS — a refunded charge is dropped at source, NOT subtracted later.
-- A refund credit carries the ORIGINAL debit's walletTxId in its referenceId (an exact 1:1 link;
-- 100% of refunds that carry one resolve to a debit). So a debit counts only while no refund
-- points at it, and the refund credit itself is then ignored — the pair nets to zero on the day
-- the money was actually spent.
-- Why: the old logic subtracted a refund on the day the REFUND was issued, but ~16% of refunds
-- are issued after their charge day. A day with few debits then went negative (e.g. 2026-07-05
-- stateTaxRequests had no debits at all but absorbed a ₹275 refund for a 07-04 charge → −275),
-- which dragged the parent total below one of its own components — 'suvidha' consumption read
-- ₹7,233 while its Border Tax part alone was ₹7,484. Dropping the refunded debit instead keeps
-- every day ≥ 0 and the total ≥ each part.
-- Refunds are always full-amount (0 partial out of 3,040), so excluding the debit is exact; it
-- also stays correct when the same debit is refunded twice (6 cases) — the debit drops once.
-- Trade-off (accepted): a refund arriving later retroactively lowers the ORIGINAL charge's day.
-- LEGACY: refunds created before referenceId existed (pre-Apr 2026, 3,061 rows) have no link, so
-- they fall back to the old behaviour — netted on the day the refund itself was created. Current
-- data is effectively fully linked (July 2026: 1,805 with referenceId vs 9 without).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_consumption_daily` AS
SELECT
  DATE(w.createdAt, 'Asia/Kolkata') AS istDate,
  w.category,
  SUM(
    CASE
      WHEN w.type = 'debit' THEN w.amount
      WHEN w.type = 'credit' AND w.refund = TRUE THEN -w.amount
      ELSE 0
    END
  ) AS amount
FROM `bwi-cabswalle.businessDataset.Wallet` w
WHERE w.category IN ('booking', 'suvidha', 'others', 'walletTopUp')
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
    OR (
      w.category IN ('booking', 'suvidha', 'others')
      AND w.type = 'credit' AND w.refund = TRUE AND w.referenceId IS NULL
    )
  )
GROUP BY 1, 2;
