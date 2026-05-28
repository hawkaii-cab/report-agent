// Driver LTV — cumulative pre-GST revenue per paying driver, as of each IST day.
// Numerator: wallet.suvidhaServiceCharge (cat=suvidha) + wallet.amount (cat=booking,others)
//            + payments.amount (cat=subscription) + payments.suvidhaServiceCharge (cat=suvidha),
//            all /1.18. Denominator: distinct driverIds with revenue > 0 in any stream,
//            cumulative to date. Source: v_driver_ltv_daily.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'driver_ltv';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, ltv, cum_revenue, cum_paying_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_driver_ltv_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d) ' +
    'ORDER BY istDate',
    { start: windowStart, d: reportDate }
  );

  // Avg subscription commitment (months, trailing 12 months) — breakdown row here.
  // = total subscription-months purchased / distinct subscription-paying drivers, over the
  // last 12 months. Plan per payment is the membership-history period covering the payment
  // date (fallback: the driver's current plan in `drivers`); plan -> months uses the
  // standard mapping (monthly 1, quarterly 3, halfyearly 6, yearly 12, plusplan 1).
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
    { d: reportDate }
  );
  const commitMonths = Number((commitRows[0] || {}).avg_months || 0);

  const day = (ds) => rows.find((r) => r.istDate === ds) || {};
  const valLTV = (ds) => Number(day(ds).ltv || 0);
  const valRev = (ds) => Number(day(ds).cum_revenue || 0);
  const valDrv = (ds) => Number(day(ds).cum_paying_drivers || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline',  'driver_ltv',             'Driver LTV (Pre-GST Revenue per Paying Driver)',
       valLTV(reportDate), valLTV(prior), 'inr'),
    mk('breakdown', 'driver_ltv_cum_drivers', 'Cumulative Paying Drivers (all-time)',
       valDrv(reportDate), valDrv(prior), 'count'),
    mk('breakdown', 'subscription_commitment_months', 'Avg Subscription Commitment (12mo)',
       commitMonths, null, 'months'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'driver_ltv', pointDate: ds, value: valLTV(ds) });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
