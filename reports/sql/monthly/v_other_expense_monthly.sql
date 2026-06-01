-- Monthly other expense: SUM wrapper over v_other_expense_daily (monthly-averaged daily -> monthly sum).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_other_expense_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  SUM(accounting)          AS accounting,
  SUM(legal)               AS legal,
  SUM(office_rent)         AS office_rent,
  SUM(office_expenses)     AS office_expenses,
  SUM(tax_vendor)          AS tax_vendor,
  SUM(total_other_expense) AS total_other_expense
FROM `bwi-cabswalle.reporting.v_other_expense_daily`
GROUP BY 1;
