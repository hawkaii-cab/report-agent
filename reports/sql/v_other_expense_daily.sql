-- Report 11 (other expenses) metric definition: daily compliance + office infra + tax vendor.
-- Sources: expenses.complaincesAndAccounts, expenses.infra, expenses.3rdPartyPayments (all native,
-- one row per month). complaincesAndAccounts.Month_ / infra.Month_ are free-text ("April 26" ->
-- April 2026, parsed %B %y); 3rdPartyPayments uses a Date_ stamp -> bucketed to its month.
-- Each monthly total is spread evenly across its calendar days: month_total / days_in_month.
-- Breakdown line items: Accounting, Legal, Office Rents (Gurgaon+Saharanpur), Office Expenses
-- (Gurgaon+Saharanpur), Tax Vendor. (Trademark is currently always NULL -> excluded.)
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_other_expense_daily` AS
WITH months AS (
  SELECT
    PARSE_DATE('%B %y', Month_)                  AS month_start,
    IFNULL(SAFE_CAST(Accounting AS NUMERIC), 0)  AS accounting,
    IFNULL(Legal, 0)                             AS legal,
    0 AS office_rent, 0 AS office_expenses, 0 AS tax_vendor
  FROM `bwi-cabswalle.expenses.complaincesAndAccounts`
  UNION ALL
  SELECT
    PARSE_DATE('%B %y', Month_),
    0, 0,
    IFNULL(Gurgaon_Office_Rent, 0)     + IFNULL(Saharanpur_Office_Rent, 0),
    IFNULL(Gurgaon_Office_expenses, 0) + IFNULL(Saharanpur_Office_Expenses, 0),
    0
  FROM `bwi-cabswalle.expenses.infra`
  UNION ALL
  SELECT
    DATE_TRUNC(Date_, MONTH),
    0, 0, 0, 0,
    IFNULL(Tax_Vendor, 0)
  FROM `bwi-cabswalle.expenses.3rdPartyPayments`
),
agg AS (
  SELECT
    month_start,
    SUM(accounting)      AS accounting,
    SUM(legal)           AS legal,
    SUM(office_rent)     AS office_rent,
    SUM(office_expenses) AS office_expenses,
    SUM(tax_vendor)      AS tax_vendor,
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
  SAFE_DIVIDE(accounting, month_days)      AS accounting,
  SAFE_DIVIDE(legal, month_days)           AS legal,
  SAFE_DIVIDE(office_rent, month_days)     AS office_rent,
  SAFE_DIVIDE(office_expenses, month_days) AS office_expenses,
  SAFE_DIVIDE(tax_vendor, month_days)      AS tax_vendor,
  SAFE_DIVIDE(accounting, month_days)
    + SAFE_DIVIDE(legal, month_days)
    + SAFE_DIVIDE(office_rent, month_days)
    + SAFE_DIVIDE(office_expenses, month_days)
    + SAFE_DIVIDE(tax_vendor, month_days)  AS total_other_expense
FROM daily;
