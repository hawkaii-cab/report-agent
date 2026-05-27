const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'expenses';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, google_ads, influencer, total_expense ' +
    'FROM `bwi-cabswalle.reporting.v_expense_daily` ' +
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
    mk('headline',  'total_expense', 'Total Marketing Expense', val(reportDate, 'total_expense'), val(prior, 'total_expense'), 'inr'),
    mk('breakdown', 'google_ads',    'Google Ads',              val(reportDate, 'google_ads'),    val(prior, 'google_ads'),    'inr'),
    mk('breakdown', 'influencer',    'Influencer',              val(reportDate, 'influencer'),    val(prior, 'influencer'),    'inr'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_expense', pointDate: ds, value: val(ds, 'total_expense') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'google_ads',    pointDate: ds, value: val(ds, 'google_ads') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'influencer',    pointDate: ds, value: val(ds, 'influencer') });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
