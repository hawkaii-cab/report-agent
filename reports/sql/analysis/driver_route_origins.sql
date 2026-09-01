-- Route ORIGINS: every place a driver posts a route FROM, one row per pickup city, ranked by how
-- many distinct drivers post from it. This is the seed list for the app's route pickup picker /
-- "find routes near me" list. Exported by:
--
--   node reports/sql/analysis/export-csv.js driver_route_origins      -> out/driver_route_origins.csv
--
-- Ad-hoc analysis, so a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips analysis/.
--
-- SOURCE: production.driverRoutes — the raw event log, 875,726 rows over 429,619 routeIds with
-- operationType create/created/update/delete. It is used here (not the derived tables) because the
-- origin has to be a real place with a state attached:
--   ⚠ businessDataset.DriverRoutes stores the route as one "From_To" STRING per slot with no state
--     and no timestamp, so it cannot answer "how fresh is this origin".
--   ⚠ businessDataset.DriverRoutesCurrent never processes deletes — 177,129 of its 406,646 routeIds
--     are routes production has already removed, which would inflate every origin's driver count.
--
-- LIVE ROUTES: a routeId is dropped if it has ANY delete row (a delete is terminal — the id is never
-- re-created), then the newest surviving row per routeId is kept, then active = true. lastUpdatedAt
-- is a DATE, so same-day rows tie; excluding on "any delete row" rather than "latest op is delete"
-- makes that tie irrelevant. 230,541 live routes / 80,107 drivers as of 2026-09-01.
--
-- ⚠ City text is RAW USER INPUT and is NOT canonicalised. Rows are grouped case-insensitively on the
-- trimmed city, and display_city is the spelling the most rows actually use — but 'Gurgaon' and
-- 'Gurugram' stay separate entries, 'Delhi' and 'New Delhi' stay separate, some values are
-- Devanagari ('दिल्ली', 81 routes) and some are localities rather than cities ('Noida Sector 62').
-- Canonicalise downstream if the app needs one entry per place.
--
-- pickup_state is the state that co-occurs most with the city, not a lookup: the same city name is
-- filed under several states by different drivers (Chandigarh appears under both Chandigarh and
-- Rajasthan), so treat it as the majority label, not ground truth.
WITH deleted AS (
  SELECT DISTINCT routeId
  FROM `bwi-cabswalle.production.driverRoutes`
  WHERE operationType = 'delete'
),
live AS (
  SELECT *
  FROM `bwi-cabswalle.production.driverRoutes` r
  WHERE r.routeId NOT IN (SELECT routeId FROM deleted)
    AND r.pickupCity IS NOT NULL
    AND TRIM(r.pickupCity) != ''
  QUALIFY ROW_NUMBER() OVER (PARTITION BY routeId ORDER BY lastUpdatedAt DESC, createdAt DESC) = 1
),
active_routes AS (
  SELECT
    LOWER(TRIM(pickupCity)) AS city_key,
    TRIM(pickupCity)        AS city_raw,
    NULLIF(TRIM(pickupState), '') AS state_raw,
    NULLIF(TRIM(dropCity), '')    AS drop_city,
    driverId,
    createdAt,
    lastUpdatedAt
  FROM live
  WHERE active
),
agg AS (
  SELECT
    city_key,
    -- The spelling most rows use, so the export shows 'Delhi' rather than the lowercased key.
    APPROX_TOP_COUNT(city_raw, 1)[OFFSET(0)].value  AS display_city,
    APPROX_TOP_COUNT(state_raw, 1)[OFFSET(0)].value AS pickup_state,
    COUNT(DISTINCT driverId)  AS drivers,
    COUNT(*)                  AS routes,
    COUNT(DISTINCT drop_city) AS destinations,
    -- Freshness: an origin whose routes were all last touched a year ago is dead weight in a picker.
    COUNTIF(lastUpdatedAt >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)) AS routes_updated_30d,
    COUNT(DISTINCT IF(lastUpdatedAt >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 90 DAY),
                      driverId, NULL))                                                AS drivers_active_90d,
    MIN(createdAt)      AS first_route_created,
    MAX(lastUpdatedAt)  AS last_route_updated
  FROM active_routes
  GROUP BY city_key
),
-- Top 5 destinations per origin, so the picker can suggest a whole route once an origin is chosen.
dests AS (
  SELECT
    city_key,
    STRING_AGG(CONCAT(drop_display, ' (', CAST(routes AS STRING), ')'), ' | '
               ORDER BY routes DESC, drop_key) AS top_destinations
  FROM (
    -- Grouped on the LOWERCASED drop city, exactly like the origin side. Grouping on the raw text
    -- instead splits one destination in two and burns a slot ('Pune (4027) | pune (883)').
    SELECT
      city_key,
      LOWER(drop_city) AS drop_key,
      APPROX_TOP_COUNT(drop_city, 1)[OFFSET(0)].value AS drop_display,
      COUNT(*) AS routes
    FROM active_routes
    WHERE drop_city IS NOT NULL
    GROUP BY city_key, drop_key
    QUALIFY ROW_NUMBER() OVER (PARTITION BY city_key ORDER BY COUNT(*) DESC, drop_key) <= 5
  )
  GROUP BY city_key
)
SELECT
  ROW_NUMBER() OVER (ORDER BY a.drivers DESC, a.routes DESC, a.city_key) AS rank,
  a.display_city,
  a.pickup_state,
  a.drivers,
  a.routes,
  a.destinations,
  a.drivers_active_90d,
  a.routes_updated_30d,
  -- Cumulative share of all posting drivers, so a cutoff for the app's list can be read straight off
  -- the file ("the first N origins cover X% of drivers"). Denominator is the sum of per-origin driver
  -- counts, not distinct drivers overall — a driver posting from two cities counts in both.
  ROUND(100 * SUM(a.drivers) OVER (ORDER BY a.drivers DESC, a.routes DESC, a.city_key)
            / SUM(a.drivers) OVER (), 2) AS cumulative_pct_of_drivers,
  d.top_destinations,
  a.first_route_created,
  a.last_route_updated
FROM agg a
LEFT JOIN dests d USING (city_key)
ORDER BY rank;
