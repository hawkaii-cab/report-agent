-- Weekly subscription: SUM wrapper over v_subscription_daily (all columns are flow).
-- revenue is raw (GST-inclusive); the module divides by 1.18, same as daily.
CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_subscription_weekly` AS
SELECT
  DATE_TRUNC(istDate, WEEK(MONDAY)) AS weekStart,
  SUM(revenue)           AS revenue,
  SUM(payment_count)     AS payment_count,
  SUM(new_user_revenue)  AS new_user_revenue,
  SUM(old_user_revenue)  AS old_user_revenue
FROM `bwi-cabswalle.reporting.v_subscription_daily`
GROUP BY 1;
