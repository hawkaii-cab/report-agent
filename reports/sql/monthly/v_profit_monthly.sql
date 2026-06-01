-- Monthly profit: SUM wrapper over v_profit_daily. profit = revenue - total_expense is additive,
-- so monthly profit = Σ daily profit = monthly revenue - monthly total_expense.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_profit_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  SUM(revenue)           AS revenue,
  SUM(marketing_expense) AS marketing_expense,
  SUM(tech_expense)      AS tech_expense,
  SUM(other_expense)     AS other_expense,
  SUM(total_expense)     AS total_expense,
  SUM(profit)            AS profit
FROM `bwi-cabswalle.reporting.v_profit_daily`
GROUP BY 1;
