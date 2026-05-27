const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'profit';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, revenue, total_expense, profit ' +
    'FROM `bwi-cabswalle.reporting.v_profit_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d) ' +
    'ORDER BY istDate',
    { start: windowStart, d: reportDate }
  );

  const day = (ds) => rows.find((r) => r.istDate === ds) || {};
  const val = (ds, f) => Number(day(ds)[f] || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline', 'total_profit',        'Total Profit',   val(reportDate, 'profit'),        val(prior, 'profit'),        'inr'),
    mk('headline', 'profit_revenue',      'Total Revenue',  val(reportDate, 'revenue'),       val(prior, 'revenue'),       'inr'),
    mk('headline', 'profit_total_expense', 'Total Expense',  val(reportDate, 'total_expense'), val(prior, 'total_expense'), 'inr'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_profit', pointDate: ds, value: val(ds, 'profit') });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
