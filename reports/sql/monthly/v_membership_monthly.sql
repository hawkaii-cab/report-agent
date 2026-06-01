-- Monthly active membership: STOCK (distinct active count per day). NOT summable — take the
-- value on each month's last available day (or latest day present in the month).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_membership_monthly` AS
SELECT
  DATE_TRUNC(istDate, MONTH) AS monthStart,
  active_count
FROM `bwi-cabswalle.reporting.v_membership_daily`
QUALIFY ROW_NUMBER() OVER (
  PARTITION BY DATE_TRUNC(istDate, MONTH) ORDER BY istDate DESC) = 1;
