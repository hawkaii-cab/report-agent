create or replace view `bwi-cabswalle.reporting.v_guaranteed_trips` as
SELECT
  DATE(createdAt, 'Asia/Kolkata') AS created_at,

  COUNT(*) AS total_created_trips,

  COUNTIF(
    DATE(startDate, 'Asia/Kolkata') = DATE(createdAt, 'Asia/Kolkata')
  ) AS today_trips,

  COUNTIF(
    DATE(startDate, 'Asia/Kolkata') = DATE_ADD(DATE(createdAt, 'Asia/Kolkata'), INTERVAL 1 DAY)
  ) AS tomorrow_trips,

  COUNTIF(
    DATE(startDate, 'Asia/Kolkata') > DATE_ADD(DATE(createdAt, 'Asia/Kolkata'), INTERVAL 1 DAY)
  ) AS future_trips

FROM `bwi-cabswalle.businessDataset.guaranteedTrips`

WHERE isTest IS NOT TRUE

GROUP BY created_at
ORDER BY created_at DESC;
