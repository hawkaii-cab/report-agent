# New Flow Distribution Report

The report uses these BigQuery sources:

- `bwi-cabswalle.ranker.apiCalls`: one Ranker request per trip batch. `poolSize`, `status`, and the JSON `trip.tripSource` describe the request-level pool.
- `bwi-cabswalle.ranker.algoEvents`: one scored driver per trip batch. A row is matched/eligible; `sent = TRUE` is selected by the algorithm; `batchNo` is the notification round; `routeId` is the route; `modelVersion` identifies the algorithm version.
- `bwi-cabswalle.production.conversions`: lifecycle events joined by `tripId` and `driverId`. `notificationDelivered` is notified, `notificationTapped` is opened, `callTapped` is clicked, and `numberExchange` or `leadBought` is converted.

All dates are bucketed in `Asia/Kolkata`. The daily cohort is based on Ranker decision time. Previous-day, week-to-date, and month-to-date funnel counts aggregate distinct trip/driver pairs. Fairness uses every Ranker-eligible driver as its denominator, including drivers with zero delivered notifications. Route supply uses distinct Ranker-scored drivers per distinct trip and classifies ratios below 3 as trips-outpacing-drivers, 3 through 15 as balanced, and above 15 as drivers-outpacing-trips.

The report is computed by `reports/flow-distribution.js`, included in the Business Report rollup, and can be rendered independently with `npm run report:flow:pdf`.
