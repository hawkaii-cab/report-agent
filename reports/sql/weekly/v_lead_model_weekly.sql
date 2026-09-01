-- Weekly Lead Model: the same event-time buckets as v_lead_model_daily, re-cut to ISO weeks
-- (Mon–Sun, DATE_TRUNC(..., WEEK(MONDAY))), matching v_trips_weekly's convention.
--
-- Built from the SOURCE tables rather than summing the daily view on purpose:
-- `lead_paying_drivers` is a DISTINCT count, and summing seven daily distinct counts
-- double-counts a driver who bought on more than one day. Everything else would sum fine,
-- but keeping one query keeps the two grains provably consistent.
--
-- Only the columns the report charts are exposed here. The daily view carries extra columns
-- (trip-type revenue split, median hours to sell) that no chart reads any more.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_lead_model_weekly` AS
WITH payments AS (
  SELECT
    DATE_TRUNC(DATE(paymentDetails_at, 'Asia/Kolkata'), WEEK(MONDAY)) AS weekStart,
    SUM(amount)                      AS lead_revenue,
    COUNT(*)                         AS lead_purchases,
    COUNT(DISTINCT driverDetails_id) AS lead_paying_drivers
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE AND paymentDetails_at IS NOT NULL
  GROUP BY weekStart
),

-- Paid deposits by the week they were created. Deliberately NOT filtered on `active`, which
-- flips to FALSE on refund and would rewrite history on every re-run.
deposits AS (
  SELECT
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), WEEK(MONDAY)) AS weekStart,
    COUNT(*) AS lead_new_deposits
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  WHERE paymentDetails_status = TRUE
  GROUP BY weekStart
),

sold AS (
  SELECT
    DATE_TRUNC(DATE(leadAssignedToAt, 'Asia/Kolkata'), WEEK(MONDAY)) AS weekStart,
    COUNT(*)       AS leads_sold,
    SUM(leadPrice) AS leads_sold_value
  FROM `bwi-cabswalle.production.trips`
  WHERE leadAssigned = TRUE AND leadAssignedToAt IS NOT NULL
  GROUP BY weekStart
),

-- An unsold lead expires on the CUSTOMER'S TRAVEL DATE — see v_lead_model_daily.sql for
-- why, and for why the travel date must already have passed.
expired AS (
  SELECT
    DATE_TRUNC(DATE(startDate, 'Asia/Kolkata'), WEEK(MONDAY)) AS weekStart,
    COUNT(*) AS leads_expired
  FROM `bwi-cabswalle.production.trips`
  WHERE processType = 'lead'
    AND IFNULL(leadAssigned, FALSE) = FALSE
    AND startDate IS NOT NULL
    AND DATE(startDate, 'Asia/Kolkata') < CURRENT_DATE('Asia/Kolkata')
  GROUP BY weekStart
),

refunds AS (
  SELECT
    DATE_TRUNC(DATE(refundRequestDetails_at, 'Asia/Kolkata'), WEEK(MONDAY)) AS weekStart,
    COUNT(*) AS refund_requests
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  WHERE refundRequestDetails_refundRequestId IS NOT NULL
    AND refundRequestDetails_at IS NOT NULL
  GROUP BY weekStart
),

weeks AS (
  SELECT weekStart FROM payments
  UNION DISTINCT SELECT weekStart FROM deposits
  UNION DISTINCT SELECT weekStart FROM sold
  UNION DISTINCT SELECT weekStart FROM expired
  UNION DISTINCT SELECT weekStart FROM refunds
)

SELECT
  w.weekStart,
  DATE_ADD(w.weekStart, INTERVAL 6 DAY) AS weekEnd,
  IFNULL(p.lead_revenue, 0)        AS lead_revenue,
  IFNULL(p.lead_purchases, 0)      AS lead_purchases,
  IFNULL(p.lead_paying_drivers, 0) AS lead_paying_drivers,
  IFNULL(d.lead_new_deposits, 0)   AS lead_new_deposits,
  IFNULL(s.leads_sold, 0)          AS leads_sold,
  IFNULL(s.leads_sold_value, 0)    AS leads_sold_value,
  IFNULL(e.leads_expired, 0)       AS leads_expired,
  IFNULL(r.refund_requests, 0)     AS refund_requests
FROM weeks w
LEFT JOIN payments p ON w.weekStart = p.weekStart
LEFT JOIN deposits d ON w.weekStart = d.weekStart
LEFT JOIN sold s     ON w.weekStart = s.weekStart
LEFT JOIN expired e  ON w.weekStart = e.weekStart
LEFT JOIN refunds r  ON w.weekStart = r.weekStart
ORDER BY w.weekStart;
