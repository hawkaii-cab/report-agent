-- Report 2 (subscription) supporting view: distinct PAID active memberships per IST day,
-- by start/end period overlap.
--
-- Sources (UNION of both — either alone is incomplete):
--   1. businessDataset.DriversMembershipHistory — one row per ARCHIVED period. Holds old
--      renewed/expired periods, but LAGS: a driver's current membership is usually not
--      written here until it is superseded, so recent days are badly undercounted on their
--      own (this was the original bug — e.g. today read 3.1k vs the true ~7.9k).
--   2. production.drivers — the driver's CURRENT membership period
--      (membershipStartDate/membershipEndDate). Captures the live membership that history
--      is still missing. Snapshot: only the latest period per driver, so it CANNOT
--      reconstruct old renewed periods — that is what source 1 is for.
-- COUNT(DISTINCT driverId) dedupes a driver present in both sources for the same day.
--
-- Definition of "active membership on day D":
--   • Only PAID memberships count — free trials and ₹0 rows are excluded
--     (plan 'trial' is always ₹0; blank/null plans are always ₹0).
--   • For every PAST day: a paid membership PERIOD covers D (start <= D <= end). The current
--     membershipActive flag is a now-only snapshot and MUST NOT gate past days — most of the
--     ~440k expired memberships have membershipActive = false yet were genuinely active on
--     the days their period covered.
--   • For TODAY (CURRENT_DATE IST) only: additionally require the driver's live
--     membershipActive = true, so memberships cancelled-but-not-yet-expired drop out of the
--     present-edge number. This makes today (and only today) slightly stricter than the trend
--     line behind it — an intentional present-edge refinement.
--
-- NULL endDate is treated as open-ended. Rows with endDate < startDate (definitionally
-- invalid) are excluded. production.drivers has a couple of garbage year-0001 start dates;
-- a >= 2020-01-01 floor drops them.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_membership_daily` AS
WITH days AS (
  SELECT day FROM UNNEST(GENERATE_DATE_ARRAY(
    LEAST(
      (SELECT MIN(startDate) FROM `bwi-cabswalle.businessDataset.DriversMembershipHistory`
       WHERE startDate IS NOT NULL),
      (SELECT MIN(DATE(membershipStartDate, 'Asia/Kolkata'))
       FROM `bwi-cabswalle.production.drivers`
       WHERE membershipStartDate IS NOT NULL
         AND DATE(membershipStartDate, 'Asia/Kolkata') >= DATE '2020-01-01')
    ),
    CURRENT_DATE('Asia/Kolkata')
  )) AS day
),
-- Paid archived periods from history.
hist_periods AS (
  SELECT driverId, startDate AS s, IFNULL(endDate, DATE '9999-12-31') AS e
  FROM `bwi-cabswalle.businessDataset.DriversMembershipHistory`
  WHERE startDate IS NOT NULL AND (endDate IS NULL OR endDate >= startDate)
    AND LOWER(IFNULL(plan, '')) != 'trial' AND IFNULL(amount, 0) > 0
),
-- Paid current period from the live driver record.
prod_periods AS (
  SELECT driverId,
         DATE(membershipStartDate, 'Asia/Kolkata') AS s,
         DATE(IFNULL(membershipEndDate, TIMESTAMP '9999-12-31'), 'Asia/Kolkata') AS e
  FROM `bwi-cabswalle.production.drivers`
  WHERE membershipStartDate IS NOT NULL
    AND DATE(membershipStartDate, 'Asia/Kolkata') >= DATE '2020-01-01'
    AND DATE(IFNULL(membershipEndDate, TIMESTAMP '9999-12-31'), 'Asia/Kolkata')
        >= DATE(membershipStartDate, 'Asia/Kolkata')
    AND LOWER(IFNULL(membershipPlan, '')) != 'trial' AND IFNULL(membershipAmount, 0) > 0
),
periods AS (
  SELECT driverId, s, e FROM hist_periods
  UNION ALL
  SELECT driverId, s, e FROM prod_periods
),
-- Drivers whose PAID membership is active right now — the present-edge (today) gate.
active_now AS (
  SELECT DISTINCT driverId
  FROM `bwi-cabswalle.production.drivers`
  WHERE membershipActive = TRUE
    AND LOWER(IFNULL(membershipPlan, '')) != 'trial' AND IFNULL(membershipAmount, 0) > 0
)
SELECT
  d.day AS istDate,
  COUNT(DISTINCT CASE
    -- past days: any paid period covering the day counts (flag-agnostic).
    WHEN d.day < CURRENT_DATE('Asia/Kolkata') THEN p.driverId
    -- today: only if the membership is still live (not cancelled).
    WHEN a.driverId IS NOT NULL THEN p.driverId
  END) AS active_count
FROM days d
LEFT JOIN periods p ON p.s <= d.day AND p.e >= d.day
LEFT JOIN active_now a ON a.driverId = p.driverId
GROUP BY d.day;
