// Report 11 — Other Expenses: compliance/accounts + office infra (monthly-averaged daily).
// Source: v_other_expense_daily. Rendered as a stacked-area composition of its 3 components.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'other_expenses';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, accounting, legal, office_rent, ' +
    'office_expenses, tax_vendor, total_other_expense ' +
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

  // Breakdown line items (also the stacked-chart components, in this order).
  const COMPONENTS = [
    { key: 'accounting',      label: 'Accounting' },
    { key: 'legal',           label: 'Legal' },
    { key: 'office_rent',     label: 'Office Rents (Gurgaon + Saharanpur)' },
    { key: 'office_expenses', label: 'Office Expenses (Gurgaon + Saharanpur)' },
    { key: 'tax_vendor',      label: 'Tax Vendor' },
  ];

  const metrics = [
    mk('headline', 'total_other_expense', 'Total Other Expense', val(reportDate, 'total_other_expense'), val(prior, 'total_other_expense'), 'inr'),
    ...COMPONENTS.map((c) => mk('breakdown', c.key, c.label, val(reportDate, c.key), val(prior, c.key), 'inr')),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_other_expense', pointDate: ds, value: val(ds, 'total_other_expense') });
    for (const c of COMPONENTS) {
      series.push({ reportName: REPORT_NAME, seriesKey: c.key, pointDate: ds, value: val(ds, c.key) });
    }
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
