-- Report 7 (consumption) metric definition: money spent OUT of driver wallets per IST
-- day, by debit category. walletTopUp (money in) is excluded — consumption is outflow.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_consumption_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  category,
  SUM(amount)                     AS amount
FROM `bwi-cabswalle.businessDataset.Wallet`
WHERE category IN ('booking', 'suvidha', 'others')
GROUP BY 1, 2;
