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
-- succeeded, sold on the day the lead was assigned, and expired on the CUSTOMER'S TRAVEL
-- DATE. (The recovery FUNNEL in reports/lead-model.js buckets by trip createdAt instead —
-- cohort view — so the funnel stages stay subsets of each other.)
--
-- ⚠ `leads_sold` and `leads_expired` are on DIFFERENT date bases by design, so their sum is
-- not a population: sold is bucketed by the day a driver paid, expired by the day the trip
-- was due to travel. A lead bought on the 6th for a trip on the 9th sits in the 6th's sold
-- count and could never appear in any expired bucket.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_lead_model_daily` AS
WITH payments AS (
  SELECT
    DATE(paymentDetails_at, 'Asia/Kolkata') AS istDate,
    SUM(amount)                             AS lead_revenue,
    COUNT(*)                                AS lead_purchases,
    COUNT(DISTINCT driverDetails_id)        AS lead_paying_drivers,
    -- Wallet-funded slice of the same money, for the Wallet section's
    -- `lead_wallet_consumption` card (reports/consumption.js).
    --
    -- Today this equals lead_revenue exactly: every lead purchase is paid from the driver's
    -- wallet (paymentDetails_source = 'wallet', 110 of 110). The filter is written anyway so
    -- the number can never quietly stop meaning "from wallet" — if a gateway-funded purchase
    -- ever appears, this column drops it and lead_revenue does not, which is the whole point
    -- of reporting it separately instead of relabelling lead_revenue.
    --
    -- ⚠ There is NO way to derive this from businessDataset.Wallet. A lead debit lands under
    -- category='others' with a NULL subcategory (all 818 rows), and LeadPayments'
    -- paymentDetails_ledgerId matches neither Wallet.walletTxId nor Wallet.referenceId
    -- (0 of 110, both ways). So `others` wallet debits are a strict SUPERSET of lead spend
    -- (₹1,727 vs ₹1,498 on 2026-08-17) and LeadPayments is the only usable source.
    SUM(IF(paymentDetails_source = 'wallet', amount, 0)) AS lead_wallet_spend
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
    SUM(leadPrice)                         AS leads_sold_value
  FROM `bwi-cabswalle.production.trips`
  WHERE leadAssigned = TRUE AND leadAssignedToAt IS NOT NULL
  GROUP BY istDate
),

-- A lead dies on the TRIP'S TRAVEL DATE, not when leadPriceValidUpto lapses: once the
-- customer's journey is under way nobody will ever buy that lead, whatever the price
-- validity said. So an unsold lead counts as expired on DATE(startDate).
--
-- The bucket therefore mixes leads listed on SEVERAL different days — a lead listed on the
-- 5th for a trip travelling on the 6th expires on the 6th, alongside one listed on the 6th
-- for that same day. On 2026-08-06 that is 20 leads listed on the 5th plus 86 listed on
-- the 6th.
--
-- The travel date must already have passed (`< CURRENT_DATE`): a lead for an upcoming trip
-- has not expired, it is still sellable. That guard also makes past days STABLE — startDate
-- never moves, so re-running an old date returns the same count.
expired AS (
  SELECT
    DATE(startDate, 'Asia/Kolkata') AS istDate,
    COUNT(*)                        AS leads_expired
  FROM `bwi-cabswalle.production.trips`
  WHERE processType = 'lead'
    AND IFNULL(leadAssigned, FALSE) = FALSE
    AND startDate IS NOT NULL
    AND DATE(startDate, 'Asia/Kolkata') < CURRENT_DATE('Asia/Kolkata')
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
  IFNULL(p.lead_wallet_spend, 0)     AS lead_wallet_spend,
  IFNULL(dep.lead_new_deposits, 0)   AS lead_new_deposits,
  IFNULL(s.leads_sold, 0)            AS leads_sold,
  IFNULL(s.leads_sold_value, 0)      AS leads_sold_value,
  IFNULL(e.leads_expired, 0)         AS leads_expired,
  IFNULL(r.refund_requests, 0)       AS refund_requests
FROM days d
LEFT JOIN payments p  ON d.istDate = p.istDate
LEFT JOIN deposits dep ON d.istDate = dep.istDate
LEFT JOIN sold s      ON d.istDate = s.istDate
LEFT JOIN expired e   ON d.istDate = e.istDate
LEFT JOIN refunds r   ON d.istDate = r.istDate
ORDER BY d.istDate;
