-- Report 3 (booking) metric definition: booking-confirmation fee revenue per IST day,
-- and the count of trips with a phone-number exchange (a confirmation = an exchange).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_booking_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  SUM(amount)                     AS booking_revenue,
  COUNT(DISTINCT tripId)          AS trips_phone_exchange
FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
GROUP BY 1;
