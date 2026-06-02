// In-progress "to-date" points for the merged report — the value of the CURRENT week
// (from Monday) and CURRENT month (from the 1st), summed only through the report date.
//
// CRITICAL: the to-date is a capped sum over the DAILY views — `WHERE istDate BETWEEN
// <periodStart> AND <reportDate>` — NOT a query of the v_*_weekly / v_*_monthly bucket.
// A period view sums every day of the calendar week/month that exists in source, which on
// an early-period report includes days AFTER the report date (e.g. a 1-June report's week
// bucket also contained 2-June rows), inflating "this week / this month". Capping at the
// report date is the only correct reading, and matches what each daily report module sums.
//
// Each series mirrors its daily module's exact field / category / GST transform, so a
// sub-series to-date always reconciles against its parent total (no subset > total).
//
// Only SUM-able flow series get a partial. DISTINCT-over-period series (value_drivers driver
// counts, unique_customers) and stock/ratio series (active_users, premium, driver_ltv,
// daily_arpu, active_membership) get NO partial — the renderer shows "—" for them mid-period
// (an honest blank beats a wrong number) and the last complete point at a period boundary.
//
// When the report date IS the period's last day (Sunday for weeks, month-end for months)
// the period is already complete, so NO partial is emitted — the last solid weekly/monthly
// point already IS the current period.
const { query, yesterdayIST, weekStartMonday, monthStart, addDays } = require('./lib');

const DS = '`bwi-cabswalle.reporting.';

// Capped daily-view sum: `expr` over [periodStart(@start), reportDate(@d)], optional extra WHERE.
function cap(viewBase, expr, where = '') {
  return `SELECT ${expr} AS v FROM ${DS}v_${viewBase}_daily\` ` +
    `WHERE istDate BETWEEN DATE(@start) AND DATE(@d) ${where}`;
}

// Revenue is a composite (subscription + booking + suvidha-net, all GST-excluded /1.18) —
// mirror reports/revenue.js, capped at the report date.
const revenueTotal =
  `SELECT ((SELECT IFNULL(SUM(revenue),0) FROM ${DS}v_subscription_daily\` WHERE istDate BETWEEN DATE(@start) AND DATE(@d))` +
  ` + (SELECT IFNULL(SUM(booking_revenue),0) FROM ${DS}v_booking_daily\` WHERE istDate BETWEEN DATE(@start) AND DATE(@d))` +
  ` + (SELECT IFNULL(SUM(amount-IFNULL(suvidhaTax,0)),0) FROM ${DS}v_collection_daily\` WHERE category='suvidha' AND istDate BETWEEN DATE(@start) AND DATE(@d))` +
  `)/1.18 AS v`;

