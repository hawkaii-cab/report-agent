-- Weekly Trips Analytics: SUM wrapper over v_trips_daily
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_trips_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(created_trips)   AS trips_created,
  SUM(confirmed_trips) AS trips_confirmed,
  SUM(connected_trips) AS connected_trips,
  SUM(one_way_trips)   AS one_way_trips,
  SUM(round_trips)     AS round_trips,
  SUM(missed_trips)    AS missed_trips,
  SUM(tried_trips)     AS tried_trips
FROM `bwi-cabswalle.reporting.v_trips_daily`
GROUP BY 1;
