// Weekly Booking — ISO-week mirror of reports/booking.js. booking_revenue raw -> /1.18.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'booking';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, booking_revenue, trips_phone_exchange ' +
    'FROM `bwi-cabswalle.reporting.v_booking_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const day = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const val = (ws, f) => {
    const raw = Number(day(ws)[f] || 0);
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
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'booking_revenue',      pointDate: ws, value: val(ws, 'booking_revenue') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'trips_phone_exchange', pointDate: ws, value: val(ws, 'trips_phone_exchange') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
