-- One row per driver who has EVER held a paid membership, with lifetime call / number-exchange
-- totals and a plan-fit segment.
-- Consumed by service/subscription-usage-sheet.js (npm run sheet:subscription-usage), tab "Drivers".
--
-- Ad-hoc export, so this is a plain SELECT and NEVER a CREATE OR REPLACE VIEW: applyViews() in
-- reports/run.js reapplies every reports/sql/*.sql on each rollup but deliberately skips this
-- analysis/ folder.
--
-- The per-CYCLE sheet (subscription_usage_by_cycle.sql) is the analytical grain — it owns the cycle
-- reconstruction, the coverage caveats and every column definition shared with this file, and they
-- MUST be kept in sync. This one rolls the same cycles up to the driver so the sheet can be used
-- directly as a targeting list.
--
-- ⚠ TWO DIFFERENT WINDOWS LIVE ON THIS SHEET AND THEY ARE NOT INTERCHANGEABLE:
--     lifetime_*   every call the driver ever made, membership or not. This is the "how many calls
--                  in their lifespan with us" figure, and it INCLUDES calls made while unsubscribed.
--     in_plan_*    only calls made INSIDE a paid cycle. This is what utilisation is computed from,
--                  because a call made when the driver had no subscription is not consumption of one.
--   A driver can therefore show 400 lifetime calls and 12 in-plan calls; both are correct.
--
-- ⚠ COVERAGE FLOORS APPLY HERE TOO — B2bCalls only from 2026-02-21, B2cCalls from 2025-11-26,
--   TripsConfirmed from 2025-12-09, against memberships starting 2024-02-21. `covered_cycles`
--   counts how many of the driver's cycles start on/after 2026-02-21; `segment` is left as
--   'unknown (before call history)' when the driver has none, rather than scoring them as unused.
--   A zero on an old driver means "not recorded", never "did not call".
--
-- ⚠ `segment` is assigned from the driver's MOST RECENT COMPLETE, FULLY COVERED cycle — not from a
--   lifetime average, which would blur a driver who used to be heavy and has gone quiet into the
--   middle of the range and hide exactly the churn this sheet exists to find. A driver whose only
--   covered cycle is still running is segmented 'current cycle in progress'.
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
  QUALIFY ROW_NUMBER() OVER (PARTITION BY driverId, s ORDER BY e DESC, amount DESC) = 1
),
cyc AS (
  SELECT c.*,
         DATE_DIFF(c.e, c.s, DAY) + 1 AS plan_days,
         LEAST(c.e, DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)) AS e_cap
  FROM cycles c
),
cyc2 AS (
  SELECT *, GREATEST(DATE_DIFF(e_cap, s, DAY) + 1, 0) AS elapsed_days
  FROM cyc WHERE e_cap >= s
),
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
-- LIFETIME totals: every call ever, with no membership window applied.
life AS (
  SELECT driverId,
         SUM(b2c) AS b2c_calls, SUM(b2b) AS b2b_calls,
         COUNT(*) AS active_days, MIN(day) AS first_call, MAX(day) AS last_call
  FROM act GROUP BY driverId
),
life_nx AS (
  SELECT driverId, SUM(n) AS exchanges, SUM(amt) AS amt FROM nx GROUP BY driverId
),
-- ⚠ DISTINCT calendar days covered by ANY paid cycle. CYCLES CAN OVERLAP — a renewal bought before
-- the old one expires opens a second period across the same days — so the days must be deduped
-- here. Joining activity to the cycle list directly instead counts a day sitting inside two cycles
-- twice, which made in_plan_active_days (177) exceed lifetime_active_days (172) on a driver with 17
-- cycles. Everything downstream of this CTE therefore joins on an exact day, never on a range.
cycle_days AS (
  SELECT DISTINCT driverId, day
  FROM cyc2, UNNEST(GENERATE_DATE_ARRAY(s, e_cap)) AS day
),
sub_days AS (
  SELECT driverId, COUNT(*) AS days_subscribed FROM cycle_days GROUP BY driverId
),
-- IN-PLAN totals: the same activity, clipped to the paid cycles.
in_plan AS (
  SELECT cd.driverId,
         SUM(a.b2c) + SUM(a.b2b) AS calls,
         COUNT(*)                AS active_days
  FROM cycle_days cd JOIN act a ON a.driverId = cd.driverId AND a.day = cd.day
  GROUP BY 1
),
in_plan_nx AS (
  SELECT cd.driverId, SUM(x.n) AS exchanges
  FROM cycle_days cd JOIN nx x ON x.driverId = cd.driverId AND x.day = cd.day
  GROUP BY 1
),
-- Per-driver cycle rollup.
cyc_agg AS (
  SELECT driverId,
         COUNT(*)                                   AS total_cycles,
         ROUND(SUM(amount), 2)                      AS total_paid,
         MIN(s)                                     AS first_sub_start,
         MAX(e)                                     AS last_sub_end,
         COUNTIF(s >= DATE '2026-02-21')            AS covered_cycles,
         MAX(is_current)                            AS currently_subscribed
  FROM cyc2 GROUP BY driverId
),
-- The driver's most recent COMPLETE and FULLY COVERED cycle — the basis for `segment`.
last_cov AS (
  SELECT c.driverId, c.s, c.e, c.plan, c.plan_days, c.amount,
         IFNULL(a.active_days, 0) AS active_days,
         IFNULL(a.calls, 0)       AS calls
  FROM cyc2 c
  LEFT JOIN (
    SELECT c2.driverId, c2.s, COUNT(a2.day) AS active_days, SUM(a2.b2c) + SUM(a2.b2b) AS calls
    FROM cyc2 c2 JOIN act a2 ON a2.driverId = c2.driverId AND a2.day BETWEEN c2.s AND c2.e_cap
    GROUP BY 1, 2
  ) a ON a.driverId = c.driverId AND a.s = c.s
  WHERE c.s >= DATE '2026-02-21' AND c.e < CURRENT_DATE('Asia/Kolkata')
  QUALIFY ROW_NUMBER() OVER (PARTITION BY c.driverId ORDER BY c.s DESC) = 1
),
cur AS (
  SELECT driverId, plan, s, e FROM cyc2 WHERE is_current
  QUALIFY ROW_NUMBER() OVER (PARTITION BY driverId ORDER BY s DESC) = 1
)
SELECT
  g.driverId                                                    AS driver_id,
  d.name                                                        AS driver_name,
  d.phoneNo                                                     AS phone_no,
  INITCAP(LOWER(TRIM(SPLIT(d.city, ',')[SAFE_OFFSET(0)])))      AS city,
  DATE(d.onboardedAt, 'Asia/Kolkata')                           AS onboarded_date,

  IFNULL(g.currently_subscribed, FALSE)                         AS currently_subscribed,
  cur.plan                                                      AS current_plan,
  cur.s                                                         AS current_start,
  cur.e                                                         AS current_end,
  DATE_DIFF(cur.e, CURRENT_DATE('Asia/Kolkata'), DAY)           AS days_left,

  g.total_cycles                                                AS total_cycles,
  g.total_paid                                                  AS total_paid,
  g.first_sub_start                                             AS first_subscription,
  g.last_sub_end                                                AS last_subscription_end,
  sd.days_subscribed                                            AS days_subscribed,
  g.covered_cycles                                              AS covered_cycles,

  -- LIFETIME — every call ever made, subscribed or not.
  IFNULL(l.b2c_calls, 0)                                        AS lifetime_b2c_calls,
  IFNULL(l.b2b_calls, 0)                                        AS lifetime_b2b_calls,
  IFNULL(l.b2c_calls, 0) + IFNULL(l.b2b_calls, 0)               AS lifetime_total_calls,
  IFNULL(l.active_days, 0)                                      AS lifetime_active_days,
  l.first_call                                                  AS first_call_date,
  l.last_call                                                   AS last_call_date,
  DATE_DIFF(CURRENT_DATE('Asia/Kolkata'), l.last_call, DAY)     AS days_since_last_call,
  IFNULL(ln.exchanges, 0)                                       AS lifetime_number_exchanges,
  ROUND(IFNULL(ln.amt, 0), 2)                                   AS lifetime_exchange_amount,

  -- IN-PLAN — the same activity clipped to paid cycles; utilisation is computed from these.
  IFNULL(ip.calls, 0)                                           AS in_plan_calls,
  IFNULL(ip.active_days, 0)                                     AS in_plan_active_days,
  IFNULL(ipn.exchanges, 0)                                      AS in_plan_number_exchanges,
  ROUND(100 * SAFE_DIVIDE(IFNULL(ip.active_days, 0), sd.days_subscribed), 1)
                                                                AS lifetime_utilisation_pct,
  -- Normalised to a 30-day plan so drivers on different plan lengths are comparable, and so the
  -- figure can be read straight against a 30-day product: "used it on 3 of 30 days".
  ROUND(30 * SAFE_DIVIDE(IFNULL(ip.active_days, 0), sd.days_subscribed), 1)
                                                                AS active_days_per_30d,
  ROUND(SAFE_DIVIDE(g.total_paid, NULLIF(ip.active_days, 0)), 2) AS cost_per_active_day,

  -- Most recent complete + fully covered cycle — what `segment` is decided on.
  lc.s                                                          AS last_cycle_start,
  lc.e                                                          AS last_cycle_end,
  lc.plan                                                       AS last_cycle_plan,
  lc.plan_days                                                  AS last_cycle_plan_days,
  lc.active_days                                                AS last_cycle_active_days,
  lc.calls                                                      AS last_cycle_calls,

  CASE
    WHEN lc.driverId IS NULL AND g.covered_cycles = 0 THEN 'unknown (before call history)'
    WHEN lc.driverId IS NULL                          THEN 'current cycle in progress'
    WHEN lc.active_days = 0                           THEN 'A. never used'
    WHEN lc.active_days <= 2                          THEN 'B. burst (1-2 days)'
    WHEN lc.active_days <= 5                          THEN 'C. light (3-5 days)'
    WHEN lc.active_days <= 10                         THEN 'D. regular (6-10 days)'
    ELSE                                                   'E. power (11+ days)'
  END                                                           AS segment,
  -- The targeting flag the hourly/daily plan is built for: the driver's last complete cycle was
  -- consumed on 5 days or fewer. Deliberately does NOT exclude current subscribers — an active
  -- subscriber whose previous cycle was barely used is exactly who the offer should reach before
  -- they lapse. Filter on currently_subscribed to split win-back from pre-emptive.
  lc.driverId IS NOT NULL AND lc.active_days <= 5               AS short_plan_candidate
FROM cyc_agg g
LEFT JOIN sub_days   sd  ON sd.driverId  = g.driverId
LEFT JOIN life       l   ON l.driverId   = g.driverId
LEFT JOIN life_nx    ln  ON ln.driverId  = g.driverId
LEFT JOIN in_plan    ip  ON ip.driverId  = g.driverId
LEFT JOIN in_plan_nx ipn ON ipn.driverId = g.driverId
LEFT JOIN last_cov   lc  ON lc.driverId  = g.driverId
LEFT JOIN cur            ON cur.driverId = g.driverId
LEFT JOIN `bwi-cabswalle.production.drivers` d ON d.driverId = g.driverId
ORDER BY g.total_paid DESC, g.driverId;
