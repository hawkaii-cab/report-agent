// Monthly Revenue — calendar-month mirror of reports/revenue.js. Composites the monthly subscription,
// booking and suvidha-net views; all /1.18 for pre-GST net revenue.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'revenue';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT ' +
    '  CAST(s.monthStart AS STRING) AS monthStart, ' +
    '  s.revenue AS subscription_revenue, ' +
    '  IFNULL(b.booking_revenue, 0) AS booking_revenue, ' +
    '  IFNULL(su.net_revenue, 0) AS suvidha_revenue, ' +
    '  IFNULL(gt.guaranteed_revenue, 0) AS guaranteed_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_subscription_monthly` s ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_booking_monthly` b ON s.monthStart = b.monthStart ' +
    'LEFT JOIN ( ' +
    '  SELECT monthStart, SUM(amount - IFNULL(suvidhaTaxPayments, 0)) AS net_revenue ' +
    '  FROM `bwi-cabswalle.reporting.v_collection_monthly` ' +
    "  WHERE category = 'suvidha' GROUP BY monthStart " +
    ') su ON s.monthStart = su.monthStart ' +
    'LEFT JOIN ( ' +
    '  SELECT DATE_TRUNC(DATE(createdAt, \'Asia/Kolkata\'), MONTH) AS monthStart, SUM(advanceAmount) AS guaranteed_revenue ' +
    '  FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    '  WHERE status = \'completed\' ' +
    '  GROUP BY monthStart ' +
    ') gt ON s.monthStart = gt.monthStart ' +
    'WHERE s.monthStart BETWEEN DATE(@start) AND DATE(@end) ' +
    'ORDER BY s.monthStart',
    { start: months[0], end: cur }
  );

  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const parts = (ms) => {
    const d = day(ms);
    const sub = Number(d.subscription_revenue || 0) / 1.18;
    const book = Number(d.booking_revenue || 0) / 1.18;
    const suv = Number(d.suvidha_revenue || 0) / 1.18;
    const gt = Number(d.guaranteed_revenue || 0) / 1.18;
    return { sub, book, suv, gt, total: sub + book + suv + gt };
  };

  const c = parts(cur), p = parts(prior);
  const mk = (section, key, label, value, priorValue) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
  });

  const metrics = [
    mk('headline',  'total_revenue',            'Total Revenue',        c.total, p.total),
    mk('breakdown', 'rev_subscription_revenue', 'Subscription Revenue', c.sub,   p.sub),
    mk('breakdown', 'rev_booking_revenue',      'Booking Revenue',      c.book,  p.book),
    mk('breakdown', 'rev_suvidha_revenue',      'Suvidha Revenue',      c.suv,   p.suv),
    mk('breakdown', 'rev_guaranteed_trips_revenue', 'Guaranteed Trips Revenue', c.gt, p.gt),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_revenue', pointDate: ms, value: parts(ms).total });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
