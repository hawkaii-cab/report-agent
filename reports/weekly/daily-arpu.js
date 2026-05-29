// Weekly ARPU — ISO-week mirror of reports/daily-arpu.js. RATIO recomputed per week
// (weekly_revenue / weekly_distinct_paying_drivers), NOT an average of daily ARPUs.
// Keeps metricKey/seriesKey = daily_arpu so the renderer's section matches; labels say "Weekly".
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'daily_arpu';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, weekly_arpu, weekly_revenue, weekly_paying_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_driver_ltv_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end) ' +
    'ORDER BY weekStart',
    { start: weeks[0], end: cur }
  );
  const day = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const valArpu = (ws) => Number(day(ws).weekly_arpu || 0);
  const valRev = (ws) => Number(day(ws).weekly_revenue || 0);
  const valDrv = (ws) => Number(day(ws).weekly_paying_drivers || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline', 'daily_arpu', 'Weekly ARPU', valArpu(cur), valArpu(prior), 'inr'),
    mk('breakdown', 'daily_arpu_revenue', 'Weekly Revenue', valRev(cur), valRev(prior), 'inr'),
    mk('breakdown', 'daily_arpu_drivers', 'Weekly Paying Drivers', valDrv(cur), valDrv(prior), 'count'),
  ];

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'daily_arpu', pointDate: ws, value: valArpu(ws) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
