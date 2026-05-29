-- Weekly profit: SUM wrapper over v_profit_daily. profit = revenue - total_expense is additive,
-- so weekly profit = Σ daily profit = weekly revenue - weekly total_expense.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_profit_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(revenue)           AS revenue,
  SUM(marketing_expense) AS marketing_expense,
  SUM(tech_expense)      AS tech_expense,
  SUM(other_expense)     AS other_expense,
  SUM(total_expense)     AS total_expense,
  SUM(profit)            AS profit
FROM `bwi-cabswalle.reporting.v_profit_daily`
GROUP BY 1;
