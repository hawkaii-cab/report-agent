const { query } = require('./lib');

const REPORT_NAME = 'guaranteed_trips';

async function build(reportDate) {
  let rows = [];
  try {
    // Uses the new reporting view: v_guaranteed_trips
    rows = await query(
      `SELECT *
       FROM \`bwi-cabswalle.reporting.v_guaranteed_trips\`
       WHERE created_at = @reportDate`,
      { reportDate }
    );
  } catch (e) {
    console.error(`  guaranteed_trips (1) — query failed: ${e.message}`);
  }

  let rowsCombined = [];
  try {
    rowsCombined = await query(
      `SELECT *
       FROM \`bwi-cabswalle.reporting.v_guaranteed_bookings_combined\``
    );
  } catch (e) {
    console.error(`  guaranteed_trips — query failed: ${e.message}`);
  }

  const metrics = [];

  if (rows && rows.length > 0) {
    const r = rows[0];
    const total = Number(r.total_created_trips || 0);
    const today = Number(r.today_trips || 0);
    const tomorrow = Number(r.tomorrow_trips || 0);
    const future = Number(r.future_trips || 0);

    metrics.push({
      reportName: REPORT_NAME,
      section: 'trips_data',
      metricKey: `total_created_trips`,
      metricLabel: "Total Trip Created",
      value: total,
      priorValue: 1, 
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    metrics.push({
      reportName: REPORT_NAME,
      section: 'trips_data',
      metricKey: `today_trips`,
      metricLabel: "Today Trips",
      value: today,
      priorValue: 2, 
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'trips_data',
      metricKey: `tomorrow_trips`,
      metricLabel: "Tomorrow Trips",
      value: tomorrow,
      priorValue: 3,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'trips_data',
      metricKey: `future_trips`,
      metricLabel: "Future Trips",
      value: future,
      priorValue: 4,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
  }

  if (rowsCombined && rowsCombined.length > 0) {
    const r = rowsCombined[0];
    const metricsMap = [
      { keyPrefix: 'bookings', label: 'Bookings' },
      { keyPrefix: 'driver_assigned', label: 'Driver Assigned' },
      { keyPrefix: 'trip_started', label: 'Trip Started' },
      { keyPrefix: 'trip_completed', label: 'Trip Completed' },
      { keyPrefix: 'cancelled_before_60', label: 'Trips Cancelled Before 60 Min' },
      { keyPrefix: 'cancelled_within_60', label: 'Trips Cancelled After 60 Min' }
    ];

    metricsMap.forEach((m, idx) => {
      ['prev', 'week', 'month'].forEach((timeframe) => {
        metrics.push({
          reportName: REPORT_NAME,
          section: 'bookings_bifurcation',
          metricKey: `${m.keyPrefix}_${timeframe}`,
          metricLabel: m.label,
          value: Number(r[`${m.keyPrefix}_${timeframe}`] || 0),
          priorValue: idx + 1, // Store rank
          pctDelta: null,
          unit: 'count',
          insightText: null,
        });
      });
    });
  }

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
