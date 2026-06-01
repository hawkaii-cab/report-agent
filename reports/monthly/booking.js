// Monthly Booking — calendar-month mirror of reports/booking.js. booking_revenue raw -> /1.18.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'booking';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, booking_revenue, trips_phone_exchange ' +
    'FROM `bwi-cabswalle.reporting.v_booking_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const val = (ms, f) => {
    const raw = Number(day(ms)[f] || 0);
    return f === 'booking_revenue' ? raw / 1.18 : raw;
  };

  const mk = (section, key, label, unit, f) => {
    const value = val(cur, f);
    const priorValue = val(prior, f);
    return { reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null };
  };

  const metrics = [
    mk('headline',  'booking_revenue',      'Booking Revenue',           'inr',   'booking_revenue'),
    mk('breakdown', 'trips_phone_exchange', 'Trips with Phone Exchange', 'count', 'trips_phone_exchange'),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'booking_revenue',      pointDate: ms, value: val(ms, 'booking_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_phone_exchange', pointDate: ms, value: val(ms, 'trips_phone_exchange') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
