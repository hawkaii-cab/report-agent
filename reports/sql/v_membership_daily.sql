-- Report 2 (subscription) supporting view: active memberships per IST day.
--
-- SOURCE OF TRUTH = production.drivers, FROZEN per day. production.drivers holds only a
-- driver's CURRENT membership (membershipActive / membershipStartDate / membershipEndDate),
-- so it cannot be replayed for the past — reading it live to reconstruct an old day drifts
-- as drivers renew/cancel. The anti-drift record is `businessDataset.DriverDailySnapshot`,
-- which freezes COUNT(production.drivers WHERE membershipActive) every midnight
-- (column `activeMemberships`). That frozen value never changes, so a given day always
-- reads the same number no matter when the rollup re-runs. This is the same snapshot pattern
-- CLAUDE.md documents for premium counts.
--
-- Per-day value, in priority order:
--   1. DriverDailySnapshot.activeMemberships — the FROZEN production.drivers count for that
--      day. Authoritative; used whenever present (populated from 2026-05-28 onward).
--   2. Reconstruction fallback (below) — ONLY for days before the frozen record began.
--      Best-effort: distinct PAID drivers whose membership PERIOD covers the day, from the
--      UNION of DriversMembershipHistory (archived periods) + production.drivers (current
--      period). This is an estimate — it can drift and it double-serves history's gaps —
--      but there is no frozen source for pre-2026-05-28 days. Note the small definitional
--      seam at the boundary: the frozen count is the membershipActive flag (excludes
--      cancelled every day, includes a handful of trials); the reconstruction is paid
--      period-overlap (excludes trials, and on past days still counts memberships that were
--      later cancelled). Both land in the same ballpark; the join is only visible as a minor
--      step around 2026-05-28.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_membership_daily` AS
WITH
-- (1) Frozen daily record — production.drivers' membershipActive count, snapshotted nightly.
frozen AS (
  SELECT snapshotDate AS day, activeMemberships AS active_count
  FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot`
  WHERE activeMemberships IS NOT NULL
),
days AS (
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
-- (2) Reconstruction fallback for days before the frozen record began.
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
),
reconstruction AS (
  SELECT
    d.day,
    COUNT(DISTINCT CASE
      WHEN d.day < CURRENT_DATE('Asia/Kolkata') THEN p.driverId
      WHEN a.driverId IS NOT NULL THEN p.driverId
    END) AS active_count
  FROM days d
  LEFT JOIN periods p ON p.s <= d.day AND p.e >= d.day
  LEFT JOIN active_now a ON a.driverId = p.driverId
  GROUP BY d.day
)
SELECT
  d.day AS istDate,
  COALESCE(f.active_count, r.active_count) AS active_count,
  IF(f.active_count IS NOT NULL, 'snapshot', 'reconstruction') AS source
FROM days d
LEFT JOIN frozen f ON f.day = d.day
LEFT JOIN reconstruction r ON r.day = d.day;
