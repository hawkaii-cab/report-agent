// Weekly Revenue — ISO-week mirror of reports/revenue.js. Composites the weekly subscription,
// booking and suvidha-net views; all /1.18 for pre-GST net revenue.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'revenue';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    // Spine is generated, not taken from the subscription view — see reports/revenue.js.
    'WITH spine AS ( ' +
    '  SELECT wk AS weekStart ' +
    '  FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@start), DATE(@end), INTERVAL 1 WEEK)) AS wk ' +
    ') ' +
    'SELECT ' +
    '  CAST(sp.weekStart AS STRING) AS weekStart, ' +
    '  IFNULL(s.revenue, 0) AS subscription_revenue, ' +
    '  IFNULL(b.booking_revenue, 0) AS booking_revenue, ' +
    '  IFNULL(su.net_revenue, 0) AS suvidha_revenue, ' +
    '  IFNULL(gt.guaranteed_revenue, 0) AS guaranteed_revenue ' +
    'FROM spine sp ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_subscription_weekly` s ON s.weekStart = sp.weekStart ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_booking_weekly` b ON b.weekStart = sp.weekStart ' +
    'LEFT JOIN ( ' +
    '  SELECT weekStart, SUM(net_revenue) AS net_revenue ' +
    '  FROM `bwi-cabswalle.reporting.v_suvidha_weekly` GROUP BY weekStart ' +
    ') su ON su.weekStart = sp.weekStart ' +
    'LEFT JOIN ( ' +
    '  SELECT DATE_TRUNC(DATE(createdAt, \'Asia/Kolkata\'), WEEK(MONDAY)) AS weekStart, SUM(advanceAmount) AS guaranteed_revenue ' +
    '  FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    '  WHERE status = \'completed\' ' +
    '  GROUP BY weekStart ' +
    ') gt ON gt.weekStart = sp.weekStart ' +
    'ORDER BY sp.weekStart',
    { start: weeks[0], end: cur }
  );

  const day = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const parts = (ws) => {
    const d = day(ws);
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
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_revenue', pointDate: ws, value: parts(ws).total });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
