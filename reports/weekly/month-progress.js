// Week-to-date progress — same KPI definitions as the daily month-to-date, but the
// reportDate is the week-ending Sunday so "month-to-date as of week ending Sunday".
// Queries the same daily L3 views; stored under reportName 'month_progress' so
// render.js's monthCard() finds it in ReportMetricsWeekly.
const { query } = require('../lib');
const { DIRECT_SELECT } = require('../suvidha');

const REPORT_NAME = 'month_progress';

const LABELS = {
  total_collection: 'Total Collection',
  subscription_collection: 'Subscription Collection',
  wallet_collection: 'Wallet Collection',
  suvidha_collected: 'Suvidha Collection (Direct)',
  total_revenue: 'Total Revenue',
  rev_subscription_revenue: 'Subscription Revenue',
  rev_booking_revenue: 'Booking Revenue',
  suvidha_total_revenue: 'Suvidha Revenue',
  rev_guaranteed_trips_revenue: 'Guaranteed Trips Revenue',
  total_profit: 'Total Profit',
  profit_total_expense: 'Total Expense',
  total_expense: 'Marketing Expense',
  total_tech_expense: 'Tech Expense',
  wallet_topup: 'Wallet Recharge',
  wallet_consumption: 'Wallet Consumption',
  booking_consumption: 'Wallet Booking Consumption',
  suvidha_consumption: 'Wallet Suvidha Consumption',
  suvidha_border_tax_wallet: 'Border Tax Wallet',
  suvidha_state_tax_check_wallet: 'State Tax Check Wallet',
  suvidha_challan_check_wallet: 'Challan Check Wallet',
  suvidha_tax: 'Suvidha Govt Amount',
  suvidha_taxes_revenue: 'Taxes Revenue',
  suvidha_challan_revenue: 'Challan Revenue',
  suvidha_total_collection: 'Suvidha Total Collection',
  suvidha_direct_collection: 'Suvidha Direct Collection',
  suvidha_direct_taxes: 'Direct Taxes',
  suvidha_direct_challan: 'Direct Challan',
  suvidha_direct_challan_check: 'Direct Challan Check',
  suvidha_total_requests: 'Total Requests',
  suvidha_taxes_requests: 'Taxes Requests',
  suvidha_challan_check_requests: 'Challan Check Requests',
  suvidha_state_tax_check_requests: 'State Tax Check Requests',
  suvidha_challan_payment_requests: 'Challan Payment Requests',
  suvidha_state_tax_payment_requests: 'State Tax Payment Requests',
  unique_suvidha_drivers: 'Unique Suvidha Drivers',
};

// Count-type keys render as plain integers; everything else is money (₹).
const COUNT_KEYS = new Set([
  'suvidha_total_requests', 'suvidha_taxes_requests', 'suvidha_challan_check_requests',
  'suvidha_state_tax_check_requests', 'suvidha_challan_payment_requests',
  'suvidha_state_tax_payment_requests', 'unique_suvidha_drivers',
]);

