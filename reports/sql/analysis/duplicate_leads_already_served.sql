-- Leads still in the pool whose customer was ALREADY SERVED on the same route.
--
-- The loss scenario: a customer creates two trips for the same journey. One gets a number
-- exchange (booked), the other goes uncalled, is converted to a lead and sold — the buyer
-- rings a customer who has already booked with someone else.
--
-- One row per lead (566 for 2026-08-11 → 2026-09-08). "Sibling" = another trip by the SAME
-- customerId on the SAME pickup→drop city pair that carries numberExchangedCount > 0; where
-- a customer has several, the EARLIEST-served one is reported.
--
-- servedAt = the real number-exchange moment from production.realTimeCall
-- (mobile_number_exchanged = TRUE), falling back to the sibling trip's creation time when no
-- call row exists.
--
-- Window is fixed to the lead panel's live period on purpose — pre-2026-08-11 lead data was
-- deleted at source and cannot be reconstructed.
WITH base AS (
  SELECT
    tripId, customerId, customerPhoneNo, processType, status,
    IFNULL(numberExchangedCount, 0)            AS nx,
    customerPickupCity, customerDropCity,
    CONCAT(LOWER(TRIM(customerPickupCity)), ' > ', LOWER(TRIM(customerDropCity))) AS route,
    createdAtTimestamp                         AS createdTs,
    DATE(startDate, 'Asia/Kolkata')            AS travelDate,
    leadPrice, leadPriceUpdatedAt,
    IFNULL(callMetaTriggerCallCount, 0)        AS triggerCalls,
    IFNULL(callMetaConnectedCallCount, 0)      AS connectedCalls,
    IFNULL(quotationsAcceptedCount, 0)         AS quotationsAccepted
  FROM `bwi-cabswalle.production.trips`
  WHERE DATE(createdAtTimestamp, 'Asia/Kolkata') BETWEEN '2026-08-11' AND '2026-09-08'
),
nxt AS (
  SELECT tripId, MIN(updatedAt) AS exchangedAt
  FROM `bwi-cabswalle.production.realTimeCall`
  WHERE mobile_number_exchanged
  GROUP BY tripId
),
paid AS (
  SELECT tripDetails_tripId AS tripId, MIN(paymentDetails_at) AS boughtAt,
         ANY_VALUE(driverDetails_name) AS buyerName, MIN(amount) AS amountPaid
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status
  GROUP BY tripId
),
-- Every already-served trip, with the moment it was served.
served AS (
  SELECT b.tripId, b.customerId, b.route, b.travelDate, b.createdTs,
         IFNULL(n.exchangedAt, b.createdTs) AS servedAt
  FROM base b LEFT JOIN nxt n ON n.tripId = b.tripId
  WHERE b.nx > 0
),
leads AS (SELECT * FROM base WHERE processType = 'lead')
SELECT
  l.tripId                                              AS lead_tripId,
  l.customerId,
  l.customerPhoneNo,
  l.customerPickupCity                                  AS pickup_city,
  l.customerDropCity                                    AS drop_city,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', l.createdTs, 'Asia/Kolkata')          AS lead_created_ist,
  CAST(l.travelDate AS STRING)                          AS travel_date,
  l.leadPrice                                           AS lead_price,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', l.leadPriceUpdatedAt, 'Asia/Kolkata') AS listed_ist,
  l.status                                              AS trip_status,
  IF(p.tripId IS NULL, 'NO', 'YES')                     AS sold,
  p.buyerName                                           AS buyer_name,
  p.amountPaid                                          AS amount_paid,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', p.boughtAt, 'Asia/Kolkata')           AS bought_ist,
  l.triggerCalls                                        AS lead_trigger_calls,
  l.connectedCalls                                      AS lead_connected_calls,
  l.quotationsAccepted                                  AS lead_quotations_accepted,
  l.nx                                                  AS lead_number_exchanged_count,
  s.n_siblings                                          AS exchanged_siblings,
  s.siblingTripId                                       AS sibling_tripId,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', s.siblingCreatedTs, 'Asia/Kolkata')   AS sibling_created_ist,
  CAST(s.siblingTravelDate AS STRING)                   AS sibling_travel_date,
  FORMAT_TIMESTAMP('%Y-%m-%d %H:%M', s.servedAt, 'Asia/Kolkata')           AS sibling_served_ist,
  IF(s.siblingTravelDate = l.travelDate, 'YES', 'NO')   AS same_travel_date,
  CASE WHEN p.boughtAt IS NULL THEN 'n/a (unsold)'
       WHEN s.servedAt < p.boughtAt THEN 'YES'
       ELSE 'NO' END                                    AS served_before_purchase
FROM leads l
JOIN (
  SELECT
    l2.tripId,
    COUNT(*)                                                    AS n_siblings,
    ARRAY_AGG(sv.tripId       ORDER BY sv.servedAt LIMIT 1)[OFFSET(0)] AS siblingTripId,
    ARRAY_AGG(sv.createdTs    ORDER BY sv.servedAt LIMIT 1)[OFFSET(0)] AS siblingCreatedTs,
    ARRAY_AGG(sv.travelDate   ORDER BY sv.servedAt LIMIT 1)[OFFSET(0)] AS siblingTravelDate,
    MIN(sv.servedAt)                                            AS servedAt
  FROM leads l2
  JOIN served sv
    ON sv.customerId = l2.customerId AND sv.route = l2.route AND sv.tripId != l2.tripId
  GROUP BY l2.tripId
) s ON s.tripId = l.tripId
LEFT JOIN paid p ON p.tripId = l.tripId
ORDER BY sold DESC, l.createdTs DESC
