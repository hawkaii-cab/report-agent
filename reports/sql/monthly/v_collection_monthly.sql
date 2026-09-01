-- Monthly collection: calendar-month rollup of the daily collection view.
-- Flow metric -> summable, so a trivial SUM wrapper over v_collection_daily.
-- Keyed by monthStart (the month's first day = DATE_TRUNC(istDate, MONTH)).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_collection_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  category,
  SUM(amount)                AS amount,
  SUM(IFNULL(suvidhaTax, 0)) AS suvidhaTax,
  SUM(IFNULL(suvidhaTaxPayments, 0)) AS suvidhaTaxPayments
FROM `bwi-cabswalle.reporting.v_collection_daily`
GROUP BY 1, 2;
