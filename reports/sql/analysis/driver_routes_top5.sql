-- Per-driver route demand: the top 5 B2C routes and the top 5 B2B notification cities, one row per
-- driver. Consumed by service/driver-routes-sheet.js (npm run sheet:driver-routes).
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips this
-- analysis/ folder.
--
-- TWO DEMAND SIGNALS, both from businessDataset, both already ONE ROW PER DRIVER:
--
--   B2C  businessDataset.DriverRoutes                the routes drivers demand for B2C trips.
--        preferedCity        the driver's B2C preferred city — a single city, not a route
--        route1 .. route10   the driver's routes, stored "From_To" (e.g. "Bhiwani_Chandigarh")
--        137,383 drivers.
--
--   B2B  businessDataset.DriverNotificationCities    the cities a driver asks to be notified about.
--        city1 .. city5. 385,563 drivers.
--        ⚠ These are single CITIES, not from->to routes — there is no direction to report.
--
-- ⚠ NO ORDERING DECISION IS MADE HERE, AND NONE SHOULD BE. Both tables already hold the driver's
-- current top five in column order: businessDataset.DriverRoutes keeps route1..route10 sorted with
-- the most recent first, and DriverNotificationCities does the same for city1..city5. This export
-- reads route1..route5 / city1..city5 verbatim. There is no createdAt to sort on and no tie-break to
-- make — column position IS the rank the app assigned.
--
-- ⚠ DELIBERATELY NOT production.driverRoutes. businessDataset.DriverRoutes is derived from it and is
-- the sorted, one-row-per-driver form; the production table is a raw EVENT LOG (875,726 rows over
-- 429,619 routeIds, operationType create/created/update/delete) that has to be deduped per routeId
-- and filtered for deletes before it means anything. An earlier version of this export read the
-- production table directly; it is kept out of here on purpose. Do not "fix" this back.
--
-- ⚠ businessDataset.DriverRoutesCurrent is also NOT used: despite the name it never processes
-- deletes, so 177,129 of its 406,646 routeIds are routes production has already removed.
--
-- ⚠ Route/city text is RAW USER INPUT and is NOT canonicalised — 'Delhi' / 'New Delhi' / 'delhi' stay
-- distinct, and some values are Devanagari ("दिल्लीएयरपोर्ट_चंडीगढ़"). A few are not places at all:
-- one driver has an Instagram URL in route1. The notification cities are mostly clean — of 1,797,995
-- non-empty cells only 1,206 contain a digit and 148 are pure pincodes.
--
-- POPULATION: every driver appearing in EITHER table — 390,176. A driver with only one side gets a
-- row with the other side blank.
WITH b2c AS (
  SELECT
    driverId,
    NULLIF(TRIM(preferedCity), '') AS prefered_city,
    -- Anchored at the start so ONLY the first underscore becomes the arrow; a plain REPLACE would
    -- also split a drop side that contains one (e.g. "Delhi_Yamunanagar, Chandigarh"). Verified
    -- across all 545,953 non-empty route1..route5 cells: 545,945 hold exactly one underscore, 8 hold
    -- more, and none hold zero.
    REGEXP_REPLACE(NULLIF(TRIM(route1), ''), r'^([^_]*)_', r'\1 -> ') AS b2c_route_1,
    REGEXP_REPLACE(NULLIF(TRIM(route2), ''), r'^([^_]*)_', r'\1 -> ') AS b2c_route_2,
    REGEXP_REPLACE(NULLIF(TRIM(route3), ''), r'^([^_]*)_', r'\1 -> ') AS b2c_route_3,
    REGEXP_REPLACE(NULLIF(TRIM(route4), ''), r'^([^_]*)_', r'\1 -> ') AS b2c_route_4,
    REGEXP_REPLACE(NULLIF(TRIM(route5), ''), r'^([^_]*)_', r'\1 -> ') AS b2c_route_5,
    -- How many of the ten slots the driver actually fills, so a row showing five routes can be told
    -- apart from one that simply ran out at three.
    (SELECT COUNT(*) FROM UNNEST([route1, route2, route3, route4, route5,
                                  route6, route7, route8, route9, route10]) r
      WHERE r IS NOT NULL AND TRIM(r) != '')                          AS b2c_routes_total
  FROM `bwi-cabswalle.businessDataset.DriverRoutes`
  -- Both source tables hold one row per driver today; the QUALIFY guards only ensure a future
  -- duplicate could never fan the join out.
  QUALIFY ROW_NUMBER() OVER (PARTITION BY driverId ORDER BY driverId) = 1
),
b2b AS (
  SELECT
    driverId,
    NULLIF(TRIM(city1), '') AS b2b_city_1,
    NULLIF(TRIM(city2), '') AS b2b_city_2,
    NULLIF(TRIM(city3), '') AS b2b_city_3,
    NULLIF(TRIM(city4), '') AS b2b_city_4,
    NULLIF(TRIM(city5), '') AS b2b_city_5
  FROM `bwi-cabswalle.businessDataset.DriverNotificationCities`
  QUALIFY ROW_NUMBER() OVER (PARTITION BY driverId ORDER BY driverId) = 1
),
drivers AS (
  SELECT driverId FROM b2c
  UNION DISTINCT
  SELECT driverId FROM b2b
)
SELECT
  d.driverId                     AS driver_id,
  c.prefered_city                AS b2c_preferred_city,
  c.b2c_route_1                  AS b2c_route_1,
  c.b2c_route_2                  AS b2c_route_2,
  c.b2c_route_3                  AS b2c_route_3,
  c.b2c_route_4                  AS b2c_route_4,
  c.b2c_route_5                  AS b2c_route_5,
  b.b2b_city_1                   AS b2b_city_1,
  b.b2b_city_2                   AS b2b_city_2,
  b.b2b_city_3                   AS b2b_city_3,
  b.b2b_city_4                   AS b2b_city_4,
  b.b2b_city_5                   AS b2b_city_5,
  IFNULL(c.b2c_routes_total, 0)  AS b2c_routes_total
FROM drivers d
LEFT JOIN b2c c ON c.driverId = d.driverId
LEFT JOIN b2b b ON b.driverId = d.driverId
ORDER BY b2c_routes_total DESC, driver_id;
