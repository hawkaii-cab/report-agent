// Monthly ARPU — calendar-month mirror of reports/daily-arpu.js. RATIO recomputed per month
// (monthly_revenue / monthly_distinct_paying_drivers), NOT an average of daily ARPUs.
// Keeps metricKey/seriesKey = daily_arpu so the renderer's section matches; labels say "Monthly".
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'daily_arpu';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, weekly_arpu, weekly_revenue, weekly_paying_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_driver_ltv_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end) ' +
    'ORDER BY monthStart',
    { start: months[0], end: cur }
  );
  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const valArpu = (ms) => Number(day(ms).weekly_arpu || 0);
  const valRev = (ms) => Number(day(ms).weekly_revenue || 0);
  const valDrv = (ms) => Number(day(ms).weekly_paying_drivers || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline', 'daily_arpu', 'Monthly ARPU', valArpu(cur), valArpu(prior), 'inr'),
    mk('breakdown', 'daily_arpu_revenue', 'Monthly Revenue', valRev(cur), valRev(prior), 'inr'),
    mk('breakdown', 'daily_arpu_drivers', 'Monthly Paying Drivers', valDrv(cur), valDrv(prior), 'count'),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'daily_arpu', pointDate: ms, value: valArpu(ms) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
