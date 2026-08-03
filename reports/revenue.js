// Report — Revenue: cabswale's net revenue from subscription + booking + suvidha
// (amount minus suvidhaTax) per IST day, composited from existing source views.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'revenue';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  // The date spine is generated, NOT taken from any component view. Driving this off
  // v_subscription_daily made a day with no subscription row (e.g. 2026-07-19, when the
  // upstream writer relabelled subscription payments to category='others') drop the whole
  // row, zeroing booking/suvidha/guaranteed too. Each component must zero independently.
  const rows = await query(
    'WITH spine AS ( ' +
    '  SELECT day AS istDate ' +
    '  FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@start), DATE(@d))) AS day ' +
    ') ' +
    'SELECT ' +
    '  CAST(sp.istDate AS STRING) AS istDate, ' +
    '  IFNULL(s.revenue, 0) AS subscription_revenue, ' +
    '  IFNULL(b.booking_revenue, 0) AS booking_revenue, ' +
    '  IFNULL(su.net_revenue, 0) AS suvidha_revenue, ' +
    '  IFNULL(gt.guaranteed_revenue, 0) AS guaranteed_revenue, ' +
    '  IFNULL(v.revenue, 0) AS vendor_revenue ' +
    'FROM spine sp ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_subscription_daily` s ON s.istDate = sp.istDate ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_booking_daily` b ON b.istDate = sp.istDate ' +
    'LEFT JOIN ( ' +
    '  SELECT istDate, SUM(net_revenue) AS net_revenue ' +
    '  FROM `bwi-cabswalle.reporting.v_suvidha_daily` GROUP BY istDate ' +
    ') su ON su.istDate = sp.istDate ' +
    'LEFT JOIN ( ' +
    '  SELECT DATE(createdAt, \'Asia/Kolkata\') AS istDate, SUM(advanceAmount) AS guaranteed_revenue ' +
    '  FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    '  WHERE status = \'completed\' ' +
    '  GROUP BY istDate ' +
    ') gt ON gt.istDate = sp.istDate ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_vendor_revenue_daily` v ON v.istDate = sp.istDate ' +
    'ORDER BY sp.istDate',
    { start: windowStart, d: reportDate }
  );

  const day = (ds) => rows.find((r) => r.istDate === ds) || {};

  const sub = Number(day(reportDate).subscription_revenue || 0) / 1.18;
  const book = Number(day(reportDate).booking_revenue || 0) / 1.18;
  const suv = Number(day(reportDate).suvidha_revenue || 0);
  const gt = Number(day(reportDate).guaranteed_revenue || 0) / 1.18;
  const total = sub + book + suv + gt;
  // Vendor revenue — already GST-excluded by the view. NOT added to `total`: these payments
  // are category='subscription', so v_subscription_daily already counts them inside `sub`.
  // It is a read-out of the vendor slice, not a new revenue stream.
  const vendor = Number(day(reportDate).vendor_revenue || 0);
  const vendorPrior = Number(day(prior).vendor_revenue || 0);

  const subPrior = Number(day(prior).subscription_revenue || 0) / 1.18;
  const bookPrior = Number(day(prior).booking_revenue || 0) / 1.18;
  const suvPrior = Number(day(prior).suvidha_revenue || 0);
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
    // section 'summary' — render only picks up 'headline'/'breakdown' for the Revenue
    // section body, so this row surfaces ONLY as a KEY METRICS / MTD / YTD KPI card.
    mk('summary', 'rev_vendor_revenue', 'Vendor Revenue', vendor, vendorPrior, 'inr'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    const d = day(ds);
    const s = Number(d.subscription_revenue || 0) / 1.18;
    const b = Number(d.booking_revenue || 0) / 1.18;
    const sv = Number(d.suvidha_revenue || 0);
    const g = Number(d.guaranteed_revenue || 0) / 1.18;
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_revenue', pointDate: ds, value: s + b + sv + g });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
