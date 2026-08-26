-- Row-level B2C call export: one row per call, for the trip-creation month bounded by @from / @to.
-- Consumed by service/b2c-calls-sheet.js (npm run sheet:b2c-calls) — one Google Sheet per month.
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips this
-- analysis/ folder.
--
-- THREE TABLES, because no single one carries everything asked for:
--   businessDataset.B2cCalls        the B2C call itself — callId, driverId, customerId, transcript.
--                                   403,335 rows, 2025-11-26 .. 2026-08-25. It has NO tripId.
--   production.realTimeCall         the only bridge from callId -> tripId. Joins 100% of B2cCalls
--                                   rows on callId; 393,873 of them (97.7%) come back with a tripId.
--   production.trips                the trip's own creation date.
--
-- ⚠ ROWS WITHOUT A RESOLVABLE TRIP ARE DROPPED, by request, and there are two distinct causes:
--     9,462 calls (2.3%)  whose callId exists in realTimeCall but carries no tripId at all
--     1,137 calls         whose tripId is not present in production.trips, so it has no created date
--   403,335 - 9,462 - 1,137 = 392,736 exported. Row counts therefore do NOT tie to B2cCalls; that is
--   intended. Switch the inner JOINs to LEFT JOINs to keep them with blank cells instead.
--
-- ⚠ BUCKETED ON THE TRIP'S CREATION DATE, not the call date. A June call on a May trip lands in the
--   MAY sheet. Both dates are exported so either view is available, but the monthly split follows
--   the trip. This is why a trip with no createdAt cannot be placed and is dropped.
--
-- ⚠ B2cCalls has 1,270 duplicate callIds (403,335 rows over 402,065 distinct ids). The QUALIFY below
--   keeps one row per callId so a call cannot be double-counted.
--
-- ⚠ TRANSCRIPT is a JSON-typed column holding a PLAIN STRING, not an object or array (verified: zero
--   rows are JSON arrays). JSON_VALUE unwraps it to the raw conversation text — "ड्राइवर: ..." /
--   "कस्टमर: ..." lines separated by newlines, mostly Hindi in Devanagari. Using TO_JSON_STRING
--   instead would leave the surrounding quotes and turn every newline into a literal \n.
--   Lengths: p50 339 chars, p99 4,871, max 76,707. A Google Sheets cell caps at 50,000 characters, so
--   the 8 transcripts above that are truncated by the export script (service/b2c-calls-sheet.js),
--   not here — the raw value stays intact for any other consumer of this query.
--   22,675 B2cCalls rows have no transcript at all; those cells are simply blank.
WITH calls AS (
  SELECT callId, driverId, customerId, createdAt AS call_date, transcript
  FROM `bwi-cabswalle.businessDataset.B2cCalls`
  QUALIFY ROW_NUMBER() OVER (PARTITION BY callId ORDER BY createdAt) = 1
),
rtc AS (
  -- One tripId per callId. A callId can appear on several realTimeCall event rows; ANY_VALUE is safe
  -- because the tripId is the same across them, and the GROUP BY guarantees the join cannot fan out.
  SELECT callId, ANY_VALUE(tripId) AS tripId
  FROM `bwi-cabswalle.production.realTimeCall`
  WHERE tripId IS NOT NULL AND tripId != ''
  GROUP BY callId
)
SELECT
  c.callId                                                     AS call_id,
  r.tripId                                                     AS trip_id,
  c.driverId                                                   AS driver_id,
  c.customerId                                                 AS customer_id,
  c.call_date                                                  AS call_date,
  IFNULL(DATE(t.createdAtTimestamp, 'Asia/Kolkata'), t.createdAt) AS trip_created_date,
  JSON_VALUE(c.transcript)                                     AS transcript
FROM calls c
JOIN rtc r ON r.callId = c.callId
JOIN `bwi-cabswalle.production.trips` t ON t.tripId = r.tripId
WHERE IFNULL(DATE(t.createdAtTimestamp, 'Asia/Kolkata'), t.createdAt) BETWEEN @from AND @to
ORDER BY trip_created_date, call_date, call_id;
