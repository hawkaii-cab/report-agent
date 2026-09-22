-- Report 3 (booking) metric definition: booking-confirmation fee revenue per IST day,
-- and the count of trips with a phone-number exchange (a confirmation = an exchange).
--
-- Two counts, deliberately different:
--   phone_exchanges      every paid exchange (one TripsConfirmed row each). Several drivers can
--                        unlock the SAME trip, and each one is a separate paid exchange — this is
--                        the count the B2C sheet shows (owner's decision, 2026-09-21).
--   trips_phone_exchange trips with at least one exchange; a trip unlocked by three drivers counts
--                        once. The daily report's "Trips with Phone Exchange" card.
-- 14-20 Sep 2026: 282 exchanges vs 273 trips over the same rows.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_booking_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  SUM(amount)                     AS booking_revenue,
  COUNT(*)                        AS phone_exchanges,
  COUNT(DISTINCT tripId)          AS trips_phone_exchange
FROM `bwi-cabswalle.businessDataset.TripsConfirmed`
GROUP BY 1;
