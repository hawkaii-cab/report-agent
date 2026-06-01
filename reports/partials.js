// In-progress "to-date" points for the merged report's FLOW metrics.
// The current ISO week and current calendar month, summed through today (IST), emitted as
// kind 'wtd' / 'mtd' series rows. Computed by the DAILY run (the only run that happens every
// day) so the dashed in-progress point on the weekly/monthly charts grows day by day.
//
// Stock / ratio metrics get NO partial (a "to-date" snapshot doesn't accumulate): driver_ltv,
// daily_arpu, active_users, premium_users, active_membership.
//
// Each metric's to-date value is read from the SAME v_*_weekly / v_*_monthly view its
// rollup module uses (current bucket row), so the aggregation can't drift from the trend line.
const { query, istDateString, weekStartMonday, monthStart } = require('./lib');

const DS = '`bwi-cabswalle.reporting.';
const WK = "DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY))";
const MO = "DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)";

// Current-bucket value `v` for a single-view flow metric.
function sql(grain, viewBase, valueExpr, where = '') {
  const col = grain === 'weekly' ? 'weekStart' : 'monthStart';
  const trunc = grain === 'weekly' ? WK : MO;
  return `SELECT ${valueExpr} AS v FROM ${DS}v_${viewBase}_${grain}\` WHERE ${col} = ${trunc} ${where}`;
}

// Revenue is a composite (subscription + booking + suvidha-net, all /1.18) — mirror reports/revenue.js.
function revenueSql(grain) {
  const col = grain === 'weekly' ? 'weekStart' : 'monthStart';
  const trunc = grain === 'weekly' ? WK : MO;
  return `SELECT (SUM(s.revenue) + SUM(IFNULL(b.booking_revenue,0)) + SUM(IFNULL(su.net,0)))/1.18 AS v
    FROM ${DS}v_subscription_${grain}\` s
    LEFT JOIN ${DS}v_booking_${grain}\` b ON s.${col}=b.${col}
    LEFT JOIN (SELECT ${col}, SUM(amount-IFNULL(suvidhaTax,0)) AS net FROM ${DS}v_collection_${grain}\`
               WHERE category='suvidha' GROUP BY ${col}) su ON s.${col}=su.${col}
    WHERE s.${col} = ${trunc}`;
}

// reportName -> { primary seriesKey, current-bucket SQL builder }.
const FLOW = {
  value_drivers:  { key: 'total_unique_drivers',  make: (g) => sql(g, 'value_provided', 'SUM(total_unique_drivers)') },
  collection:     { key: 'total_collection',      make: (g) => sql(g, 'collection', 'SUM(amount)') },
  revenue:        { key: 'total_revenue',         make: (g) => revenueSql(g) },
  profit:         { key: 'total_profit',          make: (g) => sql(g, 'profit', 'SUM(profit)') },
  consumption:    { key: 'wallet_consumption',    make: (g) => sql(g, 'consumption', 'SUM(amount)', "AND category IN ('booking','suvidha','others')") },
  subscription:   { key: 'subscription_revenue',  make: (g) => sql(g, 'subscription', 'SUM(revenue)/1.18') },
  booking:        { key: 'booking_revenue',       make: (g) => sql(g, 'booking', 'SUM(booking_revenue)') },
  suvidha:        { key: 'suvidha_total_revenue', make: (g) => sql(g, 'suvidha', 'SUM(serviceCharge)/1.18') },
  expenses:       { key: 'total_expense',         make: (g) => sql(g, 'expense', 'SUM(total_expense)') },
  tech_expenses:  { key: 'total_tech_expense',    make: (g) => sql(g, 'tech_expense', 'SUM(total_tech_expense)') },
  other_expenses: { key: 'total_other_expense',   make: (g) => sql(g, 'other_expense', 'SUM(total_other_expense)') },
  users:          { key: 'onboarded_users',       make: (g) => sql(g, 'users', 'SUM(onboarded_users)') },
};

async function scalar(q) {
  const r = await query(q);
  return r.length && r[0].v != null ? Number(r[0].v) : 0;
}

// Partial in-progress rows for one report (empty if it has no flow primary). pointDate is
// the current period's start (week Monday / month 1st), placed after the 7 complete points.
async function buildPartials(reportName, asOf = istDateString()) {
  const cfg = FLOW[reportName];
  if (!cfg) return [];
  const [wtd, mtd] = await Promise.all([scalar(cfg.make('weekly')), scalar(cfg.make('monthly'))]);
  return [
    { reportName, seriesKey: cfg.key, pointDate: weekStartMonday(asOf), value: wtd, kind: 'wtd' },
    { reportName, seriesKey: cfg.key, pointDate: monthStart(asOf),      value: mtd, kind: 'mtd' },
  ];
}

module.exports = { buildPartials, FLOW };
