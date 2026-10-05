const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'trips';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(month_start_date AS STRING) AS monthStart, created_trips, customers_creating_trips, confirmed_trips, connected_trips, one_way_trips, round_trips, missed_trips, tried_trips, google_ads_trips, organic_trips ' +
    'FROM `bwi-cabswalle.reporting.v_trips_monthly` ' +
    'WHERE month_start_date BETWEEN DATE(@start) AND DATE(@end) ' +
    'ORDER BY month_start_date',
    { start: months[0], end: cur }
  );

  const expRows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, google_ads FROM `bwi-cabswalle.reporting.v_expense_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );

  const tripsMonth = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const expMonth = (ms) => expRows.find((r) => r.monthStart === ms) || {};

  const tripsCreated = (ms) => Number(tripsMonth(ms).created_trips || 0);
  const customersCreatingTrips = (ms) => Number(tripsMonth(ms).customers_creating_trips || 0);
  const tripsConfirmed = (ms) => Number(tripsMonth(ms).confirmed_trips || 0);
  const connectedTrips = (ms) => Number(tripsMonth(ms).connected_trips || 0);
  const oneWay = (ms) => Number(tripsMonth(ms).one_way_trips || 0);
  const roundTrip = (ms) => Number(tripsMonth(ms).round_trips || 0);
  const missedTrips = (ms) => Number(tripsMonth(ms).missed_trips || 0);
  const triedTrips = (ms) => Number(tripsMonth(ms).tried_trips || 0);
  // Attribution split of trips created — organic is the residual (created - Google Ads).
  const googleAdsTrips = (ms) => Number(tripsMonth(ms).google_ads_trips || 0);
  const organicTrips = (ms) => Number(tripsMonth(ms).organic_trips || 0);

  const googleAds = (ms) => Number(expMonth(ms).google_ads || 0);
  const leadCost = (ms) => tripsCreated(ms) ? googleAds(ms) / tripsCreated(ms) : 0;
  const tripCost = (ms) => tripsConfirmed(ms) ? googleAds(ms) / tripsConfirmed(ms) : 0;

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline', 'trips_created', 'Trips Created', tripsCreated(cur), tripsCreated(prior), 'count'),
    mk('headline', 'customers_creating_trips', 'Customers Creating Trips', customersCreatingTrips(cur), customersCreatingTrips(prior), 'count'),
    mk('headline', 'trips_confirmed', 'Trips Confirmed', tripsConfirmed(cur), tripsConfirmed(prior), 'count'),
    mk('headline', 'lead_cost', 'Lead Cost', leadCost(cur), leadCost(prior), 'inr'),
    mk('headline', 'trip_cost', 'Trip Cost', tripCost(cur), tripCost(prior), 'inr'),
    mk('breakdown', 'google_ads_trips', 'Google Ads Trips', googleAdsTrips(cur), googleAdsTrips(prior), 'count'),
    mk('breakdown', 'organic_trips', 'Organic Trips', organicTrips(cur), organicTrips(prior), 'count'),
    mk('breakdown', 'one_way_trips', 'One-Way Trips', oneWay(cur), oneWay(prior), 'count'),
    mk('breakdown', 'round_trips', 'Round Trips', roundTrip(cur), roundTrip(prior), 'count'),
    mk('breakdown', 'missed_trips', 'Missed Trips', missedTrips(cur), missedTrips(prior), 'count'),
    mk('breakdown', 'tried_trips', 'Tried Trips', triedTrips(cur), triedTrips(prior), 'count'),
    mk('breakdown', 'connected_trips', 'Connected Trips', connectedTrips(cur), connectedTrips(prior), 'count'),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_created', pointDate: ms, value: tripsCreated(ms) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'customers_creating_trips', pointDate: ms, value: customersCreatingTrips(ms) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_confirmed', pointDate: ms, value: tripsConfirmed(ms) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'lead_cost', pointDate: ms, value: leadCost(ms) });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trip_cost', pointDate: ms, value: tripCost(ms) });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
