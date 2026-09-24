-- One row per PAID membership cycle, with what the driver actually consumed inside it.
-- Consumed by service/subscription-usage-sheet.js (npm run sheet:subscription-usage), tab "Cycles".
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips this
-- analysis/ folder.
--
-- THE QUESTION it answers: which subscribers are NOT consuming the plan they bought, so a shorter
-- (hourly / daily) product can be offered to them without disturbing the drivers who use the plan
-- properly. The segmentation variable is `active_days` — the number of distinct IST days on which
-- the driver placed at least one call inside the cycle — NOT the call count, because a driver who
-- makes 40 calls in one afternoon and vanishes is a day-pass customer, while one who makes 40 calls
-- across 20 days is a monthly customer. Both look identical on call count alone.
--
-- CYCLE SOURCE = DriversMembershipHistory UNION the live row in production.drivers. Neither is
-- sufficient alone and CLAUDE.md documents why: the history table mostly holds ARCHIVED/renewed
-- periods and does not reliably carry a driver's CURRENT membership, while production.drivers holds
-- ONLY the current one. The live row is added only when the history table has no cycle with the same
-- (driverId, startDate), so a renewal that has already been archived is never counted twice.
--
-- ⚠ durationDays IN THE HISTORY TABLE IS UNUSABLE — it is 0 on ~10% of rows (4,663 plusplan, 4,601
-- customoffer, 3,013 quarterly and more), so plan length is always DATE_DIFF(endDate, startDate).
-- Cycles outside 0..400 days are dropped: a handful of trial/corrupt rows carry spans of 280,000+
-- days which would make every utilisation figure meaningless.
--
-- ⚠ TRIALS AND ZERO-AMOUNT CYCLES ARE EXCLUDED (`amount > 0` and plan != 'trial'). 58,791 trial
-- periods exist and none of them is a purchase; including them would halve every rate on this sheet.
--
-- ⚠ CALL HISTORY DOES NOT REACH BACK AS FAR AS MEMBERSHIP HISTORY. Coverage floors:
--     businessDataset.B2cCalls       from 2025-11-26
--     businessDataset.B2bCalls       from 2026-02-21   <- the binding constraint
--     businessDataset.TripsConfirmed from 2025-12-09
--   Memberships start 2024-02-21. A cycle that ended before a table's floor therefore shows 0 for
--   that source and its zero means "not recorded", NOT "did not happen". `calls_fully_covered` is
--   TRUE only when the cycle starts on or after 2026-02-21, i.e. when every source covers it — and
--   ONLY those rows should be used for the plan-fit analysis. The export prints the split so the
--   caveat is never silent.
--
-- ⚠ THE DRIVER COLUMN IN TripsConfirmed IS `partnerId`, not driverId (~99.5% match
--   production.drivers.driverId). One row = one PAID phone-number exchange, which is the honest
--   "did this driver actually receive a customer" signal — trips.numberExchangedCount is a live
--   flag with no timestamp and cannot be attributed to a cycle at all.
--
-- ⚠ B2B calls are attributed to `senderId` (the driver who PLACED the call). `receiverId` is the
--   driver being called and is deliberately not counted — receiving a call is not consumption of
--   the caller's own subscription.
--
-- ⚠ `renewed` = the driver's NEXT paid cycle starts within 30 days of this one ending. The 30-day
--   grace is what makes it a renewal rather than a fresh reacquisition; it is computed with a LEAD
--   window over the same deduped cycle list, so it cannot disagree with the rows on this sheet.
--   The LAST cycle of every driver has no successor yet, so `renewed` is FALSE for the currently
--   active cycle by construction — filter on is_current_cycle = FALSE before computing any
--   renewal rate.
WITH testers AS (
  SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId` WHERE driverId IS NOT NULL
),
hist AS (
  SELECT driverId, LOWER(IFNULL(plan, '')) AS plan, CAST(amount AS FLOAT64) AS amount,
         startDate AS s, endDate AS e
  FROM `bwi-cabswalle.businessDataset.DriversMembershipHistory`
  WHERE startDate IS NOT NULL AND endDate IS NOT NULL
    AND IFNULL(amount, 0) > 0 AND LOWER(IFNULL(plan, '')) != 'trial'
),
live AS (
  SELECT driverId, LOWER(IFNULL(membershipPlan, '')) AS plan, membershipAmount AS amount,
         DATE(membershipStartDate, 'Asia/Kolkata') AS s,
         DATE(membershipEndDate, 'Asia/Kolkata')   AS e
  FROM `bwi-cabswalle.production.drivers`
  WHERE membershipActive = TRUE AND IFNULL(membershipAmount, 0) > 0
    AND LOWER(IFNULL(membershipPlan, '')) != 'trial'
    AND membershipStartDate IS NOT NULL AND membershipEndDate IS NOT NULL
),
cycles_raw AS (
  SELECT driverId, plan, amount, s, e, FALSE AS is_current FROM hist
  UNION ALL
  SELECT l.driverId, l.plan, l.amount, l.s, l.e, TRUE FROM live l
  WHERE NOT EXISTS (SELECT 1 FROM hist h WHERE h.driverId = l.driverId AND h.s = l.s)
),
cycles AS (
  SELECT * FROM cycles_raw
  WHERE DATE_DIFF(e, s, DAY) BETWEEN 0 AND 400
    AND NOT IFNULL(driverId IN (SELECT driverId FROM testers), FALSE)
  -- Guard: a duplicate (driverId, startDate) inside the history table would otherwise fan the
  -- per-cycle activity join out and double every call count on that driver.
  QUALIFY ROW_NUMBER() OVER (PARTITION BY driverId, s ORDER BY e DESC, amount DESC) = 1
),
-- `e_cap` stops every window at YESTERDAY IST: today is still accumulating calls, so including it
-- would make the current cycle's utilisation drift downward every time the export re-runs.
bounded AS (
  SELECT c.*,
         DATE_DIFF(c.e, c.s, DAY) + 1 AS plan_days,
         LEAST(c.e, DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)) AS e_cap,
         LEAD(c.s) OVER (PARTITION BY c.driverId ORDER BY c.s) AS next_start
  FROM cycles c
),
cyc AS (
  SELECT *, GREATEST(DATE_DIFF(e_cap, s, DAY) + 1, 0) AS elapsed_days
  FROM bounded WHERE e_cap >= s
),
-- Calls are pre-aggregated to one row per (driver, IST day) BEFORE the range join. Joining 1.8M raw
-- B2bCalls rows against a date range would be an order of magnitude slower for the same answer.
act AS (
  SELECT driverId, day, SUM(b2c) AS b2c, SUM(b2b) AS b2b FROM (
    SELECT driverId, createdAt AS day, COUNT(*) AS b2c, 0 AS b2b
    FROM `bwi-cabswalle.businessDataset.B2cCalls`
    WHERE driverId IS NOT NULL AND driverId != '' GROUP BY 1, 2
    UNION ALL
    SELECT senderId, DATE(createdAt, 'Asia/Kolkata'), 0, COUNT(*)
    FROM `bwi-cabswalle.businessDataset.B2bCalls`
    WHERE senderId IS NOT NULL AND senderId != '' GROUP BY 1, 2
  ) GROUP BY 1, 2
),
nx AS (
  SELECT partnerId AS driverId, DATE(createdAt, 'Asia/Kolkata') AS day,
         COUNT(*) AS n, SUM(amount) AS amt
  FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
  WHERE partnerId IS NOT NULL AND partnerId != '' GROUP BY 1, 2
),
cyc_act AS (
  SELECT c.driverId, c.s,
         SUM(a.b2c) AS b2c_calls, SUM(a.b2b) AS b2b_calls,
         COUNT(a.day) AS active_days,
         MAX(a.day)   AS last_call_day
  FROM cyc c JOIN act a ON a.driverId = c.driverId AND a.day BETWEEN c.s AND c.e_cap
  GROUP BY 1, 2
),
cyc_nx AS (
  SELECT c.driverId, c.s, SUM(x.n) AS exchanges, SUM(x.amt) AS exchange_amount
  FROM cyc c JOIN nx x ON x.driverId = c.driverId AND x.day BETWEEN c.s AND c.e_cap
  GROUP BY 1, 2
)
SELECT
  c.driverId                                                    AS driver_id,
  d.name                                                        AS driver_name,
  d.phoneNo                                                     AS phone_no,
  INITCAP(LOWER(TRIM(SPLIT(d.city, ',')[SAFE_OFFSET(0)])))      AS city,

  c.plan                                                        AS plan,
  c.plan_days                                                   AS plan_days,
  ROUND(c.amount, 2)                                            AS amount_paid,
  c.s                                                           AS start_date,
  c.e                                                           AS end_date,
  c.is_current                                                  AS is_current_cycle,
  c.e < CURRENT_DATE('Asia/Kolkata')                            AS is_complete,
  c.elapsed_days                                                AS elapsed_days,
  -- Only cycles starting on/after the B2bCalls floor have every call source behind them.
  c.s >= DATE '2026-02-21'                                      AS calls_fully_covered,

  IFNULL(a.b2c_calls, 0)                                        AS b2c_calls,
  IFNULL(a.b2b_calls, 0)                                        AS b2b_calls,
  IFNULL(a.b2c_calls, 0) + IFNULL(a.b2b_calls, 0)               AS total_calls,
  IFNULL(a.active_days, 0)                                      AS active_days,
  -- Share of the days the driver has actually PAID FOR that he showed up on. Denominator is
  -- elapsed_days, not plan_days, so a half-finished cycle is not scored as if it were over.
  ROUND(100 * SAFE_DIVIDE(IFNULL(a.active_days, 0), c.elapsed_days), 1) AS utilisation_pct,
  ROUND(SAFE_DIVIDE(IFNULL(a.b2c_calls, 0) + IFNULL(a.b2b_calls, 0),
                    NULLIF(a.active_days, 0)), 1)               AS calls_per_active_day,
  -- What the driver really paid per day of use. The headline number for an hourly/daily pitch:
  -- a 1-active-day driver on a Rs 548 monthly plan paid Rs 548 for that one day.
  ROUND(SAFE_DIVIDE(c.amount, NULLIF(a.active_days, 0)), 2)     AS cost_per_active_day,

  IFNULL(x.exchanges, 0)                                        AS number_exchanges,
  ROUND(IFNULL(x.exchange_amount, 0), 2)                        AS exchange_amount,
  IFNULL(x.exchanges, 0) > 0                                    AS got_value,

  a.last_call_day                                               AS last_call_date,
  CASE
    WHEN IFNULL(a.active_days, 0) = 0  THEN 'A. 0 days (never used)'
    WHEN a.active_days <= 2            THEN 'B. 1-2 days'
    WHEN a.active_days <= 5            THEN 'C. 3-5 days'
    WHEN a.active_days <= 10           THEN 'D. 6-10 days'
    ELSE                                    'E. 11+ days'
  END                                                           AS usage_bucket,
  c.next_start IS NOT NULL
    AND c.next_start <= DATE_ADD(c.e, INTERVAL 30 DAY)          AS renewed
FROM cyc c
LEFT JOIN cyc_act a ON a.driverId = c.driverId AND a.s = c.s
LEFT JOIN cyc_nx  x ON x.driverId = c.driverId AND x.s = c.s
LEFT JOIN `bwi-cabswalle.production.drivers` d ON d.driverId = c.driverId
ORDER BY c.driverId, c.s;
