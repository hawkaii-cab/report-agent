-- Weekly booking: SUM wrapper over v_booking_daily (flow). booking_revenue raw; module /1.18.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_booking_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(booking_revenue)      AS booking_revenue,
  SUM(trips_phone_exchange) AS trips_phone_exchange
FROM `bwi-cabswalle.reporting.v_booking_daily`
GROUP BY 1;
