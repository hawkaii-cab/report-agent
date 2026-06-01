-- Monthly wallet consumption: SUM wrapper over v_consumption_daily (debit flow by category).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_consumption_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  category,
  SUM(amount) AS amount
FROM `bwi-cabswalle.reporting.v_consumption_daily`
GROUP BY 1, 2;
