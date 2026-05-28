// Report 11 — Other Expenses: compliance/accounts + office infra (monthly-averaged daily).
// Source: v_other_expense_daily. Rendered as a stacked-area composition of its 3 components.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'other_expenses';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, compliance_accounts, office_rent, ' +
    'office_expenses, total_other_expense ' +
    'FROM `bwi-cabswalle.reporting.v_other_expense_daily` ' +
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
    mk('headline',  'total_other_expense', 'Total Other Expense', val(reportDate, 'total_other_expense'), val(prior, 'total_other_expense'), 'inr'),
    mk('breakdown', 'compliance_accounts', 'Compliance & Accounts', val(reportDate, 'compliance_accounts'), val(prior, 'compliance_accounts'), 'inr'),
    mk('breakdown', 'office_rent',         'Office Rent',           val(reportDate, 'office_rent'),         val(prior, 'office_rent'),         'inr'),
    mk('breakdown', 'office_expenses',     'Office Expenses',       val(reportDate, 'office_expenses'),     val(prior, 'office_expenses'),     'inr'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_other_expense', pointDate: ds, value: val(ds, 'total_other_expense') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'compliance_accounts', pointDate: ds, value: val(ds, 'compliance_accounts') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'office_rent',         pointDate: ds, value: val(ds, 'office_rent') });
    series.push({ reportName: REPORT_NAME, seriesKey: 'office_expenses',     pointDate: ds, value: val(ds, 'office_expenses') });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
