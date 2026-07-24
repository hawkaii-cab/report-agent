const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'feature_time';

// Time-spent-per-feature analytics — the time counterpart of reports/app-usage.js
// (Feature Engagement). Same screen→feature mapping and same three periods (prev day /
// week-to-date / month-to-date), but reads production.driverAppScreenTimeEvents (which adds
// a `duration` column, in SECONDS) instead of the count-events table. Each cell is the
// AVERAGE time a driver spends on that feature = SUM(duration) / COUNT(DISTINCT driverId),
// stored as whole seconds (the renderer formats it as h/m/s).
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
  time_prev AS (
    SELECT
      screenName,
      SAFE_DIVIDE(SUM(duration), COUNT(DISTINCT driverId)) AS avg_secs
    FROM \`bwi-cabswalle.production.driverAppScreenTimeEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
    GROUP BY screenName
  ),
  time_week AS (
    SELECT
      screenName,
      SAFE_DIVIDE(SUM(duration), COUNT(DISTINCT driverId)) AS avg_secs
    FROM \`bwi-cabswalle.production.driverAppScreenTimeEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @wStart AND @reportDate
    GROUP BY screenName
  ),
  time_month AS (
    SELECT
      screenName,
      SAFE_DIVIDE(SUM(duration), COUNT(DISTINCT driverId)) AS avg_secs
    FROM \`bwi-cabswalle.production.driverAppScreenTimeEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    GROUP BY screenName
  )
  SELECT
    sm.feature_name,
    sm.screen_name,
    CAST(ROUND(COALESCE(tp.avg_secs, 0)) AS INT64) AS time_prev,
    CAST(ROUND(COALESCE(tw.avg_secs, 0)) AS INT64) AS time_week,
    CAST(ROUND(COALESCE(tm.avg_secs, 0)) AS INT64) AS time_month
  FROM screen_mapping sm
  LEFT JOIN time_prev tp ON sm.screen_name = tp.screenName
  LEFT JOIN time_week tw ON sm.screen_name = tw.screenName
  LEFT JOIN time_month tm ON sm.screen_name = tm.screenName
  ORDER BY time_month DESC;
`;

async function build(reportDate) {
  const wStart = weekStartMonday(reportDate);
  const mStart = monthStart(reportDate);

  let rows = [];
  try {
    rows = await query(q, { reportDate, wStart, mStart });
  } catch (e) {
    console.error(`  feature_time — query failed: ${e.message}`);
  }

  const metrics = [];

  rows.forEach((r, i) => {
    const feature = r.feature_name || '(unknown)';
    const prev = Number(r.time_prev || 0);
    const week = Number(r.time_week || 0);
    const month = Number(r.time_month || 0);

    metrics.push({
      reportName: REPORT_NAME, section: 'time_data', metricKey: 'prev_day_time',
      metricLabel: feature, value: prev, priorValue: i + 1, // priorValue stores the rank
      pctDelta: null, unit: 'seconds', insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME, section: 'time_data', metricKey: 'this_week_time',
      metricLabel: feature, value: week, priorValue: i + 1,
      pctDelta: null, unit: 'seconds', insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME, section: 'time_data', metricKey: 'this_month_time',
      metricLabel: feature, value: month, priorValue: i + 1,
      pctDelta: null, unit: 'seconds', insightText: null,
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
