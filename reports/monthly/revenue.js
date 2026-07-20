// Monthly Revenue — calendar-month mirror of reports/revenue.js. Composites the monthly subscription,
// booking and suvidha-net views; all /1.18 for pre-GST net revenue.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'revenue';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    // Spine is generated, not taken from the subscription view — see reports/revenue.js.
    'WITH spine AS ( ' +
    '  SELECT mo AS monthStart ' +
    '  FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@start), DATE(@end), INTERVAL 1 MONTH)) AS mo ' +
    ') ' +
    'SELECT ' +
    '  CAST(sp.monthStart AS STRING) AS monthStart, ' +
    '  IFNULL(s.revenue, 0) AS subscription_revenue, ' +
    '  IFNULL(b.booking_revenue, 0) AS booking_revenue, ' +
    '  IFNULL(su.net_revenue, 0) AS suvidha_revenue, ' +
    '  IFNULL(gt.guaranteed_revenue, 0) AS guaranteed_revenue ' +
    'FROM spine sp ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_subscription_monthly` s ON s.monthStart = sp.monthStart ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_booking_monthly` b ON b.monthStart = sp.monthStart ' +
    'LEFT JOIN ( ' +
    '  SELECT monthStart, SUM(net_revenue) AS net_revenue ' +
    '  FROM `bwi-cabswalle.reporting.v_suvidha_monthly` GROUP BY monthStart ' +
    ') su ON su.monthStart = sp.monthStart ' +
    'LEFT JOIN ( ' +
    '  SELECT DATE_TRUNC(DATE(createdAt, \'Asia/Kolkata\'), MONTH) AS monthStart, SUM(advanceAmount) AS guaranteed_revenue ' +
    '  FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    '  WHERE status = \'completed\' ' +
    '  GROUP BY monthStart ' +
    ') gt ON gt.monthStart = sp.monthStart ' +
    'ORDER BY sp.monthStart',
    { start: months[0], end: cur }
  );

  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const parts = (ms) => {
    const d = day(ms);
    const sub = Number(d.subscription_revenue || 0) / 1.18;
    const book = Number(d.booking_revenue || 0) / 1.18;
    const suv = Number(d.suvidha_revenue || 0);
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
