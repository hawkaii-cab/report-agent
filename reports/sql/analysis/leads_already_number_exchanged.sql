-- Leads sitting in the pool whose OWN trip already carries a number exchange.
--
-- Distinct from duplicate_leads_already_served.sql: there the customer was served on a
-- DIFFERENT trip for the same route; here the number was exchanged on THIS very trip and it
-- is still listed as a lead. Either way the customer already has a driver's number.
--
-- The lead model defines a "wasted" trip as numberExchangedCount = 0, so by its own rule
-- these should never have entered the panel.
--
-- Window fixed to the panel's live period (pre-2026-08-11 lead data was deleted at source).
WITH paid AS (
  SELECT tripDetails_tripId AS tripId, MIN(paymentDetails_at) AS boughtAt,
         ANY_VALUE(driverDetails_name) AS buyerName, MIN(amount) AS amountPaid
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status
  GROUP BY tripId
),
nxt AS (
  SELECT tripId, MIN(updatedAt) AS exchangedAt
  FROM `bwi-cabswalle.production.realTimeCall`
  WHERE mobile_number_exchanged
  GROUP BY tripId
)
SELECT
  t.tripId                                              AS lead_tripId,
  t.customerId,
  t.customerPhoneNo,
  t.customerPickupCity                                  AS pickup_city,
  t.customerDropCity                                    AS drop_city,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', t.createdAtTimestamp, 'Asia/Kolkata')  AS lead_created_ist,
  CAST(DATE(t.startDate, 'Asia/Kolkata') AS STRING)     AS travel_date,
  t.leadPrice                                           AS lead_price,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', t.leadPriceUpdatedAt, 'Asia/Kolkata')  AS listed_ist,
  t.status                                              AS trip_status,
  t.numberExchangedCount                                AS number_exchanged_count,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', n.exchangedAt, 'Asia/Kolkata')         AS number_exchanged_ist,
  IF(p.tripId IS NULL, 'NO', 'YES')                     AS sold,
  p.buyerName                                           AS buyer_name,
  p.amountPaid                                          AS amount_paid,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', p.boughtAt, 'Asia/Kolkata')            AS bought_ist,
  CASE WHEN p.boughtAt IS NULL THEN 'n/a (unsold)'
       WHEN n.exchangedAt IS NULL THEN 'unknown (no call row)'
       WHEN n.exchangedAt < p.boughtAt THEN 'YES'
       ELSE 'NO' END                                    AS exchanged_before_purchase,
  IFNULL(t.callMetaTriggerCallCount, 0)                 AS trigger_calls,
  IFNULL(t.callMetaConnectedCallCount, 0)               AS connected_calls,
  IFNULL(t.quotationsAcceptedCount, 0)                  AS quotations_accepted
FROM `bwi-cabswalle.production.trips` t
LEFT JOIN paid p ON p.tripId = t.tripId
LEFT JOIN nxt  n ON n.tripId = t.tripId
WHERE t.processType = 'lead'
  AND IFNULL(t.numberExchangedCount, 0) > 0
  AND DATE(t.createdAtTimestamp, 'Asia/Kolkata') BETWEEN '2026-08-11' AND '2026-09-08'
ORDER BY sold DESC, t.createdAtTimestamp DESC
