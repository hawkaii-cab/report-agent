const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'app_usage';

const q = `
  WITH screen_mapping AS (
    SELECT 'rahi' AS feature_name, 'raahiDev' AS screen_name UNION ALL
    SELECT 'customer duties', 'customerDutyNew' UNION ALL
    SELECT 'driver duties', 'driverDuties' UNION ALL
    SELECT 'Suvidha', 'toolScreen' UNION ALL
    SELECT 'challan', 'challanSuvidhaNew' UNION ALL
    SELECT 'insurance', 'insuranceSuvidha' UNION ALL
    SELECT 'borderTax', 'borderTax' UNION ALL
    SELECT 'stateTax', 'stateTax' UNION ALL
    SELECT 'Fraud Detection', 'tools_fraud_check_submitted' UNION ALL
    SELECT 'Room', 'homeStays' UNION ALL
    SELECT 'Food', 'driverFood' UNION ALL
    SELECT 'Toll', 'tollAndDistance' UNION ALL
    SELECT 'NearBy driver', 'nearbyDriver' UNION ALL
    SELECT 'nearBy others', 'showNearByData' UNION ALL
    SELECT 'find vehicleDetails', 'findVehicleDetails' UNION ALL
    SELECT 'jobs', 'jobs' UNION ALL
    SELECT 'buy sell car', 'buySellCar' UNION ALL
    SELECT 'Help Videos', 'help_video_opened' UNION ALL
    SELECT 'Supports', 'supportTicket' UNION ALL
    SELECT 'community', 'community' UNION ALL
    SELECT 'Connection', 'connection' UNION ALL
    SELECT 'Profile', 'driverDetails'
  ),
  usage_prev AS (
    SELECT
      screenName,
      COUNT(DISTINCT driverId) AS usage_count
    FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
    GROUP BY screenName
  ),
  usage_week AS (
    SELECT
      screenName,
      COUNT(DISTINCT driverId) AS usage_count
    FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @wStart AND @reportDate
    GROUP BY screenName
  ),
  usage_month AS (
    SELECT
      screenName,
      COUNT(DISTINCT driverId) AS usage_count
    FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    GROUP BY screenName
  )
  SELECT
    sm.feature_name,
    sm.screen_name,
    COALESCE(up.usage_count, 0) AS usage_prev,
    COALESCE(uw.usage_count, 0) AS usage_week,
    COALESCE(um.usage_count, 0) AS usage_month
  FROM screen_mapping sm
  LEFT JOIN usage_prev up ON sm.screen_name = up.screenName
  LEFT JOIN usage_week uw ON sm.screen_name = uw.screenName
  LEFT JOIN usage_month um ON sm.screen_name = um.screenName
  ORDER BY usage_month DESC;
`;

async function build(reportDate) {
  const wStart = weekStartMonday(reportDate);
  const mStart = monthStart(reportDate);

  let rows = [];
  try {
    rows = await query(q, { reportDate, wStart, mStart });
  } catch (e) {
    console.error(`  app_usage — query failed: ${e.message}`);
  }

  const metrics = [];

  rows.forEach((r, i) => {
    const feature = r.feature_name || '(unknown)';
    const prev = Number(r.usage_prev || 0);
    const week = Number(r.usage_week || 0);
    const month = Number(r.usage_month || 0);

    metrics.push({
      reportName: REPORT_NAME,
      section: 'usage_data',
      metricKey: `prev_day_count`,
      metricLabel: feature,
      value: prev,
      priorValue: i + 1, // Store rank
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'usage_data',
      metricKey: `this_week_count`,
      metricLabel: feature,
      value: week,
      priorValue: i + 1,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'usage_data',
      metricKey: `this_month_count`,
      metricLabel: feature,
      value: month,
      priorValue: i + 1,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
