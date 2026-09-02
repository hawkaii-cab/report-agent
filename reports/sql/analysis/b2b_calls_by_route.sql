-- B2B driver-to-driver calls aggregated by LEAD ROUTE: one row per (from city -> to city).
-- Consumed by service/b2b-routes-sheet.js (npm run sheet:b2b-routes).
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips this
-- analysis/ folder.
--
-- THE QUESTION: which lead routes do drivers actually call on, and how often. A call is recorded
-- against a leadId; the lead carries the route; so calls JOIN leads GROUP BY route.
--
-- ⚠ ROUTES ARE DIRECTIONAL AND ARE NOT FOLDED. Delhi -> Jaipur and Jaipur -> Delhi are two separate
-- rows and are never summed together, which is the whole point of the breakdown — they behave very
-- differently in practice (Delhi -> Chandigarh 29,849 calls vs Chandigarh -> Delhi 14,970).
--
-- ⚠ THERE IS NO CALL STATUS FOR B2B CALLS — connected / missed / triggered cannot be reported here.
-- businessDataset.B2bCalls carries only (createdAt, leadId, senderId, receiverId), and so does its
-- production source production.calls. An exhaustive scan for %callstatus% / %connected% / %missed% /
-- %triggered% columns across the whole warehouse returns only:
--   * production.trips.callMeta* + businessDataset.Trips.*  -> B2C trips, keyed on tripId
--   * production.realTimeCall.callStatus                    -> B2C call log, keyed on tripId
--   * production.driverDailyStats.call_connected/_missed    -> per driver per DAY, and a retired table
-- None is keyed on a B2B leadId, so none can be attributed to a route. `calls` below is therefore
-- every call placed on the lead, with no outcome split. Getting connected/missed per route requires
-- an upstream change: record the call outcome on B2bCalls.
--
-- JOIN CHOICE: businessDataset.Leads, not production.leads. Measured leadId coverage of the
-- 1,629,100 B2bCalls rows:
--   businessDataset.Leads  1,429,488 (87.7%)   5,087,189 leads
--   production.leads         621,380 (38.1%)     327,811 leads
--   either                 1,432,499 (87.9%)   -- production adds only 3,011, not worth the join
-- The 199,612 unmatched calls (12.3%) reference leadIds absent from businessDataset.Leads and are
-- excluded — their route is unknowable. service/b2b-routes-sheet.js reports that number so the
-- shortfall is never silent.
--
-- CITY PARSING: businessDataset.Leads stores pickUpLocation / dropLocation as one string shaped
-- "<place> <state>, <city>, <state>" — e.g. "Indrapuri Patna Bihar, Patna, Bihar". The SECOND
-- comma-separated part is the actual city, which is why the raw first part is not used: it would
-- split Patna into "Indrapuri Patna" and "Patna". 4,740,394 of 5,087,189 rows have the 3-part shape;
-- 303,474 have no comma at all, and for those the whole string IS the city, hence the ARRAY_LENGTH
-- fallback below. Together these resolve a route for 1,429,461 of the 1,429,488 matched calls
-- (99.998%).
-- ⚠ City names are RAW USER INPUT and are NOT canonicalised: 'Delhi' and 'New Delhi' stay distinct
-- rows, as do Gurugram / Noida / Faridabad despite being one travel market, and some rows carry
-- Devanagari or Tamil names that can never match their Latin twins. INITCAP only tidies casing.
--
-- ⚠ businessDataset.Leads holds one row per leadId (5,087,189 rows = 5,087,189 distinct leadId), but
-- the QUALIFY below is kept as a guard so a future duplicate cannot silently multiply call counts.
WITH ld AS (
  SELECT
    leadId,
    INITCAP(LOWER(TRIM(IF(ARRAY_LENGTH(SPLIT(pickUpLocation, ',')) >= 2,
                          SPLIT(pickUpLocation, ',')[SAFE_OFFSET(1)],
                          SPLIT(pickUpLocation, ',')[SAFE_OFFSET(0)])))) AS from_city,
    INITCAP(LOWER(TRIM(IF(ARRAY_LENGTH(SPLIT(dropLocation, ',')) >= 2,
                          SPLIT(dropLocation, ',')[SAFE_OFFSET(1)],
                          SPLIT(dropLocation, ',')[SAFE_OFFSET(0)])))) AS to_city
  FROM `bwi-cabswalle.businessDataset.Leads`
  QUALIFY ROW_NUMBER() OVER (PARTITION BY leadId ORDER BY createdAt) = 1
)
-- `calls` is a straight COUNT(*) of B2bCalls rows on the route — every call placed, NOT distinct
-- leads and NOT distinct drivers. A driver calling the same lead five times counts five.
SELECT
  CONCAT(ld.from_city, ' -> ', ld.to_city)        AS route,
  COUNT(*)                                        AS calls
FROM `bwi-cabswalle.businessDataset.B2bCalls` c
JOIN ld ON ld.leadId = c.leadId
WHERE ld.from_city IS NOT NULL AND ld.from_city != ''
  AND ld.to_city   IS NOT NULL AND ld.to_city   != ''
GROUP BY route
ORDER BY calls DESC, route;
