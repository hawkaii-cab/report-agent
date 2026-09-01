-- Driver MAU growth accounting — one row per IST month, decomposing monthly active
-- drivers into new / retained / resurrected and the churn that left.
--
--   node reports/sql/analysis/export-csv.js driver_mau_growth_accounting
--
-- ACTIVE = a deliberate action by the driver in that IST month:
--   app screen events (time + count), newFlowUsage, and calls (realTimeCall either
--   direction, B2bCalls sender, B2cCalls driver).
-- ⚠ production.driverLocation is EXCLUDED on purpose — a location ping is background GPS
-- from an installed app and fires with no human involved (see service/campaign-sheet.js).
-- drivers.lastAccess is also excluded: it is a single moving-max field, not a per-month fact.
--
-- ⚠ COVERAGE: screen events begin 2026-01, B2bCalls begins 2026-02, calls begin 2025-11.
-- Months before 2026-02 are undercounted, so the first trustworthy accounting month is
-- 2026-03 (it is the first whose prior-month baseline has every source switched on).
-- Earlier rows are returned anyway, flagged by `full_coverage`.
WITH d AS (
  SELECT driverId, DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) AS signup_month
  FROM `bwi-cabswalle.production.drivers`
  WHERE driverId IS NOT NULL
),
raw AS (
  SELECT driverId AS id, DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) AS m
    FROM `bwi-cabswalle.production.driverAppScreenTimeEvents`  WHERE driverId IS NOT NULL
  UNION ALL SELECT driverId, DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH)
    FROM `bwi-cabswalle.production.driverAppScreenCountEvents` WHERE driverId IS NOT NULL
  UNION ALL SELECT driverId, DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH)
    FROM `bwi-cabswalle.production.newFlowUsage`               WHERE driverId IS NOT NULL
  UNION ALL SELECT senderId,   DATE_TRUNC(createdAt, MONTH)
    FROM `bwi-cabswalle.production.realTimeCall`               WHERE senderId   IS NOT NULL
  UNION ALL SELECT receiverId, DATE_TRUNC(createdAt, MONTH)
    FROM `bwi-cabswalle.production.realTimeCall`               WHERE receiverId IS NOT NULL
  UNION ALL SELECT senderId,   DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH)
    FROM `bwi-cabswalle.businessDataset.B2bCalls`              WHERE senderId   IS NOT NULL
  UNION ALL SELECT driverId,   DATE_TRUNC(createdAt, MONTH)
    FROM `bwi-cabswalle.businessDataset.B2cCalls`              WHERE driverId   IS NOT NULL
),
-- The JOIN to `d` keeps only ids that are really drivers: realTimeCall's sender/receiver
-- can be a customer, so an unfiltered union would count the other side of the call.
act AS (
  SELECT DISTINCT r.id AS driverId, r.m
  FROM raw r JOIN d ON d.driverId = r.id
),
first_seen AS (
  SELECT driverId, MIN(m) AS first_month FROM act GROUP BY driverId
),
-- One row per (driver, month) for every month the driver was active in OR was active in the
-- month before — the second arm is what makes churn visible in the month it happened.
panel AS (
  SELECT m, driverId, LOGICAL_OR(cur) AS cur, LOGICAL_OR(prv) AS prv FROM (
    SELECT m, driverId, TRUE AS cur, FALSE AS prv FROM act
    UNION ALL
    SELECT DATE_ADD(m, INTERVAL 1 MONTH), driverId, FALSE, TRUE FROM act
  ) GROUP BY m, driverId
),
-- The panel's prior-month arm projects one month past the data, where every driver reads as
-- churned. `bound` clips it back to the last month that actually has activity.
bound AS (SELECT MAX(m) AS last_m FROM act),
classed AS (
  SELECT p.m, p.driverId,
    CASE
      WHEN NOT p.cur                       THEN 'churned'
      WHEN p.prv                           THEN 'retained'
      WHEN f.first_month = p.m             THEN 'new'
      ELSE                                      'resurrected'
    END AS bucket
  FROM panel p JOIN first_seen f ON f.driverId = p.driverId
  CROSS JOIN bound b
  WHERE p.m <= b.last_m
)
SELECT
  m AS month,
  COUNTIF(bucket = 'retained')    AS retained,
  COUNTIF(bucket = 'new')         AS new_active,
  COUNTIF(bucket = 'resurrected') AS resurrected,
  COUNTIF(bucket = 'churned')     AS churned,
  COUNTIF(bucket != 'churned')    AS mau,
  COUNTIF(bucket IN ('retained', 'churned')) AS prior_mau,
  ROUND(SAFE_DIVIDE(COUNTIF(bucket = 'retained'),
                    COUNTIF(bucket IN ('retained', 'churned'))), 4) AS retention_rate,
  ROUND(SAFE_DIVIDE(COUNTIF(bucket IN ('new', 'resurrected')),
                    COUNTIF(bucket = 'churned')), 3) AS quick_ratio,
  m >= '2026-03-01' AS full_coverage
FROM classed
GROUP BY m
HAVING mau > 0 OR churned > 0
ORDER BY m
