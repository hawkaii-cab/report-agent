// Year-to-date progress — same KPI definitions as month-progress, but summed over the
// current INDIAN FINANCIAL YEAR (1 Apr -> reportDate) straight from the L3 views, so it is a
// true FY-to-date total regardless of which days the rollup ran. Money groups only (Collections,
// Revenue, Profit & Expenses, Wallet, Suvidha); stock/window metrics are excluded.
// Stored under reportName 'year_progress'; render lays it out on its own page.
const { query } = require('./lib');
const { DIRECT_SELECT, collectionSplit } = require('./suvidha');
const { REFUND_SELECT } = require('./suvidha-refunds');
const { DEPOSIT_AMOUNT, ACTIVE_DEPOSITORS_ASOF } = require('./lead-model');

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
  rev_vendor_revenue: 'Vendor Revenue',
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
  guaranteed_hold_amount: 'Hold Amount (Guaranteed Trips)',
  lead_wallet_consumption: 'Lead Panel Wallet Spend',
  membership_wallet_consumption: 'Wallet Membership Consumption',
  membership_wallet_purchases: 'Membership Purchases (Wallet)',
  suvidha_tax: 'Suvidha Govt Amount Paid',
  suvidha_govt_amount_collection: 'Suvidha Govt Amount Collection',
  suvidha_revenue_collection: 'Suvidha Revenue Collection',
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
  suvidha_refund_requests: 'Total Refund Requests',
  suvidha_refund_amount: 'Total Refund Amount',
  suvidha_border_tax_refund_requests: 'Border Tax Refund Requests',
  suvidha_border_tax_refund_amount: 'Border Tax Refund Amount',
  suvidha_challan_refund_requests: 'Challan Refund Requests',
  suvidha_challan_refund_amount: 'Challan Refund Amount',
  suvidha_state_tax_refund_requests: 'State Tax Refund Requests',
  suvidha_state_tax_refund_amount: 'State Tax Refund Amount',
  suvidha_puc_refund_requests: 'PUC Refund Requests',
  suvidha_puc_refund_amount: 'PUC Refund Amount',
  driver_wallet_balance: 'Driver Wallet Balance',
  leads_sold_total: 'Leads Sold (paid)',
  lead_revenue: 'Lead Sales Revenue',
  lead_deposit_collected: 'Deposit Collected',
  lead_deposit_float: 'Deposit Float Held',
  lead_active_depositors: 'Active Depositors',
};

