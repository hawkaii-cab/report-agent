// Weekly Driver LTV — ISO-week mirror of reports/driver-ltv.js. ltv/cum_* are cumulative-to-date,
// sampled at each week's last day (LAST, from v_driver_ltv_weekly). The avg-subscription-commitment
// breakdown is a trailing-12-month figure computed point-in-time at the report week-end.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'driver_ltv';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, ltv, cum_revenue, cum_paying_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_driver_ltv_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end) ' +
    'ORDER BY weekStart',
    { start: weeks[0], end: cur }
  );

  // Avg subscription commitment (months, trailing 12 months) at the report week-end.
  const commitRows = await query(
    'WITH subs AS (' +
    '  SELECT p.paymentId, p.driverId, DATE(p.createdAt, "Asia/Kolkata") AS payDate ' +
    '  FROM `bwi-cabswalle.businessDataset.Payments` p ' +
    '  WHERE p.category = "subscription" ' +
    '    AND DATE(p.createdAt, "Asia/Kolkata") BETWEEN DATE_SUB(DATE(@d), INTERVAL 1 YEAR) AND DATE(@d)' +
    '), matched AS (' +
    '  SELECT s.paymentId, s.driverId, h.plan, ' +
    '    ROW_NUMBER() OVER (PARTITION BY s.paymentId ORDER BY h.startDate DESC) AS rn ' +
    '  FROM subs s ' +
    '  LEFT JOIN `bwi-cabswalle.businessDataset.DriversMembershipHistory` h ' +
    '    ON h.driverId = s.driverId AND h.startDate <= s.payDate ' +
    '       AND IFNULL(h.endDate, DATE "9999-12-31") >= s.payDate' +
    '), ppp AS (' +
    '  SELECT m.paymentId, m.driverId, COALESCE(m.plan, dr.membershipPlan) AS plan ' +
    '  FROM matched m ' +
    '  LEFT JOIN `bwi-cabswalle.businessDataset.drivers` dr ON dr.driverId = m.driverId ' +
    '  WHERE m.rn = 1' +
    '), mapped AS (' +
    '  SELECT driverId, CASE LOWER(TRIM(plan)) ' +
    '    WHEN "daily" THEN 1.0/30 WHEN "weekly" THEN 0.25 WHEN "monthly" THEN 1 WHEN "twomonthly" THEN 2 ' +
    '    WHEN "quarterly" THEN 3 WHEN "halfyearly" THEN 6 WHEN "yearly" THEN 12 WHEN "plusplan" THEN 1 ' +
    '    ELSE 1 END AS months FROM ppp' +
    ') SELECT SAFE_DIVIDE(SUM(months), COUNT(DISTINCT driverId)) AS avg_months FROM mapped',
    { d: reportWeekEnd }
  );
  const commitMonths = Number((commitRows[0] || {}).avg_months || 0);

  const day = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const valLTV = (ws) => Number(day(ws).ltv || 0);
  const valDrv = (ws) => Number(day(ws).cum_paying_drivers || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline',  'driver_ltv',             'Driver LTV (Pre-GST Revenue per Paying Driver)', valLTV(cur), valLTV(prior), 'inr'),
    mk('breakdown', 'driver_ltv_cum_drivers', 'Cumulative Paying Drivers (all-time)', valDrv(cur), valDrv(prior), 'count'),
    mk('breakdown', 'subscription_commitment_months', 'Average Subscription / year', commitMonths, null, 'months'),
  ];

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'driver_ltv', pointDate: ws, value: valLTV(ws) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
