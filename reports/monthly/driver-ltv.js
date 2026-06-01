// Monthly Driver LTV — calendar-month mirror of reports/driver-ltv.js. ltv/cum_* are cumulative-to-date,
// sampled at each month's last day (LAST, from v_driver_ltv_monthly). The avg-subscription-commitment
// breakdown is a trailing-12-month figure computed point-in-time at the report month-end.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'driver_ltv';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, ltv, cum_revenue, cum_paying_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_driver_ltv_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end) ' +
    'ORDER BY monthStart',
    { start: months[0], end: cur }
  );

  // Avg subscription commitment (months, trailing 12 months) at the report month-end.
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
    { d: reportMonthEnd }
  );
  const commitMonths = Number((commitRows[0] || {}).avg_months || 0);

  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const valLTV = (ms) => Number(day(ms).ltv || 0);
  const valDrv = (ms) => Number(day(ms).cum_paying_drivers || 0);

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
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'driver_ltv', pointDate: ms, value: valLTV(ms) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
