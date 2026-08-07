-- Lead Model Analytics: the wasted-trip recovery engine, per IST day.
-- Trips nobody called get converted into priced leads; drivers who paid the panel
-- advance deposit buy a lead to unlock the customer's real number.
--
-- Sources:
--   businessDataset.LeadPayments          — per-lead purchases (revenue side)
--   businessDataset.LeadAdvanceDeposit    — panel advance deposits + refund requests
--   production.trips                      — lead lifecycle fields (leadPrice / leadAssigned / leadPriceValidUpto)
--
-- Day buckets are event-time, not trip-creation-time: revenue on the day the payment
-- succeeded, sold on the day the lead was assigned, expired on the day its price
-- validity lapsed. (The recovery FUNNEL in reports/lead-model.js buckets by trip
-- createdAt instead — cohort view — so the funnel stages stay subsets of each other.)
--
-- `leads_expired` is stable for past days: a lead only appears once its
-- leadPriceValidUpto is in the past, and that timestamp never moves backwards.
-- The current day's count can still grow until midnight.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_lead_model_daily` AS
WITH payments AS (
  SELECT
    DATE(paymentDetails_at, 'Asia/Kolkata') AS istDate,
    SUM(amount)                             AS lead_revenue,
    COUNT(*)                                AS lead_purchases,
    COUNT(DISTINCT driverDetails_id)        AS lead_paying_drivers,
    SUM(IF(tripDetails_tripType = 'one-way', amount, 0))    AS lead_rev_one_way,
    SUM(IF(tripDetails_tripType = 'round-trip', amount, 0)) AS lead_rev_round_trip,
    SUM(IF(tripDetails_tripType IS NULL
           OR tripDetails_tripType NOT IN ('one-way', 'round-trip'), amount, 0)) AS lead_rev_other
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE AND paymentDetails_at IS NOT NULL
  GROUP BY istDate
),

-- Panel activations: deposits whose payment succeeded, on the day the deposit was
-- created. Deliberately NOT filtered on `active` — that flag flips to FALSE on refund,
-- which would silently erase historical activations on every re-run.
deposits AS (
  SELECT
    DATE(createdAt, 'Asia/Kolkata') AS istDate,
    COUNT(*)                        AS lead_new_deposits
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  WHERE paymentDetails_status = TRUE
  GROUP BY istDate
),

sold AS (
  SELECT
    DATE(leadAssignedToAt, 'Asia/Kolkata') AS istDate,
    COUNT(*)                               AS leads_sold,
    SUM(leadPrice)                         AS leads_sold_value,
    -- Median hours from pricing to sale (APPROX_QUANTILES midpoint).
    APPROX_QUANTILES(TIMESTAMP_DIFF(leadAssignedToAt, leadPriceUpdatedAt, HOUR), 2)[OFFSET(1)]
                                           AS median_hours_to_sell
  FROM `bwi-cabswalle.production.trips`
  WHERE leadAssigned = TRUE AND leadAssignedToAt IS NOT NULL
  GROUP BY istDate
),

expired AS (
  SELECT
    DATE(leadPriceValidUpto, 'Asia/Kolkata') AS istDate,
    COUNT(*)                                 AS leads_expired
  FROM `bwi-cabswalle.production.trips`
  WHERE processType = 'lead'
    AND IFNULL(leadAssigned, FALSE) = FALSE
    AND leadPriceValidUpto IS NOT NULL
    AND leadPriceValidUpto < CURRENT_TIMESTAMP()
  GROUP BY istDate
),

refunds AS (
  SELECT
    DATE(refundRequestDetails_at, 'Asia/Kolkata') AS istDate,
    COUNT(*)                                      AS refund_requests
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  WHERE refundRequestDetails_refundRequestId IS NOT NULL
    AND refundRequestDetails_at IS NOT NULL
  GROUP BY istDate
),

days AS (
  SELECT istDate FROM payments
  UNION DISTINCT SELECT istDate FROM deposits
  UNION DISTINCT SELECT istDate FROM sold
  UNION DISTINCT SELECT istDate FROM expired
  UNION DISTINCT SELECT istDate FROM refunds
)

SELECT
  d.istDate,
  IFNULL(p.lead_revenue, 0)          AS lead_revenue,
  IFNULL(p.lead_purchases, 0)        AS lead_purchases,
  IFNULL(p.lead_paying_drivers, 0)   AS lead_paying_drivers,
  IFNULL(p.lead_rev_one_way, 0)      AS lead_rev_one_way,
  IFNULL(p.lead_rev_round_trip, 0)   AS lead_rev_round_trip,
  IFNULL(p.lead_rev_other, 0)        AS lead_rev_other,
  IFNULL(dep.lead_new_deposits, 0)   AS lead_new_deposits,
  IFNULL(s.leads_sold, 0)            AS leads_sold,
  IFNULL(s.leads_sold_value, 0)      AS leads_sold_value,
  s.median_hours_to_sell             AS median_hours_to_sell,
  IFNULL(e.leads_expired, 0)         AS leads_expired,
  IFNULL(r.refund_requests, 0)       AS refund_requests
FROM days d
LEFT JOIN payments p  ON d.istDate = p.istDate
LEFT JOIN deposits dep ON d.istDate = dep.istDate
LEFT JOIN sold s      ON d.istDate = s.istDate
LEFT JOIN expired e   ON d.istDate = e.istDate
LEFT JOIN refunds r   ON d.istDate = r.istDate
ORDER BY d.istDate;
