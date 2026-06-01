-- Weekly active membership: STOCK (distinct active count per day). NOT summable — take the
-- value on each week's last available day (Sunday, or latest day present in the week).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_membership_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  active_count
FROM `bwi-cabswalle.reporting.v_membership_daily`
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY DATE_TRUNC(istDate, WEEK(MONDAY)) ORDER BY istDate DESC) = 1;
