-- Ad-hoc: which pickup→drop routes do lead buyers actually buy, and do those routes
-- match the routes the driver has declared in their own profile?
--
-- NOT a reporting view — nothing here is CREATE OR REPLACE VIEW, so applyViews() in
-- reports/run.js ignores this folder. Run it with reports/sql/analysis/export-csv.js.
--
-- Sources:
--   businessDataset.LeadPayments        — the purchase; carries the trip's pickup/drop
--                                         cities inline (tripDetails_customer_*City), so no
--                                         join to production.trips is needed.
--   businessDataset.DriverRoutesCurrent — the driver's own declared routes.
--
-- ⚠ "Top 5" caveat: DriverRoutesCurrent has NO volume, rank or trip-count column, so there
-- is no true "most travelled route" fact in the warehouse. top5_declared_routes below is
-- the 5 most recently updated declared routes (lastUpdatedAt DESC) — a recency proxy for
-- preference, not a frequency ranking. Read the match flags, not the ordering.
--
-- A lead is counted on its PAYMENT day here (buy_date), not the trip's creation day —
-- the event-day convention, same as the leads_sold / lead_revenue charts. See the
-- FUNNEL COHORT NOTE at the top of reports/lead-model.js.

WITH buys AS (
  SELECT
    driverDetails_id                                 AS driver_id,
    ANY_VALUE(driverDetails_name)                    AS driver_name,
    tripDetails_tripId                               AS trip_id,
    LOWER(TRIM(tripDetails_customer_pickupCity))     AS pickup_city,
    LOWER(TRIM(tripDetails_customer_dropCity))       AS drop_city,
    MAX(amount)                                      AS price_inr,
    MAX(DATE(paymentDetails_at,     'Asia/Kolkata')) AS buy_date,
    MAX(DATE(tripDetails_startDate, 'Asia/Kolkata')) AS travel_date
  FROM `bwi-cabswalle.businessDataset.LeadPayments`
  WHERE paymentDetails_status = TRUE          -- paid only; pending/failed rows are not a sale
  GROUP BY driver_id, trip_id, pickup_city, drop_city
),

-- LeadPayments carries no phone number, so it comes from the buyer's advance-deposit row
-- (every lead buyer must hold a deposit to enter the panel).
phones AS (
  SELECT driverDetails_id AS driver_id,
         ANY_VALUE(driverDetails_phoneNo) AS driver_phone
  FROM `bwi-cabswalle.businessDataset.LeadAdvanceDeposit`
  GROUP BY driver_id
),

-- One row per distinct declared city-pair per driver (the raw table repeats pairs across
-- routeIds, which would otherwise inflate declared_routes_total).
declared AS (
  SELECT DISTINCT
    driverId                    AS driver_id,
    LOWER(TRIM(pickupCity))     AS p,
    LOWER(TRIM(dropCity))       AS d
  FROM `bwi-cabswalle.businessDataset.DriverRoutesCurrent`
  WHERE pickupCity IS NOT NULL AND dropCity IS NOT NULL
),

-- The recency-ranked 5, collapsed to one pipe-joined string per driver so the CSV stays
-- one row per purchase. Ranked on the raw table (lastUpdatedAt lives there, not on the
-- de-duped set above).
top5 AS (
  SELECT driver_id, STRING_AGG(route, ' | ' ORDER BY rn) AS top5_declared_routes
  FROM (
    SELECT driverId AS driver_id,
           CONCAT(LOWER(TRIM(pickupCity)), ' -> ', LOWER(TRIM(dropCity))) AS route,
           ROW_NUMBER() OVER (PARTITION BY driverId ORDER BY lastUpdatedAt DESC) AS rn
    FROM `bwi-cabswalle.businessDataset.DriverRoutesCurrent`
    WHERE pickupCity IS NOT NULL AND dropCity IS NOT NULL
  )
  WHERE rn <= 5
  GROUP BY driver_id
)

SELECT
  CAST(b.buy_date AS STRING)                          AS buy_date,
  b.driver_name,
  b.driver_id,
  IFNULL(ph.driver_phone, '')                         AS driver_phone,
  b.trip_id,
  b.pickup_city,
  b.drop_city,
  CONCAT(b.pickup_city, ' -> ', b.drop_city)          AS lead_route,
  b.price_inr,
  CAST(b.travel_date AS STRING)                       AS travel_date,
  DATE_DIFF(b.travel_date, b.buy_date, DAY)           AS days_bought_before_travel,
  (SELECT COUNT(*) FROM declared r WHERE r.driver_id = b.driver_id) AS declared_routes_total,

  -- The three match tests, loosest last. exact_route_match is against ALL declared routes,
  -- not just the top 5 — the strictest honest read of "did they buy their own route".
  EXISTS(SELECT 1 FROM declared r
         WHERE r.driver_id = b.driver_id AND r.p = b.pickup_city AND r.d = b.drop_city)
    AS exact_route_match,
  EXISTS(SELECT 1 FROM declared r
         WHERE r.driver_id = b.driver_id AND b.pickup_city IN (r.p, r.d))
    AS pickup_city_in_declared,
  EXISTS(SELECT 1 FROM declared r
         WHERE r.driver_id = b.driver_id AND b.drop_city IN (r.p, r.d))
    AS drop_city_in_declared,

  IFNULL(t.top5_declared_routes, '(none declared)')   AS top5_declared_routes
FROM buys b
LEFT JOIN top5 t USING (driver_id)
LEFT JOIN phones ph USING (driver_id)
ORDER BY b.driver_name, b.buy_date, b.pickup_city;