// Per-report SUM-able series → capped to-date SQL. The key is the join handle the renderer
// reads (CFG._wtd / CFG._mtd indexed by seriesKey/metricKey). Keys NOT listed here get no
// partial on purpose (distinct / stock / ratio).
const FLOW = {
  collection: [
    { key: 'total_collection',        sql: cap('collection', 'SUM(amount)') },
    { key: 'subscription_collection', sql: cap('collection', 'SUM(amount)', "AND category='subscription'") },
    { key: 'wallet_collection',       sql: cap('collection', 'SUM(amount)', "AND category='wallet'") },
    { key: 'suvidha_collected',       sql: cap('collection', 'SUM(amount)', "AND category='suvidha'") },
    { key: 'suvidha_tax',             sql: cap('collection', 'SUM(suvidhaTax)', "AND category='suvidha'") },
  ],
  revenue: [
    { key: 'total_revenue',            sql: revenueTotal },
    { key: 'rev_subscription_revenue', sql: cap('subscription', 'SUM(revenue)/1.18') },
    { key: 'rev_booking_revenue',      sql: cap('booking', 'SUM(booking_revenue)/1.18') },
    { key: 'rev_suvidha_revenue',      sql: cap('collection', 'SUM(amount-IFNULL(suvidhaTax,0))/1.18', "AND category='suvidha'") },
  ],
  profit: [
    { key: 'total_profit', sql: cap('profit', 'SUM(profit)') },
  ],
  consumption: [
    { key: 'wallet_consumption',  sql: cap('consumption', 'SUM(amount)', "AND category IN ('booking','suvidha','others')") },
    { key: 'booking_consumption', sql: cap('consumption', 'SUM(amount)', "AND category='booking'") },
    { key: 'suvidha_consumption', sql: cap('consumption', 'SUM(amount)', "AND category='suvidha'") },
    { key: 'others_consumption',  sql: cap('consumption', 'SUM(amount)', "AND category='others'") },
    { key: 'wallet_topup',        sql: cap('wallet_topup', 'SUM(amount)') },
  ],
  subscription: [
    { key: 'subscription_revenue',  sql: cap('subscription', 'SUM(revenue)/1.18') },
    { key: 'new_user_subscription', sql: cap('subscription', 'SUM(new_user_revenue)/1.18') },
    { key: 'old_user_subscription', sql: cap('subscription', 'SUM(old_user_revenue)/1.18') },
    { key: 'subscription_count',    sql: cap('subscription', 'SUM(payment_count)') },
  ],
  booking: [
    { key: 'booking_revenue',      sql: cap('booking', 'SUM(booking_revenue)/1.18') },
    { key: 'trips_phone_exchange', sql: cap('booking', 'SUM(trips_phone_exchange)') }, // a trip occurs on one day, so daily distinct counts sum across days
  ],
  suvidha: [
    { key: 'suvidha_total_revenue',    sql: cap('suvidha', 'SUM(serviceCharge)/1.18') },
    { key: 'suvidha_taxes_revenue',    sql: cap('suvidha', 'SUM(serviceCharge)/1.18', "AND grp='non_challan'") },
    { key: 'suvidha_challan_revenue',  sql: cap('suvidha', 'SUM(serviceCharge)/1.18', "AND grp='challan'") },
    { key: 'suvidha_total_gross',      sql: cap('suvidha', 'SUM(serviceCharge)') },
    { key: 'suvidha_taxes_gross',      sql: cap('suvidha', 'SUM(serviceCharge)', "AND grp='non_challan'") },
    { key: 'suvidha_challan_gross',    sql: cap('suvidha', 'SUM(serviceCharge)', "AND grp='challan'") },
    { key: 'suvidha_total_collection', sql: cap('suvidha', 'SUM(amount)') },
  ],
  expenses: [
    { key: 'total_expense', sql: cap('expense', 'SUM(total_expense)') },
    { key: 'google_ads',    sql: cap('expense', 'SUM(google_ads)') },
    { key: 'influencer',    sql: cap('expense', 'SUM(influencer)') },
  ],
  tech_expenses: [
    { key: 'total_tech_expense', sql: cap('tech_expense', 'SUM(total_tech_expense)') },
  ],
  other_expenses: [
    { key: 'total_other_expense', sql: cap('other_expense', 'SUM(total_other_expense)') },
    { key: 'accounting',      sql: cap('other_expense', 'SUM(accounting)') },
    { key: 'legal',           sql: cap('other_expense', 'SUM(legal)') },
    { key: 'office_rent',     sql: cap('other_expense', 'SUM(office_rent)') },
    { key: 'office_expenses', sql: cap('other_expense', 'SUM(office_expenses)') },
    { key: 'tax_vendor',      sql: cap('other_expense', 'SUM(tax_vendor)') },
  ],
  users: [
    { key: 'onboarded_users', sql: cap('users', 'SUM(onboarded_users)') },
  ],
};

async function scalar(q, params) {
  const r = await query(q, params);
  return r.length && r[0].v != null ? Number(r[0].v) : 0;
}

// true if reportDate is the last day of its ISO week (Sunday).
const weekComplete = (d) => new Date(d + 'T00:00:00Z').getUTCDay() === 0;
// true if reportDate is the last day of its calendar month.
const monthComplete = (d) => monthStart(addDays(d, 1)) !== monthStart(d);

// Partial in-progress rows for one report, AS OF reportDate. Empty for reports with no
// SUM-able series, or for a period already complete on reportDate (no dangling point then).
async function buildPartials(reportName, reportDate = yesterdayIST()) {
  const defs = FLOW[reportName];
  if (!defs) return [];
  const out = [];
  const wkComplete = weekComplete(reportDate);
  const moComplete = monthComplete(reportDate);
  if (wkComplete && moComplete) return out;

  const wkStart = weekStartMonday(reportDate);
  const moStart = monthStart(reportDate);
  for (const d of defs) {
    if (!wkComplete) {
      out.push({ reportName, seriesKey: d.key, pointDate: wkStart, kind: 'wtd',
        value: await scalar(d.sql, { d: reportDate, start: wkStart }) });
    }
    if (!moComplete) {
      out.push({ reportName, seriesKey: d.key, pointDate: moStart, kind: 'mtd',
        value: await scalar(d.sql, { d: reportDate, start: moStart }) });
    }
  }
  return out;
}

module.exports = { buildPartials, FLOW };
