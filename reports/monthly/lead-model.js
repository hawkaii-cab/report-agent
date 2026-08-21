// Monthly Lead Model — 7 calendar months of the wasted-trip recovery engine.
// Emits the SAME seriesKeys as reports/lead-model.js so the merged Business Report's
// per-metric monthly mini-chart (CFG._mo, keyed by seriesKey) picks them up with no
// renderer changes. See reports/weekly/lead-model.js for the scope note.
const { query, monthBuckets, pctDelta } = require('../lib');
const { DEPOSIT_AMOUNT, ACTIVE_DEPOSITORS_ASOF } = require('../lead-model');

const REPORT_NAME = 'lead_model';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, lead_revenue, lead_purchases, ' +
    'lead_paying_drivers, lead_new_deposits, leads_sold, leads_expired, refund_requests ' +
    'FROM `bwi-cabswalle.reporting.v_lead_model_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end) ORDER BY monthStart',
    { start: months[0], end: cur }
  );

  // Active depositors / float are LIVE levels — no per-month history exists, so the current
  // level is reported for the headline month (same treatment as the daily module).
  // Read AS OF the month-ending date — never the live `active` flag, which cannot reconstruct a
  // past month (see reports/lead-model.js). Paid on or before the month end, money not yet
  // released back.
  const [dep] = await query(ACTIVE_DEPOSITORS_ASOF, { asOf: reportMonthEnd });
  const activeDepositors = Number(dep.active_depositors || 0);

  const mo = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const val = (ms, col) => Number(mo(ms)[col] || 0);
  const revenue = (ms) => val(ms, 'lead_revenue');
  const deposits = (ms) => val(ms, 'lead_new_deposits');
  const depositMoney = (ms) => deposits(ms) * DEPOSIT_AMOUNT;
  const avgPerBuyer = (ms) => (val(ms, 'lead_paying_drivers')
    ? val(ms, 'lead_purchases') / val(ms, 'lead_paying_drivers') : 0);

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
  const add = (seriesKey, ms, value) =>
    series.push({ reportName: REPORT_NAME, seriesKey, pointDate: ms, value });
  for (const ms of months) {
    add('lead_revenue', ms, revenue(ms));
    add('lead_new_deposits', ms, deposits(ms));
    add('lead_avg_leads_per_buyer', ms, avgPerBuyer(ms));
    // payment-backed, same swap as reports/lead-model.js (leadAssigned was TRUE on
    // trips with no successful payment, so leads_sold overstated sales).
    add('leads_sold', ms, val(ms, 'lead_purchases'));
    add('leads_sold_total', ms, val(ms, 'lead_purchases'));
    add('leads_expired', ms, val(ms, 'leads_expired'));
    add('lead_refund_requests', ms, val(ms, 'refund_requests'));
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
