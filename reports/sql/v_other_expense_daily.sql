-- Report 11 (other expenses) metric definition: daily compliance/accounts + office infra.
-- Sources: expenses.complaincesAndAccounts, expenses.infra (both native, one row per month).
-- Month_ is a free-text string ("April 26" → April 2026); parsed with %B %y.
-- Each monthly total is spread evenly across its calendar days: month_total / days_in_month.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_other_expense_daily` AS
WITH months AS (
  SELECT
    PARSE_DATE('%B %y', Month_) AS month_start,
    IFNULL(SAFE_CAST(Accounting AS NUMERIC), 0)
      + IFNULL(SAFE_CAST(Trademark AS NUMERIC), 0)
      + IFNULL(Legal, 0)                          AS compliance_total,
    0                                             AS rent_total,
    0                                             AS expenses_total
  FROM `bwi-cabswalle.expenses.complaincesAndAccounts`
  UNION ALL
  SELECT
    PARSE_DATE('%B %y', Month_),
    0,
    IFNULL(Gurgaon_Office_Rent, 0) + IFNULL(Saharanpur_Office_Rent, 0),
    IFNULL(Gurgaon_Office_expenses, 0) + IFNULL(Saharanpur_Office_Expenses, 0)
  FROM `bwi-cabswalle.expenses.infra`
),
agg AS (
  SELECT
    month_start,
    SUM(compliance_total)                    AS compliance_total,
    SUM(rent_total)                          AS rent_total,
    SUM(expenses_total)                      AS expenses_total,
    EXTRACT(DAY FROM LAST_DAY(month_start, MONTH)) AS month_days
  FROM months
  WHERE month_start IS NOT NULL
  GROUP BY month_start
),
daily AS (
  SELECT a.*, day AS istDate
  FROM agg a,
  UNNEST(GENERATE_DATE_ARRAY(month_start, LAST_DAY(month_start, MONTH))) AS day
)
SELECT
  istDate,
  SAFE_DIVIDE(compliance_total, month_days) AS compliance_accounts,
  SAFE_DIVIDE(rent_total, month_days)       AS office_rent,
  SAFE_DIVIDE(expenses_total, month_days)   AS office_expenses,
  SAFE_DIVIDE(compliance_total, month_days)
    + SAFE_DIVIDE(rent_total, month_days)
    + SAFE_DIVIDE(expenses_total, month_days) AS total_other_expense
FROM daily;
