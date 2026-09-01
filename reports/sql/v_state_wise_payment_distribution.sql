CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_state_wise_payment_distribution` AS
WITH
  all_states AS (
    SELECT state FROM `bwi-cabswalle.reporting.v_state_wise_subscription`
    UNION DISTINCT
    SELECT state FROM `bwi-cabswalle.reporting.v_state_wise_suvidha`
    UNION DISTINCT
    SELECT state FROM `bwi-cabswalle.reporting.v_state_wise_booking`
  )
SELECT
  a.state,
  COALESCE(sub.financial_year_to_date_subscription_count, 0) AS count_plans,
  COALESCE(suv.suvidha_count, 0) AS count_suvidha,
  COALESCE(bkg.booking_count, 0) AS count_booking
FROM all_states a
LEFT JOIN `bwi-cabswalle.reporting.v_state_wise_subscription` sub ON a.state = sub.state
LEFT JOIN `bwi-cabswalle.reporting.v_state_wise_suvidha` suv ON a.state = suv.state
LEFT JOIN `bwi-cabswalle.reporting.v_state_wise_booking` bkg ON a.state = bkg.state;
