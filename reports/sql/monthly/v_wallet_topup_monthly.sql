-- Monthly wallet top-up: SUM wrapper over v_wallet_topup_daily (credit inflow).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_wallet_topup_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  category,
  SUM(amount) AS amount
FROM `bwi-cabswalle.reporting.v_wallet_topup_daily`
GROUP BY 1, 2;
