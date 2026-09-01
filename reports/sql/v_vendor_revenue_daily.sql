-- Vendor revenue metric definition: subscription payments that came from VENDORS rather
-- than individual drivers, per IST day.
--
-- A vendor payment is identified by two conditions together:
--   driverId IS NULL   -- not attached to any driver account (vendor / off-app collection)
--   amount   > 5000    -- above every individual driver plan; excludes the long tail of
--                         small driver-less payments (down to Rs.1) that are not vendors.
-- Both are required: driverId IS NULL alone sweeps in ~4.9k tiny historical rows, and
-- amount > 5000 alone would misread a driver plan above Rs.5,000 as vendor money if one
-- ever launches.
--
-- `revenue` is GST-excluded (gross / 1.18), matching every other revenue metric.
--
-- Vendor revenue is the FIFTH stream of Total Revenue and does not overlap the others:
-- v_subscription_daily excludes every driverId IS NULL row, and vendor payments are by
-- definition driver-less, so subscription and vendor partition the payments cleanly. Add the
-- stream; never subtract it out of subscription first (that would remove it twice).
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_vendor_revenue_daily` AS
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS istDate,
  SUM(amount)                     AS gross_amount,
  SUM(amount) / 1.18              AS revenue,
  COUNT(*)                        AS payment_count
FROM `bwi-cabswalle.businessDataset.Payments`
WHERE category = 'subscription'
  AND driverId IS NULL
  AND amount > 5000
GROUP BY istDate;
