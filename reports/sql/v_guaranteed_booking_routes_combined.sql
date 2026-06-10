CREATE OR REPLACE VIEW `bwi-cabswalle.reporting.v_guaranteed_booking_routes_combined` AS
SELECT
  routeId AS route,

  COUNTIF(
    DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)
    AND status NOT IN ("cancelledByCustomer", "cancelledByDriver")
  ) AS prev_day_count,

  COUNTIF(
    DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)
    AND status NOT IN ("cancelledByCustomer", "cancelledByDriver")
  ) AS this_week_count,

  COUNTIF(
    DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH) = DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
    AND status NOT IN ("cancelledByCustomer", "cancelledByDriver")
  ) AS this_month_count

FROM `bwi-cabswalle.businessDataset.guaranteedTrips`
GROUP BY routeId;
