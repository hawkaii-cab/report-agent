const { query } = require('./lib');

const REPORT_NAME = 'guaranteed_booking_routes';

async function build(reportDate) {
  let rows = [];
  try {
    rows = await query(
      `SELECT route, prev_day_count, this_week_count, this_month_count 
       FROM \`bwi-cabswalle.reporting.v_guaranteed_booking_routes_combined\`
       ORDER BY this_month_count DESC`
    );
  } catch (e) {
    console.error(`  guaranteed_booking_routes — query failed: ${e.message}`);
  }

  const top25 = rows.slice(0, 25);
  const others = rows.slice(25);

  let prevSum = 0, weekSum = 0, monthSum = 0;
  others.forEach(r => {
    prevSum += Number(r.prev_day_count || 0);
    weekSum += Number(r.this_week_count || 0);
    monthSum += Number(r.this_month_count || 0);
  });

  const finalRows = [...top25];
  if (others.length > 0) {
    finalRows.push({
      route: 'Others',
      prev_day_count: prevSum,
      this_week_count: weekSum,
      this_month_count: monthSum
    });
  }

  const metrics = [];

  finalRows.forEach((r, i) => {
    const route = r.route || '(unknown)';
    const prev = Number(r.prev_day_count || 0);
    const week = Number(r.this_week_count || 0);
    const month = Number(r.this_month_count || 0);

    // Save as separate metric records per column per route
    metrics.push({
      reportName: REPORT_NAME,
      section: 'routes_data',
      metricKey: `prev_day_count`,
      metricLabel: route,
      value: prev,
      priorValue: i + 1, // Store rank here
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'routes_data',
      metricKey: `this_week_count`,
      metricLabel: route,
      value: week,
      priorValue: i + 1,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'routes_data',
      metricKey: `this_month_count`,
      metricLabel: route,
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
