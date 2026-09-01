-- Weekly collection: ISO-week (Mon–Sun) rollup of the daily collection view.
-- Flow metric -> summable, so a trivial SUM wrapper over v_collection_daily.
-- Keyed by weekStart (the week's Monday = DATE_TRUNC(istDate, WEEK(MONDAY))).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_collection_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  category,
  SUM(amount)                AS amount,
  SUM(IFNULL(suvidhaTax, 0)) AS suvidhaTax,
  SUM(IFNULL(suvidhaTaxPayments, 0)) AS suvidhaTaxPayments
FROM `bwi-cabswalle.reporting.v_collection_daily`
GROUP BY 1, 2;
