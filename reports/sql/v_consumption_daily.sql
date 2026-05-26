-- Report 7 (consumption) metric definition: daily wallet movement by category, IST day.
-- 'booking', 'suvidha', 'others' are debit categories (outflow → wallet_consumption).
-- 'walletTopUp' is the credit-only inflow category (money in) — kept separate, not summed
-- into wallet_consumption; consumption.js picks it up as its own series (wallet_topup).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_consumption_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  category,
  SUM(amount)                     AS amount
FROM `bwi-cabswalle.businessDataset.Wallet`
WHERE category IN ('booking', 'suvidha', 'others', 'walletTopUp') and driverId not in (select driverId from `bwi-cabswalle.businessDataset.TestingDriverId`)
and type="debit"
GROUP BY 1, 2;