async function build(reportDate) {
  const monthStart = reportDate.slice(0, 7) + '-01';
  const p = { start: monthStart, d: reportDate };

  const [col] = await query(
    'SELECT SUM(amount) AS total_collection, ' +
    "SUM(IF(category='subscription', amount, 0)) AS subscription_collection, " +
    "SUM(IF(category='wallet', amount, 0)) AS wallet_collection, " +
    "SUM(IF(category='suvidha', amount, 0)) AS suvidha_collected, " +
    "  (SELECT IFNULL(SUM(tax), 0) " +
    "   FROM `bwi-cabswalle.reporting.v_suvidha_daily` " +
    "   WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS suvidha_tax " +
    'FROM `bwi-cabswalle.reporting.v_collection_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Revenue — mirrors revenue.js ((subscription + booking + suvidha-net + guaranteed) / 1.18).
  const [rev] = await query(
    'SELECT SUM(s.revenue) / 1.18 AS rev_subscription_revenue, ' +
    'SUM(IFNULL(b.booking_revenue, 0)) / 1.18 AS rev_booking_revenue, ' +
    'SUM(IFNULL(gt.guaranteed_revenue, 0)) / 1.18 AS rev_guaranteed_trips_revenue, ' +
    'SUM(s.revenue) / 1.18 + SUM(IFNULL(b.booking_revenue, 0)) / 1.18 + SUM(IFNULL(su.net_revenue, 0)) + SUM(IFNULL(gt.guaranteed_revenue, 0)) / 1.18 AS total_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_subscription_daily` s ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_booking_daily` b ON s.istDate = b.istDate ' +
    'LEFT JOIN ( ' +
    '  SELECT istDate, SUM(net_revenue) AS net_revenue ' +
    '  FROM `bwi-cabswalle.reporting.v_suvidha_daily` GROUP BY istDate ' +
    ') su ON s.istDate = su.istDate ' +
    'LEFT JOIN ( ' +
    '  SELECT DATE(createdAt, \'Asia/Kolkata\') AS istDate, SUM(advanceAmount) AS guaranteed_revenue ' +
    '  FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    '  WHERE status = \'completed\' ' +
    '  GROUP BY istDate ' +
    ') gt ON s.istDate = gt.istDate ' +
    'WHERE s.istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  const [suv] = await query(
    'SELECT SUM(net_revenue) AS suvidha_total_revenue, ' +
    "SUM(IF(grp='non_challan', net_revenue, 0)) AS suvidha_taxes_revenue, " +
    "SUM(IF(grp='challan', net_revenue, 0)) AS suvidha_challan_revenue " +
    'FROM `bwi-cabswalle.reporting.v_suvidha_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  const [pe] = await query(
    'SELECT ' +
    '(SELECT SUM(profit)        FROM `bwi-cabswalle.reporting.v_profit_daily`       WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS total_profit, ' +
    '(SELECT SUM(total_expense) FROM `bwi-cabswalle.reporting.v_profit_daily`       WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS profit_total_expense, ' +
    '(SELECT SUM(total_expense) FROM `bwi-cabswalle.reporting.v_expense_daily`      WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS total_expense, ' +
    '(SELECT SUM(total_tech_expense) FROM `bwi-cabswalle.reporting.v_tech_expense_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS total_tech_expense',
    p);

  const [wal] = await query(
    'SELECT ' +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_wallet_topup_daily` WHERE category='walletTopUp' AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS wallet_topup, " +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category IN ('booking','suvidha','others') AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS wallet_consumption, " +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category='booking' AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS booking_consumption, " +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category='suvidha' AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS suvidha_consumption",
    p);

  // Suvidha Total Collection = direct collection + wallet suvidha consumption
  const [stc] = await query(
    "SELECT ( " +
    "  SELECT IFNULL(SUM(amount), 0) " +
    "  FROM `bwi-cabswalle.reporting.v_collection_daily` " +
    "  WHERE category = 'suvidha' AND istDate BETWEEN DATE(@start) AND DATE(@d) " +
    ") + ( " +
    "  SELECT IFNULL(SUM(amount), 0) " +
    "  FROM `bwi-cabswalle.reporting.v_consumption_daily` " +
    "  WHERE category = 'suvidha' AND istDate BETWEEN DATE(@start) AND DATE(@d) " +
    ") AS suvidha_total_collection",
    p);

  // Suvidha completed-request counts (MTD as of week-ending Sunday).
  const [req] = await query(
    'SELECT ' +
    'SUM(request_count) AS suvidha_total_requests, ' +
    "SUM(IF(service IN ('border_tax','puc'), request_count, 0)) AS suvidha_taxes_requests, " +
    "SUM(IF(service = 'challan_check', request_count, 0)) AS suvidha_challan_check_requests, " +
    "SUM(IF(service = 'state_tax_check', request_count, 0)) AS suvidha_state_tax_check_requests, " +
    "SUM(IF(service = 'challan_requests', request_count, 0)) AS suvidha_challan_payment_requests, " +
    "SUM(IF(service = 'state_tax', request_count, 0)) AS suvidha_state_tax_payment_requests " +
    'FROM `bwi-cabswalle.reporting.v_suvidha_per_service_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Unique Suvidha drivers (MTD as of week-ending Sunday) — TRUE distinct over the range from
  // the source tables (mirrors the suvidha_count CTE in v_value_provided_daily).
  const [ud] = await query(
    'SELECT COUNT(DISTINCT driverId) AS unique_suvidha_drivers FROM ( ' +
    "  SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax` " +
    "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck` " +
    "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax` " +
    "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaRcMobileUpdate` " +
    "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaPuc` " +
    "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck` " +
    "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests` " +
    ') WHERE DATE(createdAt, \'Asia/Kolkata\') BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Suvidha direct collection buckets (MTD as of week-ending Sunday) — off Payments.
  const [pay] = await query(
    'SELECT ' + DIRECT_SELECT + ' ' +
    'FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "WHERE category = 'suvidha' AND DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@d)",
    p);
  const payV = {
    suvidha_direct_collection: pay.direct_collection,
    suvidha_direct_taxes: pay.direct_taxes,
    suvidha_direct_challan: pay.direct_challan,
    suvidha_direct_challan_check: pay.direct_challan_check,
  };

  // Suvidha wallet spend by subcategory (MTD as of week-ending Sunday) — v_suvidha_wallet_daily.
  const [wsvc] = await query(
    "SELECT SUM(IF(subcategory='borderTaxRequests', amount, 0)) AS suvidha_border_tax_wallet, " +
    "SUM(IF(subcategory='stateTaxRequests', amount, 0)) AS suvidha_state_tax_check_wallet, " +
    "SUM(IF(subcategory='challanRequests', amount, 0)) AS suvidha_challan_check_wallet " +
    'FROM `bwi-cabswalle.reporting.v_suvidha_wallet_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  const v = { ...col, ...rev, ...suv, ...pe, ...wal, ...stc, ...req, ...ud, ...payV, ...wsvc };

  const metrics = Object.keys(LABELS).map((k) => ({
    reportName: REPORT_NAME, section: 'mtd', metricKey: k, metricLabel: LABELS[k],
    value: Number(v[k] || 0), priorValue: null, pctDelta: null,
    unit: COUNT_KEYS.has(k) ? 'count' : 'inr', insightText: null,
  }));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
