-- Monthly Lead Model: the same event-time buckets as v_lead_model_daily, re-cut to calendar
-- months (DATE_TRUNC(..., MONTH)), matching v_trips_monthly's convention.
--
-- Built from the SOURCE tables rather than summing the daily view on purpose:
-- `lead_paying_drivers` is a DISTINCT count, and summing daily distinct counts double-counts
-- a driver who bought on more than one day. See reports/sql/weekly/v_lead_model_weekly.sql.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_lead_model_monthly` AS
WITH payments AS (
  SELECT
    DATE_TRUNC(DATE(paymentDetails_at, 'Asia/Kolkata'), MONTH) AS monthStart,
    SUM(amount)                      AS lead_revenue,
    COUNT(*)                         AS lead_purchases,
    COUNT(DISTINCT driverDetails_id) AS lead_paying_drivers
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE AND paymentDetails_at IS NOT NULL
  GROUP BY monthStart
),

-- Paid deposits by the month they were created. Deliberately NOT filtered on `active`, which
-- flips to FALSE on refund and would rewrite history on every re-run.
deposits AS (
  SELECT
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) AS monthStart,
    COUNT(*) AS lead_new_deposits
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  WHERE paymentDetails_status = TRUE
  GROUP BY monthStart
),

sold AS (
  SELECT
    DATE_TRUNC(DATE(leadAssignedToAt, 'Asia/Kolkata'), MONTH) AS monthStart,
    COUNT(*)       AS leads_sold,
    SUM(leadPrice) AS leads_sold_value
  FROM `bwi-cabswalle.production.trips`
  WHERE leadAssigned = TRUE AND leadAssignedToAt IS NOT NULL
  GROUP BY monthStart
),

-- An unsold lead expires on the CUSTOMER'S TRAVEL DATE — see v_lead_model_daily.sql for
-- why, and for why the travel date must already have passed.
expired AS (
  SELECT
    DATE_TRUNC(DATE(startDate, 'Asia/Kolkata'), MONTH) AS monthStart,
    COUNT(*) AS leads_expired
  FROM `bwi-cabswalle.production.trips`
  WHERE processType = 'lead'
    AND IFNULL(leadAssigned, FALSE) = FALSE
    AND startDate IS NOT NULL
    AND DATE(startDate, 'Asia/Kolkata') < CURRENT_DATE('Asia/Kolkata')
  GROUP BY monthStart
),

refunds AS (
  SELECT
    DATE_TRUNC(DATE(refundRequestDetails_at, 'Asia/Kolkata'), MONTH) AS monthStart,
    COUNT(*) AS refund_requests
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  WHERE refundRequestDetails_refundRequestId IS NOT NULL
    AND refundRequestDetails_at IS NOT NULL
  GROUP BY monthStart
),

months AS (
  SELECT monthStart FROM payments
  UNION DISTINCT SELECT monthStart FROM deposits
  UNION DISTINCT SELECT monthStart FROM sold
  UNION DISTINCT SELECT monthStart FROM expired
  UNION DISTINCT SELECT monthStart FROM refunds
)

SELECT
  m.monthStart,
  LAST_DAY(m.monthStart) AS monthEnd,
  IFNULL(p.lead_revenue, 0)        AS lead_revenue,
  IFNULL(p.lead_purchases, 0)      AS lead_purchases,
  IFNULL(p.lead_paying_drivers, 0) AS lead_paying_drivers,
  IFNULL(d.lead_new_deposits, 0)   AS lead_new_deposits,
  IFNULL(s.leads_sold, 0)          AS leads_sold,
  IFNULL(s.leads_sold_value, 0)    AS leads_sold_value,
  IFNULL(e.leads_expired, 0)       AS leads_expired,
  IFNULL(r.refund_requests, 0)     AS refund_requests
FROM months m
LEFT JOIN payments p ON m.monthStart = p.monthStart
LEFT JOIN deposits d ON m.monthStart = d.monthStart
LEFT JOIN sold s     ON m.monthStart = s.monthStart
LEFT JOIN expired e  ON m.monthStart = e.monthStart
LEFT JOIN refunds r  ON m.monthStart = r.monthStart
ORDER BY m.monthStart;