// Count-type keys render as plain integers; everything else is money (₹).
const COUNT_KEYS = new Set([
  'suvidha_total_requests', 'suvidha_taxes_requests', 'suvidha_challan_check_requests',
  'suvidha_state_tax_check_requests', 'suvidha_challan_payment_requests',
  'suvidha_state_tax_payment_requests', 'unique_suvidha_drivers', 'lead_active_depositors',
  'suvidha_refund_requests', 'suvidha_border_tax_refund_requests',
  'suvidha_challan_refund_requests', 'suvidha_state_tax_refund_requests',
  'suvidha_puc_refund_requests',
  'leads_sold_total', 'membership_wallet_purchases',
]);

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
    "  (SELECT IFNULL(SUM(tax), 0) " +
    "   FROM `bwi-cabswalle.reporting.v_suvidha_daily` " +
    "   WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS suvidha_tax " +
    'FROM `bwi-cabswalle.reporting.v_collection_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Revenue — mirrors revenue.js: five streams, all GST-excluded. Subscription and vendor
  // never overlap (v_subscription_daily excludes driverId IS NULL, which is where vendor
  // payments live), so vendor is added as its own stream with nothing subtracted.
  const [rev] = await query(
    'SELECT SUM(s.revenue) / 1.18 AS rev_subscription_revenue, ' +
    'SUM(IFNULL(b.booking_revenue, 0)) / 1.18 AS rev_booking_revenue, ' +
    'SUM(IFNULL(gt.guaranteed_revenue, 0)) / 1.18 AS rev_guaranteed_trips_revenue, ' +
    'SUM(IFNULL(su.net_revenue, 0)) AS rev_suvidha_net ' +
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

  // Vendor revenue (YTD) — the fifth revenue stream, already GST-excluded by the view.
  // Queried standalone rather than joined into `rev` above: `rev` is driven FROM
  // v_subscription_daily, which no longer has a row on a day whose subscription payments were
  // all driver-less — the join would silently drop that day's vendor money from the total.
  const [ven] = await query(
    'SELECT IFNULL(SUM(revenue), 0) AS rev_vendor_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_vendor_revenue_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Suvidha revenue — mirrors suvidha.js (serviceCharge / 1.18, split by grp).
  const [suv] = await query(
    'SELECT SUM(net_revenue) AS suvidha_total_revenue, ' +
    "SUM(IF(grp='non_challan', net_revenue, 0)) AS suvidha_taxes_revenue, " +
    "SUM(IF(grp='challan', net_revenue, 0)) AS suvidha_challan_revenue " +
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
    "  WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@d)) AS guaranteed_hold_amount, " +
    // Membership bought from the wallet — a NAMED SUB-PART of `others_consumption`, already
    // inside wallet_consumption above. Reads production.driverWalletTransactions via
    // v_membership_wallet_daily because Wallet carries nothing that names a membership debit.
    "(SELECT IFNULL(SUM(amount), 0) FROM `bwi-cabswalle.reporting.v_membership_wallet_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS membership_wallet_consumption, " +
    "(SELECT IFNULL(SUM(purchases), 0) FROM `bwi-cabswalle.reporting.v_membership_wallet_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)) AS membership_wallet_purchases",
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
    p
  );

  // Suvidha completed-request counts (YTD) — per-service totals grouped into count buckets.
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

  // Unique Suvidha drivers (YTD) — TRUE distinct over the whole FY-to-date range, computed
  // straight from the source tables (mirrors the suvidha_count CTE in v_value_provided_daily).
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

  let driver_wallet_balance = 0;
  try {
    const [balRow] = await query(
      'SELECT total_liability FROM `bwi-cabswalle.reporting.t_current_driver_balance_daily` WHERE syncedAt = DATE(@d)',
      p
    );
    // total_liability, not total_balance — see the MERGE in reports/run.js. Null on days
    // rolled up before the 2026-08-18 redefinition; those cannot be backfilled.
    driver_wallet_balance = balRow ? Number(balRow.total_liability) || 0 : 0;
  } catch (err) {
    console.warn("  WARNING: Could not fetch YTD driver wallet balance:", err.message);
  }

  // Suvidha direct collection buckets (YTD) — straight off Payments (category 'suvidha').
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

  // Suvidha wallet spend by subcategory (YTD) — net amount from v_suvidha_wallet_daily.
  const [wsvc] = await query(
    "SELECT SUM(IF(subcategory='borderTaxRequests', amount, 0)) AS suvidha_border_tax_wallet, " +
    "SUM(IF(subcategory='stateTaxRequests', amount, 0)) AS suvidha_state_tax_check_wallet, " +
    "SUM(IF(subcategory='challanRequests', amount, 0)) AS suvidha_challan_check_wallet " +
    'FROM `bwi-cabswalle.reporting.v_suvidha_wallet_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Lead model (YTD) — the two flows sum over the financial year; the float and the depositor
  // count are LIVE levels (a deposit held is not a yearly total), so they read current state
  // and render.js labels their cards "current level" instead of "year-to-date".
  const [led] = await query(
    'SELECT IFNULL(SUM(lead_revenue), 0) AS lead_revenue, ' +
    // Leads actually PAID for in the window, bucketed on the payment day — a lead listed on
    // the 5th and bought today counts today, not on the 5th. See reports/lead-model.js.
    'IFNULL(SUM(lead_purchases), 0) AS leads_sold_total, ' +
    `IFNULL(SUM(lead_new_deposits), 0) * ${DEPOSIT_AMOUNT} AS lead_deposit_collected, ` +
    // Wallet-funded lead spend — a THIRD flow that sums over the window, alongside
    // lead_revenue and the deposit flow. Source-filtered in the view; see
    // reports/sql/v_lead_model_daily.sql and reports/consumption.js.
    'IFNULL(SUM(lead_wallet_spend), 0) AS lead_wallet_consumption ' +
    'FROM `bwi-cabswalle.reporting.v_lead_model_daily` WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);
  // As of the report date, not live — see reports/month-progress.js.
  const [dep] = await query(ACTIVE_DEPOSITORS_ASOF, { asOf: reportDate });
  const leadV = {
    ...led,
    lead_active_depositors: Number(dep.active_depositors || 0),
    lead_deposit_float: Number(dep.active_depositors || 0) * DEPOSIT_AMOUNT,
  };

  // Suvidha refunds (YTD) — refund events and gross rupees returned, per service.
  // Same three-rail union as the daily module; see v_suvidha_refund_daily.sql.
  const [ref] = await query(
    'SELECT ' + REFUND_SELECT + ' ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_refund_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    p);

  // Collection split (YTD) — Total Collection broken into govt-tax and service-charge portions.
  const split = await collectionSplit(yearStart, reportDate);
  const splitV = {
    suvidha_govt_amount_collection: split.govt,
    suvidha_revenue_collection: split.revenue,
  };

  const v = { ...col, ...rev, ...ven, ...suv, ...pe, ...wal, ...stc, ...req, ...ud, ...payV, ...wsvc, ...ref, ...splitV, ...leadV, driver_wallet_balance };
  // Subscription Revenue = gateway payments + membership bought with WALLET balance, the
  // second term ÷ 1.18 like the first (division is linear, so adding the already-netted
  // halves is identical to netting the combined gross). `wal.membership_wallet_consumption`
  // is the same window's gross, already queried above for the Wallet KPI cards — reused here
  // so the two cards can never be computed from different numbers.
  //
  // ⚠ Mirrors reports/revenue.js and v_profit_daily, which carry the same extra term. It is
  // deliberately NOT folded into v_subscription_daily, so the Subscription section, Driver LTV
  // and Daily ARPU stay gateway-only. See BUSINESS_REPORT_LOGIC §3.
  v.rev_subscription_revenue = Number(rev.rev_subscription_revenue || 0)
    + Number(wal.membership_wallet_consumption || 0) / 1.18;

  // Total = the five streams, summed here rather than in SQL so the vendor term comes from
  // its own query and cannot be lost to a missing subscription row (see `ven` above).
  // Reads v.rev_subscription_revenue, NOT rev.*, so the membership term above is included.
  v.total_revenue = Number(v.rev_subscription_revenue || 0) + Number(rev.rev_booking_revenue || 0)
    + Number(rev.rev_suvidha_net || 0) + Number(rev.rev_guaranteed_trips_revenue || 0)
    + Number(ven.rev_vendor_revenue || 0);

  const metrics = Object.keys(LABELS).map((k) => ({
    reportName: REPORT_NAME, section: 'ytd', metricKey: k, metricLabel: LABELS[k],
    value: Number(v[k] || 0), priorValue: null, pctDelta: null,
    unit: COUNT_KEYS.has(k) ? 'count' : 'inr', insightText: null,
  }));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
