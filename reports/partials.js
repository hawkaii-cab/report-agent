// In-progress "to-date" points for the merged report's FLOW metrics — the dashed point
// after the 7 complete periods. Computed AS OF the report date (not "today"): the current
// ISO week / calendar month that CONTAINS reportDate. If reportDate is the last day of that
// period (a Sunday for weeks, the month's last day for months) the period is already complete,
// so NO partial is emitted (it would just duplicate the last solid point).
//
// Value is read from the same v_*_weekly / v_*_monthly grain view the rollup uses (correct
// aggregation incl. DISTINCT/ratio), for the bucket containing reportDate.
//
// Stock / ratio metrics get NO partial: driver_ltv, daily_arpu, active_users, premium_users.
const { query, yesterdayIST, weekStartMonday, monthStart, addDays } = require('./lib');

const DS = '`bwi-cabswalle.reporting.';
const WK = "DATE_TRUNC(DATE(@d), WEEK(MONDAY))";
const MO = "DATE_TRUNC(DATE(@d), MONTH)";

// Bucket value `v` for a single-view flow metric — the period containing reportDate (@d).
function sql(grain, viewBase, valueExpr, where = '') {
  const col = grain === 'weekly' ? 'weekStart' : 'monthStart';
  const trunc = grain === 'weekly' ? WK : MO;
  return `SELECT ${valueExpr} AS v FROM ${DS}v_${viewBase}_${grain}\` WHERE ${col} = ${trunc} ${where}`;
}

// Revenue is a composite (subscription + booking + suvidha-net, all /1.18) — mirror reports/revenue.js.
function revenueSql(grain) {
  const col = grain === 'weekly' ? 'weekStart' : 'monthStart';
  const trunc = grain === 'weekly' ? WK : MO;
  const gtTrunc = grain === 'weekly' ? "DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), WEEK(MONDAY))" : "DATE_TRUNC(DATE(createdAt, 'Asia/Kolkata'), MONTH)";
  return `SELECT (SUM(s.revenue) + SUM(IFNULL(b.booking_revenue,0)) + SUM(IFNULL(su.net,0)) + SUM(IFNULL(gt.guaranteed_revenue,0)))/1.18 AS v
    FROM ${DS}v_subscription_${grain}\` s
    LEFT JOIN ${DS}v_booking_${grain}\` b ON s.${col}=b.${col}
    LEFT JOIN (SELECT ${col}, SUM(amount-IFNULL(suvidhaTaxPayments,0)) AS net FROM ${DS}v_collection_${grain}\`
               WHERE category='suvidha' GROUP BY ${col}) su ON s.${col}=su.${col}
    LEFT JOIN (
      SELECT ${gtTrunc} AS ${col}, SUM(advanceAmount) AS guaranteed_revenue
      FROM \`bwi-cabswalle.businessDataset.guaranteedTrips\`
      WHERE status = 'completed'
      GROUP BY ${col}
    ) gt ON s.${col} = gt.${col}
    WHERE s.${col} = ${trunc}`;
}

const FLOW = {
  value_drivers: { key: 'total_unique_drivers', make: (g) => sql(g, 'value_provided', 'SUM(total_unique_drivers)') },
  collection: { key: 'total_collection', make: (g) => sql(g, 'collection', 'SUM(amount)') },
  revenue: { key: 'total_revenue', make: (g) => revenueSql(g) },
  profit: { key: 'total_profit', make: (g) => sql(g, 'profit', 'SUM(profit)') },
  consumption: { key: 'wallet_consumption', make: (g) => sql(g, 'consumption', 'SUM(amount)', "AND category IN ('booking','suvidha','others')") },
  subscription: { key: 'subscription_revenue', make: (g) => sql(g, 'subscription', 'SUM(revenue)/1.18') },
  booking: { key: 'booking_revenue', make: (g) => sql(g, 'booking', 'SUM(booking_revenue)') },
  suvidha: { key: 'suvidha_total_revenue', make: (g) => sql(g, 'suvidha', 'SUM(serviceCharge)/1.18') },
  expenses: { key: 'total_expense', make: (g) => sql(g, 'expense', 'SUM(total_expense)') },
  tech_expenses: {
    key: 'total_tech_expense',
    make: (g) => g === 'weekly'
      ? `SELECT SUM(total_tech_expense) AS v FROM ${DS}v_tech_expense_daily\` WHERE istDate BETWEEN DATE_TRUNC(DATE(@d), WEEK(MONDAY)) AND DATE(@d)`
      : `SELECT SUM(total_tech_expense) AS v FROM ${DS}v_tech_expense_daily\` WHERE istDate BETWEEN DATE_TRUNC(DATE(@d), MONTH) AND DATE(@d)`
  },
  other_expenses: { key: 'total_other_expense', make: (g) => sql(g, 'other_expense', 'SUM(total_other_expense)') },
  users: { key: 'onboarded_users', make: (g) => sql(g, 'users', 'SUM(onboarded_users)') },
};

async function scalar(q, params) {
  const r = await query(q, params);
  return r.length && r[0].v != null ? Number(r[0].v) : 0;
}

// true if reportDate is the last day of its ISO week (Sunday).
const weekComplete = (d) => new Date(d + 'T00:00:00Z').getUTCDay() === 0;
// true if reportDate is the last day of its calendar month.
const monthComplete = (d) => monthStart(addDays(d, 1)) !== monthStart(d);

// Partial in-progress rows for one report, AS OF reportDate. Empty if no flow primary, or
// if the relevant period is already complete on reportDate (no dangling point then).
async function buildPartials(reportName, reportDate = yesterdayIST()) {
  const cfg = FLOW[reportName];
  if (!cfg) return [];
  const params = { d: reportDate };
  const out = [];
  if (!weekComplete(reportDate)) {
    out.push({ reportName, seriesKey: cfg.key, pointDate: weekStartMonday(reportDate), value: await scalar(cfg.make('weekly'), params), kind: 'wtd' });
  }
  if (!monthComplete(reportDate)) {
    out.push({ reportName, seriesKey: cfg.key, pointDate: monthStart(reportDate), value: await scalar(cfg.make('monthly'), params), kind: 'mtd' });
  }
  return out;
}

module.exports = { buildPartials, FLOW };
