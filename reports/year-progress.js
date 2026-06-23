// Year-to-date progress — same KPI definitions as month-progress, but summed over the
// current INDIAN FINANCIAL YEAR (1 Apr -> reportDate) straight from the L3 views, so it is a
// true FY-to-date total regardless of which days the rollup ran. Money groups only (Collections,
// Revenue, Profit & Expenses, Wallet, Suvidha); stock/window metrics are excluded.
// Stored under reportName 'year_progress'; render lays it out on its own page.
const { query } = require('./lib');

const REPORT_NAME = 'year_progress';

// metricKey -> label. Keys match the cover-grid KPI keys so render can reuse the groups.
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
  guaranteed_hold_amount: 'Hold Amount (Guaranteed Trips)',
  suvidha_tax: 'Suvidha Govt Amount',
  suvidha_taxes_revenue: 'Taxes Revenue',
  suvidha_challan_revenue: 'Challan Revenue',
  suvidha_total_collection: 'Suvidha Total Collection',
  driver_wallet_balance: 'Driver Wallet Balance',
};

async function build(reportDate) {
  // Indian FY starts 1 April: months Jan–Mar belong to the FY that began the prior April.
  const d = new Date(reportDate + 'T00:00:00Z');
  const fyStartYear = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  const yearStart = `${fyStartYear}-04-01`;
  const p = { start: yearStart, d: reportDate };

  // Collections — mirrors collection.js (sum v_collection_daily by category).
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

  // Suvidha revenue — mirrors suvidha.js (serviceCharge / 1.18, split by grp).
  const [suv] = await query(
    'SELECT SUM(serviceCharge) / 1.18 AS suvidha_total_revenue, ' +
    "SUM(IF(grp='non_challan', serviceCharge, 0)) / 1.18 AS suvidha_taxes_revenue, " +
    "SUM(IF(grp='challan', serviceCharge, 0)) / 1.18 AS suvidha_challan_revenue " +
    'FROM `bwi-cabswalle.reporting.v_suvidha_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Profit & expenses — mirrors profit.js / expense.js / tech-expense.js.
  const [pe] = await query(
    'SELECT ' +
    '(SELECT SUM(profit)        FROM `bwi-cabswalle.reporting.v_profit_daily`       WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS total_profit, ' +
    '(SELECT SUM(total_expense) FROM `bwi-cabswalle.reporting.v_profit_daily`       WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS profit_total_expense, ' +
    '(SELECT SUM(total_expense) FROM `bwi-cabswalle.reporting.v_expense_daily`      WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS total_expense, ' +
    '(SELECT SUM(total_tech_expense) FROM `bwi-cabswalle.reporting.v_tech_expense_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS total_tech_expense',
    p);

  // Wallet — mirrors consumption.js (debits booking/suvidha/others; topup separate).
  const [wal] = await query(
    'SELECT ' +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_wallet_topup_daily` WHERE category='walletTopUp' AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS wallet_topup, " +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category IN ('booking','suvidha','others') AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS wallet_consumption, " +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category='booking' AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS booking_consumption, " +
    "(SELECT SUM(amount) FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category='suvidha' AND istDate BETWEEN DATE(@start) AND DATE(@d)) AS suvidha_consumption, " +
    "(SELECT SUM(CASE " +
    "    WHEN status IN ('driverAssigned', 'driverAssigningManually', 'tripLocked', 'started') THEN advanceAmount " +
    "    ELSE 0 " +
    "  END) FROM `bwi-cabswalle.businessDataset.guaranteedTrips` " +
    "  WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@d)) AS guaranteed_hold_amount",
    p);

  // Suvidha Total Collection = full transaction amount (govt fees + service charge), both groups.
  const [stc] = await query(
    "SELECT IFNULL(SUM(amount), 0) AS suvidha_total_collection " +
    "FROM `bwi-cabswalle.reporting.v_suvidha_daily` " +
    "WHERE istDate BETWEEN DATE(@start) AND DATE(@d)",
    p
  );

  let driver_wallet_balance = 0;
  try {
    const [balRow] = await query(
      'SELECT total_balance FROM `bwi-cabswalle.reporting.t_current_driver_balance_daily` WHERE syncedAt = DATE(@d)',
      p
    );
    driver_wallet_balance = balRow ? Number(balRow.total_balance) || 0 : 0;
  } catch (err) {
    console.warn("  WARNING: Could not fetch YTD driver wallet balance:", err.message);
  }

  const v = { ...col, ...rev, ...suv, ...pe, ...wal, ...stc, driver_wallet_balance };

  const metrics = Object.keys(LABELS).map((k) => ({
    reportName: REPORT_NAME, section: 'ytd', metricKey: k, metricLabel: LABELS[k],
    value: Number(v[k] || 0), priorValue: null, pctDelta: null, unit: 'inr', insightText: null,
  }));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
