-- Report: driver_growth — weekly driver growth accounting, one row per IST week (Mon–Sun).
-- Splits each week's active drivers into retained / new / resurrected and counts the drivers
-- who were active the week before but not this week (churned). BUSINESS_REPORT_LOGIC.md §41.
--
-- ACTIVE = a deliberate action by the driver in that IST week:
--   app screen events (time + count), newFlowUsage, and calls (realTimeCall either
--   direction, B2bCalls sender, B2cCalls driver).
-- ⚠ production.driverLocation is EXCLUDED on purpose — a location ping is background GPS
-- from an installed app and fires with no human involved (see service/campaign-sheet.js).
-- drivers.lastAccess is also excluded: it is a single moving-max field, not a per-week fact.
--
-- ⚠ "New" is judged against the driver's FULL activity history (first week ever active), not a
-- short lookback — so a driver returning after months away is resurrected, never new.
--
-- This view returns every week including the running one. reports/driver-growth.js picks the
-- 10 weeks the report shows: it skips the running week, hides the 2 most recent complete weeks,
-- and the 3 weeks before the shown window only serve as history.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_driver_growth_weekly` AS
WITH d AS (
  SELECT driverId FROM `bwi-cabswalle.production.drivers` WHERE driverId IS NOT NULL
),
raw AS (
  SELECT driverId AS id, DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), WEEK(MONDAY)) AS w
    FROM `bwi-cabswalle.production.driverAppScreenTimeEvents`  WHERE driverId IS NOT NULL
  UNION ALL SELECT driverId, DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), WEEK(MONDAY))
    FROM `bwi-cabswalle.production.driverAppScreenCountEvents` WHERE driverId IS NOT NULL
  UNION ALL SELECT driverId, DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), WEEK(MONDAY))
    FROM `bwi-cabswalle.production.newFlowUsage`               WHERE driverId IS NOT NULL
  UNION ALL SELECT senderId,   DATE_TRUNC(createdAt, WEEK(MONDAY))
    FROM `bwi-cabswalle.production.realTimeCall`               WHERE senderId   IS NOT NULL
  UNION ALL SELECT receiverId, DATE_TRUNC(createdAt, WEEK(MONDAY))
    FROM `bwi-cabswalle.production.realTimeCall`               WHERE receiverId IS NOT NULL
  UNION ALL SELECT senderId,   DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), WEEK(MONDAY))
    FROM `bwi-cabswalle.businessDataset.B2bCalls`              WHERE senderId   IS NOT NULL
  UNION ALL SELECT driverId,   DATE_TRUNC(createdAt, WEEK(MONDAY))
    FROM `bwi-cabswalle.businessDataset.B2cCalls`              WHERE driverId   IS NOT NULL
),
-- The JOIN to `d` keeps only ids that are really drivers: realTimeCall's sender/receiver
-- can be a customer, so an unfiltered union would count the other side of the call.
act AS (
  SELECT DISTINCT r.id AS driverId, r.w
  FROM raw r JOIN d ON d.driverId = r.id
),
first_seen AS (
  SELECT driverId, MIN(w) AS first_week FROM act GROUP BY driverId
),
-- One row per (driver, week) for every week the driver was active in OR was active in the
-- week before — the second arm is what makes churn visible in the week it happened.
panel AS (
  SELECT w, driverId, LOGICAL_OR(cur) AS cur, LOGICAL_OR(prv) AS prv FROM (
    SELECT w, driverId, TRUE AS cur, FALSE AS prv FROM act
    UNION ALL
    SELECT DATE_ADD(w, INTERVAL 1 WEEK), driverId, FALSE, TRUE FROM act
  ) GROUP BY w, driverId
),
-- The prior-week arm projects one week past the data, where every driver reads as churned.
bound AS (SELECT MAX(w) AS last_w FROM act),
classed AS (
  SELECT p.w, p.driverId,
    CASE
      WHEN NOT p.cur              THEN 'churned'
      WHEN p.prv                  THEN 'retained'
      WHEN f.first_week = p.w     THEN 'new'
      ELSE                             'resurrected'
    END AS bucket
  FROM panel p JOIN first_seen f ON f.driverId = p.driverId
  CROSS JOIN bound b
  WHERE p.w <= b.last_w
)
SELECT
  w AS week_start,
  COUNTIF(bucket != 'churned')    AS active,
  COUNTIF(bucket = 'retained')    AS retained,
  COUNTIF(bucket = 'new')         AS new_active,
  COUNTIF(bucket = 'resurrected') AS resurrected,
  COUNTIF(bucket = 'churned')     AS churned,
  -- (new + resurrected) / churned — above 1 the active base grew that week, below 1 it shrank
  SAFE_DIVIDE(COUNTIF(bucket IN ('new', 'resurrected')), COUNTIF(bucket = 'churned')) AS quick_ratio
FROM classed
GROUP BY w
