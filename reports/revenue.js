// Report — Revenue: cabswale's net revenue from subscription + booking + suvidha
// (amount minus suvidhaTax) per IST day, composited from existing source views.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'revenue';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT ' +
    '  CAST(s.istDate AS STRING) AS istDate, ' +
    '  s.revenue AS subscription_revenue, ' +
    '  IFNULL(b.booking_revenue, 0) AS booking_revenue, ' +
    '  IFNULL(su.net_revenue, 0) AS suvidha_revenue, ' +
    '  IFNULL(gt.guaranteed_revenue, 0) AS guaranteed_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_subscription_daily` s ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_booking_daily` b ON s.istDate = b.istDate ' +
    'LEFT JOIN ( ' +
    '  SELECT istDate, SUM(amount - IFNULL(suvidhaTaxPayments, 0)) AS net_revenue ' +
    '  FROM `bwi-cabswalle.reporting.v_collection_daily` ' +
    "  WHERE category = 'suvidha' GROUP BY istDate " +
    ') su ON s.istDate = su.istDate ' +
    'LEFT JOIN ( ' +
    '  SELECT DATE(createdAt, \'Asia/Kolkata\') AS istDate, SUM(advanceAmount) AS guaranteed_revenue ' +
    '  FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    '  WHERE status = \'completed\' ' +
    '  GROUP BY istDate ' +
    ') gt ON s.istDate = gt.istDate ' +
    'WHERE s.istDate BETWEEN DATE(@start) AND DATE(@d) ' +
    'ORDER BY s.istDate',
    { start: windowStart, d: reportDate }
  );

  const day = (ds) => rows.find((r) => r.istDate === ds) || {};

  const sub = Number(day(reportDate).subscription_revenue || 0) / 1.18;
  const book = Number(day(reportDate).booking_revenue || 0) / 1.18;
  const suv = Number(day(reportDate).suvidha_revenue || 0) / 1.18;
  const gt = Number(day(reportDate).guaranteed_revenue || 0) / 1.18;
  const total = sub + book + suv + gt;

  const subPrior = Number(day(prior).subscription_revenue || 0) / 1.18;
  const bookPrior = Number(day(prior).booking_revenue || 0) / 1.18;
  const suvPrior = Number(day(prior).suvidha_revenue || 0) / 1.18;
  const gtPrior = Number(day(prior).guaranteed_revenue || 0) / 1.18;
  const totalPrior = subPrior + bookPrior + suvPrior + gtPrior;

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline', 'total_revenue', 'Total Revenue', total, totalPrior, 'inr'),
    mk('breakdown', 'rev_subscription_revenue', 'Subscription Revenue', sub, subPrior, 'inr'),
    mk('breakdown', 'rev_booking_revenue', 'Booking Revenue', book, bookPrior, 'inr'),
    mk('breakdown', 'rev_suvidha_revenue', 'Suvidha Revenue', suv, suvPrior, 'inr'),
    mk('breakdown', 'rev_guaranteed_trips_revenue', 'Guaranteed Trips Revenue', gt, gtPrior, 'inr'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    const d = day(ds);
    const s = Number(d.subscription_revenue || 0) / 1.18;
    const b = Number(d.booking_revenue || 0) / 1.18;
    const sv = Number(d.suvidha_revenue || 0) / 1.18;
    const g = Number(d.guaranteed_revenue || 0) / 1.18;
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_revenue', pointDate: ds, value: s + b + sv + g });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
