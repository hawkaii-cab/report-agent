const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'driver_growth';

// The window, relative to the report date's IST week (Mon–Sun):
//   [3 history weeks, hidden] [10 SHOWN weeks] [2 recent complete weeks, hidden] [running week, never used]
// The running week is incomplete. The 2 recent complete weeks are held back as well, so every
// shown week has settled. The 3 history weeks are never shown: they only exist so the first shown
// week's retained / resurrected / churned have a prior week to be measured against (the view
// judges "new" on full history regardless). See BUSINESS_REPORT_LOGIC.md §41.
const SHOWN_WEEKS = 10;
const HIDDEN_RECENT_WEEKS = 2;

const KEYS = [
  ['active', 'growth_active', 'Active Drivers', 'count'],
  ['retained', 'growth_retained', 'Retained', 'count'],
  ['new_active', 'growth_new', 'New', 'count'],
  ['resurrected', 'growth_resurrected', 'Resurrected', 'count'],
  ['churned', 'growth_churned', 'Churned', 'count'],
  ['quick_ratio', 'growth_quick_ratio', 'Quick Ratio', 'ratio'],
];

// Monday of the IST week containing `dateStr` ('YYYY-MM-DD').
function mondayOf(dateStr) {
  const dow = new Date(dateStr + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
  return addDays(dateStr, -((dow + 6) % 7));
}

async function build(reportDate) {
  const running = mondayOf(reportDate);
  const lastShown = addDays(running, -7 * (HIDDEN_RECENT_WEEKS + 1));
  const firstShown = addDays(lastShown, -7 * (SHOWN_WEEKS - 1));

  const rows = await query(
    'SELECT CAST(week_start AS STRING) AS week_start, active, retained, new_active, resurrected, churned, quick_ratio ' +
    'FROM `bwi-cabswalle.reporting.v_driver_growth_weekly` ' +
    'WHERE week_start BETWEEN DATE(@from) AND DATE(@to) ORDER BY week_start',
    { from: firstShown, to: lastShown }
  );
  if (rows.length !== SHOWN_WEEKS) {
    throw new Error(`expected ${SHOWN_WEEKS} weeks ${firstShown}..${lastShown}, got ${rows.length}`);
  }
  const val = (r, col) => (r[col] == null ? null : Number(r[col]));

  const last = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const metrics = KEYS.map(([col, key, label, unit]) => ({
    reportName: REPORT_NAME, section: 'headline', metricKey: key,
    metricLabel: label, value: val(last, col), priorValue: val(prev, col),
    pctDelta: pctDelta(val(last, col), val(prev, col)), unit, insightText: null,
  }));
  // Net change = new + resurrected − churned: how many drivers the active base gained that week.
  const net = (r) => val(r, 'new_active') + val(r, 'resurrected') - val(r, 'churned');
  metrics.push({
    reportName: REPORT_NAME, section: 'headline', metricKey: 'growth_net',
    metricLabel: 'Net Change', value: net(last), priorValue: net(prev),
    pctDelta: pctDelta(net(last), net(prev)), unit: 'count', insightText: null,
  });

  // The Quick Ratio CARD shows the plain average of the 10 shown weeks' ratios (the chart shows each
  // week). priorValue carries the latest week's ratio so the card can show it underneath.
  const qrs = rows.map((r) => val(r, 'quick_ratio')).filter((v) => v != null);
  metrics.push({
    reportName: REPORT_NAME, section: 'headline', metricKey: 'growth_quick_ratio_avg',
    metricLabel: 'Avg Quick Ratio (10 wks)', value: qrs.reduce((a, v) => a + v, 0) / qrs.length,
    priorValue: val(last, 'quick_ratio'), pctDelta: null, unit: 'ratio', insightText: null,
  });

  // pointDate = the week's Monday.
  const series = [];
  for (const r of rows) {
    for (const [col, key] of KEYS) {
      series.push({ reportName: REPORT_NAME, seriesKey: key, pointDate: r.week_start, value: val(r, col) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
