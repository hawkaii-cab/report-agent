// Top 25 Routes — customer-demanded (from v_customer_routes_daily) and driver-demanded (from v_driver_routes).
// Single-day snapshot for reportDate. No trend series — data is tabular only.
const { query, pctDelta } = require('./lib');

const REPORT_NAME = 'routes';

function titleCase(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('-');
}

function formatDriverRoute(str) {
  if (!str) return '';
  return str
    .split('-')
    .map((part) => titleCase(part.trim()))
    .join('-');
}

async function build(reportDate) {
  // --- Customer Demanded Routes (Top 25) ---
  // Rank by tripCount per (fromCity-toCity) on reportDate from view.
  const customerRows = await query(
    `SELECT fromCity, toCity, tripCount
     FROM \`bwi-cabswalle.reporting.v_customer_routes_daily\`
     WHERE istDate = DATE(@d)
     ORDER BY tripCount DESC
     LIMIT 25`,
    { d: reportDate }
  );

  // Total trips on reportDate (for % calculation)
  const totalTripsRows = await query(
    `SELECT SUM(tripCount) AS total
     FROM \`bwi-cabswalle.reporting.v_customer_routes_daily\`
     WHERE istDate = DATE(@d)`,
    { d: reportDate }
  );
  const totalTrips = Number(totalTripsRows[0]?.total || 0);

  // --- Driver Demanded Routes (Top 25) ---
  // Rank by driverCount per route value from view.
  let driverRows;
  try {
    driverRows = await query(
      `SELECT route, driverCount
       FROM \`bwi-cabswalle.reporting.v_driver_routes\`
       WHERE istDate = DATE(@d)
       ORDER BY driverCount DESC
       LIMIT 25`,
      { d: reportDate }
    );
  } catch (e) {
    console.error(`  routes — v_driver_routes query failed: ${e.message}`);
    driverRows = [];
  }

  // Total distinct drivers in v_driver_routes (for % calculation)
  let totalDrivers = 0;
  try {
    const totalDriverRows = await query(
      `SELECT SUM(driverCount) AS total
       FROM \`bwi-cabswalle.reporting.v_driver_routes\`
       WHERE istDate = DATE(@d)`,
      { d: reportDate }
    );
    totalDrivers = Number(totalDriverRows[0]?.total || 0);
  } catch (e) {
    // If the count query fails, we already have driverRows = []
  }

  // --- Build metrics ---
  const metrics = [];

  // Customer routes: stored as metrics with a naming convention
  customerRows.forEach((r, i) => {
    const route = `${titleCase(r.fromCity)}-${titleCase(r.toCity)}`;
    const count = Number(r.tripCount || 0);
    const pct = totalTrips ? (count / totalTrips * 100) : 0;
    metrics.push({
      reportName: REPORT_NAME,
      section: 'customer_routes',

      metricKey: `customer_route_${i + 1}`,
      metricLabel: route,
      value: count,
      priorValue: i + 1, // rank
      pctDelta: pct,     // pctOfTotal
      unit: 'count',
      insightText: null,
    });
  });

  // Driver routes
  driverRows.forEach((r, i) => {
    const route = formatDriverRoute(r.route) || '(unknown)';
    const count = Number(r.driverCount || 0);
    const pct = totalDrivers ? (count / totalDrivers * 100) : 0;
    metrics.push({
      reportName: REPORT_NAME,
      section: 'driver_routes',
      metricKey: `driver_route_${i + 1}`,
      metricLabel: route,
      value: count,
      priorValue: i + 1, // rank
      pctDelta: pct,     // pctOfTotal
      unit: 'count',
      insightText: null,
    });
  });

  // No trend series for routes (single-day snapshot)
  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
