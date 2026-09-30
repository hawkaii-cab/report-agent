// Trips Analytics — trips created, trips confirmed, lead cost, trip cost,
// one-way/round-trip breakdown. Sources: v_trips_daily + v_expense_daily.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'trips';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  // Trips data from modified v_trips_daily SQL view
  const tripsRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, created_trips, customers_creating_trips, confirmed_trips, connected_trips, one_way_trips, round_trips, missed_trips, tried_trips, google_ads_trips, organic_trips ' +
    'FROM `bwi-cabswalle.reporting.v_trips_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  // Google Ads spend (for lead cost / trip cost)
  const expenseRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, google_ads ' +
    'FROM `bwi-cabswalle.reporting.v_expense_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  // Lookup helpers
  const tripsDay = (ds) => tripsRows.find((r) => r.istDate === ds) || {};
  const expDay = (ds) => expenseRows.find((r) => r.istDate === ds) || {};

  const tripsCreated = (ds) => Number(tripsDay(ds).created_trips || 0);
  const customersCreatingTrips = (ds) => Number(tripsDay(ds).customers_creating_trips || 0);
  const tripsConfirmed = (ds) => Number(tripsDay(ds).confirmed_trips || 0);
  const connectedTrips = (ds) => Number(tripsDay(ds).connected_trips || 0);
  const oneWay = (ds) => Number(tripsDay(ds).one_way_trips || 0);
  const roundTrip = (ds) => Number(tripsDay(ds).round_trips || 0);
  const missedTrips = (ds) => Number(tripsDay(ds).missed_trips || 0);
  const triedTrips = (ds) => Number(tripsDay(ds).tried_trips || 0);
  // Attribution split of trips created. Only trips carrying attribution_trafficSource =
  // google_ads count as paid; organic is the residual (created - Google Ads), so trips with
  // no attribution recorded fall into organic. Attribution capture began 2026-09-01, so
  // every earlier day reports 0 Google Ads / 100% organic.
  const googleAdsTrips = (ds) => Number(tripsDay(ds).google_ads_trips || 0);
  const organicTrips = (ds) => Number(tripsDay(ds).organic_trips || 0);
  const googleAds = (ds) => Number(expDay(ds).google_ads || 0);
  const leadCost = (ds) => tripsCreated(ds) ? googleAds(ds) / tripsCreated(ds) : 0;
  const tripCost = (ds) => tripsConfirmed(ds) ? googleAds(ds) / tripsConfirmed(ds) : 0;

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    // Headline Section
    mk('headline',  'trips_created',   'Trips Created',   tripsCreated(reportDate),   tripsCreated(prior),   'count'),
    mk('headline',  'trips_confirmed', 'Trips Confirmed', tripsConfirmed(reportDate), tripsConfirmed(prior), 'count'),
    mk('headline',  'lead_cost',       'Lead Cost',       leadCost(reportDate),       leadCost(prior),       'inr'),
    mk('headline',  'trip_cost',       'Trip Cost',       tripCost(reportDate),       tripCost(prior),       'inr'),

    // Breakdown Section (Bifurcation Table)
    mk('breakdown', 'trips_created',   'Trips Created',   tripsCreated(reportDate),   tripsCreated(prior),   'count'),
    mk('breakdown', 'customers_creating_trips', 'Customers Creating Trips', customersCreatingTrips(reportDate), customersCreatingTrips(prior), 'count'),
    mk('breakdown', 'trips_confirmed', 'Trips Confirmed', tripsConfirmed(reportDate), tripsConfirmed(prior), 'count'),
    mk('breakdown', 'lead_cost',       'Lead Cost',       leadCost(reportDate),       leadCost(prior),       'inr'),
    mk('breakdown', 'trip_cost',       'Trip Cost',       tripCost(reportDate),       tripCost(prior),       'inr'),
    mk('breakdown', 'google_ads_trips','Google Ads Trips',googleAdsTrips(reportDate), googleAdsTrips(prior), 'count'),
    mk('breakdown', 'organic_trips',   'Organic Trips',   organicTrips(reportDate),   organicTrips(prior),   'count'),
    mk('breakdown', 'one_way_trips',   'One-Way Trips',   oneWay(reportDate),         oneWay(prior),         'count'),
    mk('breakdown', 'round_trips',     'Round Trips',     roundTrip(reportDate),      roundTrip(prior),      'count'),
    mk('breakdown', 'missed_trips',    'Missed Trips',    missedTrips(reportDate),    missedTrips(prior),    'count'),
    mk('breakdown', 'tried_trips',     'Tried Trips',     triedTrips(reportDate),     triedTrips(prior),     'count'),
    mk('breakdown', 'connected_trips', 'Connected Trips', connectedTrips(reportDate), connectedTrips(prior), 'count'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_created',   pointDate: ds, value: tripsCreated(ds) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'customers_creating_trips', pointDate: ds, value: customersCreatingTrips(ds) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_confirmed', pointDate: ds, value: tripsConfirmed(ds) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'lead_cost',       pointDate: ds, value: leadCost(ds) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trip_cost',       pointDate: ds, value: tripCost(ds) });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
