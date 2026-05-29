-- Weekly other expense: SUM wrapper over v_other_expense_daily (monthly-averaged daily -> weekly sum).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_other_expense_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(accounting)          AS accounting,
  SUM(legal)               AS legal,
  SUM(office_rent)         AS office_rent,
  SUM(office_expenses)     AS office_expenses,
  SUM(tax_vendor)          AS tax_vendor,
  SUM(total_other_expense) AS total_other_expense
FROM `bwi-cabswalle.reporting.v_other_expense_daily`
GROUP BY 1;
