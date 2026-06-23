const { query, weekStartMonday, monthStart, addDays, addMonths } = require('./lib');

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
  const wStart = weekStartMonday(reportDate);
  const wEnd = addDays(wStart, 6);
  const mStart = monthStart(reportDate);
  const nextMonthStart = addMonths(mStart, 1);
  const mEnd = addDays(nextMonthStart, -1);

  const qCombined = `
    WITH prev_day AS (
      SELECT *
      FROM \`bwi-cabswalle.reporting.v_guaranteed_bookings_combined\`
      WHERE created_at = @reportDate
    ),
    week_range AS (
      SELECT
        COUNT(DISTINCT tripId) AS bookings,
        COUNT(DISTINCT IF(status = 'pending', tripId, NULL)) AS pending,
        COUNT(DISTINCT IF(status = 'paid', tripId, NULL)) AS paid,
        COUNT(DISTINCT IF(status = 'driverAssigned', tripId, NULL)) AS driver_assigned,
        COUNT(DISTINCT IF(status = 'tripLocked', tripId, NULL)) AS trip_locked,
        COUNT(DISTINCT IF(status = 'started', tripId, NULL)) AS trip_started,
        COUNT(DISTINCT IF(status = 'completed', tripId, NULL)) AS trip_completed,
        COUNT(DISTINCT IF(status IN ('cancelled', 'cancelledByDriver', 'cancelledByCustomer'), tripId, NULL)) AS cancelled_trips
      FROM \`bwi-cabswalle.businessDataset.guaranteedTrips\`
      WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @wStart AND @wEnd
        AND isTest IS NOT TRUE
    ),
    month_range AS (
      SELECT
        COUNT(DISTINCT tripId) AS bookings,
        COUNT(DISTINCT IF(status = 'pending', tripId, NULL)) AS pending,
        COUNT(DISTINCT IF(status = 'paid', tripId, NULL)) AS paid,
        COUNT(DISTINCT IF(status = 'driverAssigned', tripId, NULL)) AS driver_assigned,
        COUNT(DISTINCT IF(status = 'tripLocked', tripId, NULL)) AS trip_locked,
        COUNT(DISTINCT IF(status = 'started', tripId, NULL)) AS trip_started,
        COUNT(DISTINCT IF(status = 'completed', tripId, NULL)) AS trip_completed,
        COUNT(DISTINCT IF(status IN ('cancelled', 'cancelledByDriver', 'cancelledByCustomer'), tripId, NULL)) AS cancelled_trips
      FROM \`bwi-cabswalle.businessDataset.guaranteedTrips\`
      WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @mEnd
        AND isTest IS NOT TRUE
    )
    SELECT 
      (SELECT bookings FROM prev_day) AS bookings_prev,
      (SELECT pending FROM prev_day) AS pending_prev,
      (SELECT paid FROM prev_day) AS paid_prev,
      (SELECT driver_assigned FROM prev_day) AS driver_assigned_prev,
      (SELECT trip_locked FROM prev_day) AS trip_locked_prev,
      (SELECT trip_started FROM prev_day) AS trip_started_prev,
      (SELECT trip_completed FROM prev_day) AS trip_completed_prev,
      (SELECT cancelled_trips FROM prev_day) AS cancelled_trips_prev,
 
      (SELECT bookings FROM week_range) AS bookings_week,
      (SELECT pending FROM week_range) AS pending_week,
      (SELECT paid FROM week_range) AS paid_week,
      (SELECT driver_assigned FROM week_range) AS driver_assigned_week,
      (SELECT trip_locked FROM week_range) AS trip_locked_week,
      (SELECT trip_started FROM week_range) AS trip_started_week,
      (SELECT trip_completed FROM week_range) AS trip_completed_week,
      (SELECT cancelled_trips FROM week_range) AS cancelled_trips_week,
 
      (SELECT bookings FROM month_range) AS bookings_month,
      (SELECT pending FROM month_range) AS pending_month,
      (SELECT paid FROM month_range) AS paid_month,
      (SELECT driver_assigned FROM month_range) AS driver_assigned_month,
      (SELECT trip_locked FROM month_range) AS trip_locked_month,
      (SELECT trip_started FROM month_range) AS trip_started_month,
      (SELECT trip_completed FROM month_range) AS trip_completed_month,
      (SELECT cancelled_trips FROM month_range) AS cancelled_trips_month
  `;

  try {
    rowsCombined = await query(qCombined, { reportDate, wStart, wEnd, mStart, mEnd });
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

  let r = {};
  if (rowsCombined && rowsCombined.length > 0) {
    r = rowsCombined[0];
  }

  const metricsMap = [
    { keyPrefix: 'bookings', label: 'Bookings' },
    { keyPrefix: 'pending', label: 'Pending' },
    { keyPrefix: 'paid', label: 'Paid' },
    { keyPrefix: 'driver_assigned', label: 'Driver Assigned' },
    { keyPrefix: 'trip_locked', label: 'Trip Locked' },
    { keyPrefix: 'trip_started', label: 'Trip Started' },
    { keyPrefix: 'trip_completed', label: 'Trip Completed' },
    { keyPrefix: 'cancelled_trips', label: 'Cancelled Trips' }
  ];

  metricsMap.forEach((m, idx) => {
    ['prev', 'week', 'month'].forEach((timeframe) => {
      const val = Number(r[`${m.keyPrefix}_${timeframe}`] || 0);
      metrics.push({
        reportName: REPORT_NAME,
        section: 'bookings_bifurcation',
        metricKey: `${m.keyPrefix}_${timeframe}`,
        metricLabel: m.label,
        value: val,
        priorValue: idx + 1, // Store rank
        pctDelta: null,
        unit: 'count',
        insightText: null,
      });
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
