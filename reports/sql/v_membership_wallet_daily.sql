-- Report 7 (consumption) — MEMBERSHIP purchases funded from the driver wallet, IST day.
--
-- Source is `production.driverWalletTransactions`, NOT `businessDataset.Wallet`, for the same
-- reason `lead_wallet_consumption` reads the lead view (see v_lead_model_daily / §5.1 of
-- BUSINESS_REPORT_LOGIC.md): a membership debit is INDISTINGUISHABLE inside `Wallet` — it lands
-- under `category = 'others'` with a NULL `subcategory` and nothing that names it. The only
-- thing that identifies it is the free-text `msg`, and `businessDataset.Wallet` has no message
-- column at all. `production.driverWalletTransactions.msg` does.
--
-- ⚠ THIS IS A NAMED SUB-PART OF `others_consumption`, not a fourth sibling of
-- booking / suvidha / others. Verified by joining transactionId -> Wallet.walletTxId: every
-- membership debit that has reached `Wallet` is there under `category='others'` (38 of 38
-- matched rows on 2026-08-27). So it must NOT be added to Wallet Consumption — it is already
-- inside it, and `others` carries non-membership spend too and stays the larger number.
--
-- msg = 'Membership purchase' is the EXACT, system-generated string emitted by the in-app
-- "pay for membership from wallet" flow, live since 2026-08-25. Free-text agent notes that
-- merely mention membership ('convert into membership plan', 'transferred to membership', ...)
-- are manual back-office wallet adjustments, not this flow, and are deliberately excluded —
-- matching on LIKE '%member%' would fold ~150 hand-typed adjustments going back to 2025-10 into
-- a metric that is supposed to count product usage.
--
-- `createdAt` is a DATE column here and is ALREADY IST-bucketed — verified against
-- businessDataset.Wallet, where a txn whose UTC date is 08-26 but IST date is 08-27 carries
-- createdAt = 2026-08-27 in this table. So there is no DATE(x, 'Asia/Kolkata') call to make.
--
-- ⚠ NO REFUND NETTING. This table has no `refund` / `referenceId` columns, so the drop-the-
-- refunded-debit rule that v_consumption_daily applies cannot be applied here. A refunded
-- membership purchase therefore stays counted. There are no membership refunds to date; if the
-- flow starts issuing them, this view has to move to a source that carries the link.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_membership_wallet_daily` AS
SELECT
  t.createdAt                    AS istDate,
  SUM(t.amount)                  AS amount,     -- Rs. of wallet money spent on membership
  COUNT(*)                       AS purchases,  -- membership purchases paid from the wallet
  COUNT(DISTINCT t.partnerId)    AS drivers     -- distinct drivers who bought (unused today)
FROM `bwi-cabswalle.production.driverWalletTransactions` t
WHERE t.msg = 'Membership purchase'
  AND t.type = 'debit'
  AND t.partnerId NOT IN (
    SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId` WHERE driverId IS NOT NULL
  )
GROUP BY 1;
