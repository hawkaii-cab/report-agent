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
    '  IFNULL(v.revenue, 0) AS vendor_revenue, ' +
    '  IFNULL(mw.amount, 0) AS membership_wallet_gross ' +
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
    // Membership bought with wallet balance. Gateway subscription payments never carry it:
    // on 2026-08-26, 0 of the 32 wallet-membership drivers had a subscription Payment that
    // day, and the price points differ (wallet 499/449/549 vs gateway 549/999). So this is
    // revenue the report was MISSING, not a double count. See BUSINESS_REPORT_LOGIC §3.
    'LEFT JOIN `bwi-cabswalle.reporting.v_membership_wallet_daily` mw ON mw.istDate = sp.istDate ' +
    'ORDER BY sp.istDate',
    { start: windowStart, d: reportDate }
  );

  const day = (ds) => rows.find((r) => r.istDate === ds) || {};

  // Vendor revenue is a FIFTH stream, and the two never overlap: v_subscription_daily now
  // excludes every driverId IS NULL row, which is exactly where vendor payments live. So
  // subscription is already vendor-free here — do NOT subtract the vendor gross again.
  // See BUSINESS_REPORT_LOGIC §3.
  //
  // Subscription = gateway payments (v_subscription_daily) PLUS membership bought with wallet
  // balance (v_membership_wallet_daily). The wallet debit is gross, exactly like the gateway
  // amount, so both are added first and the ÷ 1.18 is applied once to the combined figure.
  //
  // ⚠ The wallet-funded half is deliberately NOT folded into v_subscription_daily itself, so
  // the Subscription SECTION, Driver LTV and Daily ARPU still read gateway-only and are
  // unchanged by this. Only Subscription Revenue, Total Revenue and Total Profit move.
  // v_profit_daily carries the same extra term so profit_revenue keeps matching total_revenue.
  const subOf = (ds) =>
    (Number(day(ds).subscription_revenue || 0) + Number(day(ds).membership_wallet_gross || 0)) / 1.18;

  const sub = subOf(reportDate);
  const book = Number(day(reportDate).booking_revenue || 0) / 1.18;
  const suv = Number(day(reportDate).suvidha_revenue || 0);
  const gt = Number(day(reportDate).guaranteed_revenue || 0) / 1.18;
  const vendor = Number(day(reportDate).vendor_revenue || 0);
  const total = sub + book + suv + gt + vendor;

  const subPrior = subOf(prior);
  const bookPrior = Number(day(prior).booking_revenue || 0) / 1.18;
  const suvPrior = Number(day(prior).suvidha_revenue || 0);
  const gtPrior = Number(day(prior).guaranteed_revenue || 0) / 1.18;
  const vendorPrior = Number(day(prior).vendor_revenue || 0);
  const totalPrior = subPrior + bookPrior + suvPrior + gtPrior + vendorPrior;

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
    // A real component of Total Revenue since 2026-08-03, so it belongs in the breakdown
    // table too — with it left out, the four remaining rows would visibly not sum to the
    // headline total.
    mk('breakdown', 'rev_vendor_revenue', 'Vendor Revenue', vendor, vendorPrior, 'inr'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    const d = day(ds);
    // Same five-stream split as the metrics above. The vendor carve-out and the vendor
    // stream cancel, so the trend line is unchanged by the split — kept explicit so the
    // series can never drift from the headline it charts.
    const s = subOf(ds);
    const b = Number(d.booking_revenue || 0) / 1.18;
    const sv = Number(d.suvidha_revenue || 0);
    const g = Number(d.guaranteed_revenue || 0) / 1.18;
    const vn = Number(d.vendor_revenue || 0);
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_revenue', pointDate: ds, value: s + b + sv + g + vn });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
