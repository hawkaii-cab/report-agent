const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'trips';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(week_start_date AS STRING) AS weekStart, created_trips, customers_creating_trips, confirmed_trips, connected_trips, one_way_trips, round_trips, missed_trips, tried_trips, google_ads_trips, organic_trips ' +
    'FROM `bwi-cabswalle.reporting.v_trips_weekly` ' +
    'WHERE week_start_date BETWEEN DATE(@start) AND DATE(@end) ' +
    'ORDER BY week_start_date',
    { start: weeks[0], end: cur }
  );

  const expRows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, google_ads FROM `bwi-cabswalle.reporting.v_expense_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );

  const tripsWeek = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const expWeek = (ws) => expRows.find((r) => r.weekStart === ws) || {};

  const tripsCreated = (ws) => Number(tripsWeek(ws).created_trips || 0);
  const customersCreatingTrips = (ws) => Number(tripsWeek(ws).customers_creating_trips || 0);
  const tripsConfirmed = (ws) => Number(tripsWeek(ws).confirmed_trips || 0);
  const connectedTrips = (ws) => Number(tripsWeek(ws).connected_trips || 0);
  const oneWay = (ws) => Number(tripsWeek(ws).one_way_trips || 0);
  const roundTrip = (ws) => Number(tripsWeek(ws).round_trips || 0);
  const missedTrips = (ws) => Number(tripsWeek(ws).missed_trips || 0);
  const triedTrips = (ws) => Number(tripsWeek(ws).tried_trips || 0);
  // Attribution split of trips created — organic is the residual (created - Google Ads).
  const googleAdsTrips = (ws) => Number(tripsWeek(ws).google_ads_trips || 0);
  const organicTrips = (ws) => Number(tripsWeek(ws).organic_trips || 0);

  const googleAds = (ws) => Number(expWeek(ws).google_ads || 0);
  const leadCost = (ws) => tripsCreated(ws) ? googleAds(ws) / tripsCreated(ws) : 0;
  const tripCost = (ws) => tripsConfirmed(ws) ? googleAds(ws) / tripsConfirmed(ws) : 0;

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline',  'trips_created',   'Trips Created',   tripsCreated(cur),   tripsCreated(prior),   'count'),
    mk('headline',  'customers_creating_trips', 'Customers Creating Trips', customersCreatingTrips(cur), customersCreatingTrips(prior), 'count'),
    mk('headline',  'trips_confirmed', 'Trips Confirmed', tripsConfirmed(cur), tripsConfirmed(prior), 'count'),
    mk('headline',  'lead_cost',       'Lead Cost',       leadCost(cur),       leadCost(prior),       'inr'),
    mk('headline',  'trip_cost',       'Trip Cost',       tripCost(cur),       tripCost(prior),       'inr'),
    mk('breakdown', 'google_ads_trips','Google Ads Trips',googleAdsTrips(cur), googleAdsTrips(prior), 'count'),
    mk('breakdown', 'organic_trips',   'Organic Trips',   organicTrips(cur),   organicTrips(prior),   'count'),
    mk('breakdown', 'one_way_trips',   'One-Way Trips',   oneWay(cur),         oneWay(prior),         'count'),
    mk('breakdown', 'round_trips',     'Round Trips',     roundTrip(cur),      roundTrip(prior),      'count'),
    mk('breakdown', 'missed_trips',    'Missed Trips',    missedTrips(cur),    missedTrips(prior),    'count'),
    mk('breakdown', 'tried_trips',     'Tried Trips',     triedTrips(cur),     triedTrips(prior),     'count'),
    mk('breakdown', 'connected_trips', 'Connected Trips', connectedTrips(cur), connectedTrips(prior), 'count'),
  ];

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_created',   pointDate: ws, value: tripsCreated(ws) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'customers_creating_trips', pointDate: ws, value: customersCreatingTrips(ws) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_confirmed', pointDate: ws, value: tripsConfirmed(ws) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'lead_cost',       pointDate: ws, value: leadCost(ws) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trip_cost',       pointDate: ws, value: tripCost(ws) });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
