CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_wallet_topup_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  category,
  SUM(amount)                     AS amount
FROM `bwi-cabswalle.businessDataset.Wallet`
WHERE category IN ('walletTopUp') and driverId not in (select driverId from `bwi-cabswalle.businessDataset.TestingDriverId`)
and type="credit"
GROUP BY 1, 2;