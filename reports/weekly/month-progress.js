// Week-to-date progress — same KPI definitions as the daily month-to-date, but the
// reportDate is the week-ending Sunday so "month-to-date as of week ending Sunday".
// Queries the same daily L3 views; stored under reportName 'month_progress' so
// render.js's monthCard() finds it in ReportMetricsWeekly.
const { query } = require('../lib');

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
  suvidha_tax: 'Suvidha Govt Amount',
  suvidha_taxes_revenue: 'Taxes Revenue',
  suvidha_challan_revenue: 'Challan Revenue',
  suvidha_total_collection: 'Suvidha Total Collection',
};

async function build(reportDate) {
  const monthStart = reportDate.slice(0, 7) + '-01';
  const p = { start: monthStart, d: reportDate };

  const [col] = await query(
    'SELECT SUM(amount) AS total_collection, ' +
    "SUM(IF(category='subscription', amount, 0)) AS subscription_collection, " +
    "SUM(IF(category='wallet', amount, 0)) AS wallet_collection, " +
    "SUM(IF(category='suvidha', amount, 0)) AS suvidha_collected, " +
    "SUM(IF(category='suvidha', IFNULL(suvidhaTax, 0), 0)) AS suvidha_tax " +
    'FROM `bwi-cabswalle.reporting.v_collection_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Revenue — mirrors revenue.js ((subscription + booking + suvidha-net + guaranteed) / 1.18).
  const [rev] = await query(
    'SELECT SUM(s.revenue) / 1.18 AS rev_subscription_revenue, ' +
    'SUM(IFNULL(b.booking_revenue, 0)) / 1.18 AS rev_booking_revenue, ' +
    'SUM(IFNULL(gt.guaranteed_revenue, 0)) / 1.18 AS rev_guaranteed_trips_revenue, ' +
    '(SUM(s.revenue) + SUM(IFNULL(b.booking_revenue, 0)) + SUM(IFNULL(su.net_revenue, 0)) + SUM(IFNULL(gt.guaranteed_revenue, 0))) / 1.18 AS total_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_subscription_daily` s ' +
    'LEFT JOIN `bwi-cabswalle.reporting.v_booking_daily` b ON s.istDate = b.istDate ' +
    "LEFT JOIN (SELECT istDate, SUM(amount - IFNULL(suvidhaTaxPayments, 0)) AS net_revenue " +
    "  FROM `bwi-cabswalle.reporting.v_collection_daily` WHERE category = 'suvidha' GROUP BY istDate) su " +
    '  ON s.istDate = su.istDate ' +
    'LEFT JOIN ( ' +
    '  SELECT DATE(createdAt, \'Asia/Kolkata\') AS istDate, SUM(advanceAmount) AS guaranteed_revenue ' +
    '  FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    '  WHERE status = \'completed\' ' +
    '  GROUP BY istDate ' +
    ') gt ON s.istDate = gt.istDate ' +
    'WHERE s.istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  const [suv] = await query(
    'SELECT SUM(serviceCharge) / 1.18 AS suvidha_total_revenue, ' +
    "SUM(IF(grp='non_challan', serviceCharge, 0)) / 1.18 AS suvidha_taxes_revenue, " +
    "SUM(IF(grp='challan', serviceCharge, 0)) / 1.18 AS suvidha_challan_revenue " +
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

  const [stc] = await query(
    "SELECT IFNULL(SUM(amount), 0) AS suvidha_total_collection " +
    "FROM `bwi-cabswalle.reporting.v_suvidha_daily` " +
    "WHERE istDate BETWEEN DATE(@start) AND DATE(@d)",
    p);

  const v = { ...col, ...rev, ...suv, ...pe, ...wal, ...stc };

  const metrics = Object.keys(LABELS).map((k) => ({
    reportName: REPORT_NAME, section: 'mtd', metricKey: k, metricLabel: LABELS[k],
    value: Number(v[k] || 0), priorValue: null, pctDelta: null, unit: 'inr', insightText: null,
  }));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
