// Weekly Lead Model — 7 complete ISO weeks of the wasted-trip recovery engine.
// Emits the SAME seriesKeys as reports/lead-model.js so the merged Business Report's
// per-metric weekly mini-chart (CFG._wk, keyed by seriesKey) picks them up with no
// renderer changes, exactly like every other section's weekly module.
//
// Scope note: this module carries the TREND SERIES and the KPI-page headline metrics only.
// The recovery-flow stages, buyer/corridor tables and refund lists are prev-day/30-day
// constructs that belong to the daily module; the weekly standalone PDF therefore shows
// the Lead Model section's charts and KPIs but not its funnel.
const { query, weekBuckets, pctDelta } = require('../lib');
const { DEPOSIT_AMOUNT, ACTIVE_DEPOSITORS_ASOF } = require('../lead-model');

const REPORT_NAME = 'lead_model';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, lead_revenue, lead_purchases, ' +
    'lead_paying_drivers, lead_new_deposits, leads_sold, leads_expired, refund_requests ' +
    'FROM `bwi-cabswalle.reporting.v_lead_model_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end) ORDER BY weekStart',
    { start: weeks[0], end: cur }
  );

  // Active depositors / float are LEVELS, read AS OF the week-ending date — never the live
  // `active` flag, which cannot reconstruct a past week (see reports/lead-model.js). Paid on or
  // before the week end, and the money not yet released back.
  const [dep] = await query(ACTIVE_DEPOSITORS_ASOF, { asOf: reportWeekEnd });
  const activeDepositors = Number(dep.active_depositors || 0);

  const wk = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const val = (ws, col) => Number(wk(ws)[col] || 0);
  const revenue = (ws) => val(ws, 'lead_revenue');
  const deposits = (ws) => val(ws, 'lead_new_deposits');
  const depositMoney = (ws) => deposits(ws) * DEPOSIT_AMOUNT;
  const avgPerBuyer = (ws) => (val(ws, 'lead_paying_drivers')
    ? val(ws, 'lead_purchases') / val(ws, 'lead_paying_drivers') : 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline', 'lead_revenue', 'Lead Sales Revenue', revenue(cur), revenue(prior), 'inr'),
    mk('headline', 'lead_deposit_collected', 'Deposit Collected',
      depositMoney(cur), depositMoney(prior), 'inr'),
    mk('headline', 'lead_deposit_float', 'Deposit Float Held',
      activeDepositors * DEPOSIT_AMOUNT, null, 'inr'),
    mk('headline', 'lead_active_depositors', 'Active Depositors', activeDepositors, null, 'count'),
    mk('breakdown', 'leads_sold', 'Leads Sold', val(cur, 'lead_purchases'), val(prior, 'lead_purchases'), 'count'),
    mk('headline', 'leads_sold_total', 'Leads Sold (paid)', val(cur, 'lead_purchases'), val(prior, 'lead_purchases'), 'count'),
    mk('breakdown', 'leads_expired', 'Leads Expired Unsold',
      val(cur, 'leads_expired'), val(prior, 'leads_expired'), 'count'),
  ];

  const series = [];
  const add = (seriesKey, ws, value) =>
    series.push({ reportName: REPORT_NAME, seriesKey, pointDate: ws, value });
  for (const ws of weeks) {
    add('lead_revenue', ws, revenue(ws));
    add('lead_new_deposits', ws, deposits(ws));
    add('lead_avg_leads_per_buyer', ws, avgPerBuyer(ws));
    // payment-backed, same swap as reports/lead-model.js (leadAssigned was TRUE on
    // trips with no successful payment, so leads_sold overstated sales).
    add('leads_sold', ws, val(ws, 'lead_purchases'));
    add('leads_sold_total', ws, val(ws, 'lead_purchases'));
    add('leads_expired', ws, val(ws, 'leads_expired'));
    add('lead_refund_requests', ws, val(ws, 'refund_requests'));
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
