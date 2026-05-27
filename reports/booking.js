// Report 3 — Booking Revenue: booking-confirmation fee revenue (IST day) and the count
// of trips with a phone-number exchange. Source: businessDataset.TripsConfirmed.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'booking';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, booking_revenue, trips_phone_exchange ' +
    'FROM `bwi-cabswalle.reporting.v_booking_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const day = (ds) => rows.find((r) => r.istDate === ds) || {};
  const val = (ds, f) => {
    const raw = Number(day(ds)[f] || 0);
    return f === 'booking_revenue' ? raw / 1.18 : raw;
  };

  const mk = (section, key, label, unit, f) => {
    const value = val(reportDate, f);
    const priorValue = val(prior, f);
    return { reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null };
  };

  const metrics = [
    mk('headline',  'booking_revenue',      'Booking Revenue',           'inr',   'booking_revenue'),
    mk('breakdown', 'trips_phone_exchange', 'Trips with Phone Exchange', 'count', 'trips_phone_exchange'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'booking_revenue',      pointDate: ds, value: val(ds, 'booking_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_phone_exchange', pointDate: ds, value: val(ds, 'trips_phone_exchange') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
