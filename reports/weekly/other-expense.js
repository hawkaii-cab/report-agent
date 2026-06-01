// Weekly Other Expenses — ISO-week mirror of reports/other-expense.js (flow -> weekly sums).
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'other_expenses';

const COMPONENTS = [
  { key: 'accounting',      label: 'Accounting' },
  { key: 'legal',           label: 'Legal' },
  { key: 'office_rent',     label: 'Office Rents (Gurgaon + Saharanpur)' },
  { key: 'office_expenses', label: 'Office Expenses (Gurgaon + Saharanpur)' },
  { key: 'tax_vendor',      label: 'Tax Vendor' },
];

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, accounting, legal, office_rent, ' +
    'office_expenses, tax_vendor, total_other_expense ' +
    'FROM `bwi-cabswalle.reporting.v_other_expense_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const day = (ws) => rows.find((r) => r.weekStart === ws) || {};
  const val = (ws, f) => Number(day(ws)[f] || 0);

  const mk = (section, key, label, value, priorValue) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
  });

  const metrics = [
    mk('headline', 'total_other_expense', 'Total Other Expense', val(cur, 'total_other_expense'), val(prior, 'total_other_expense')),
    ...COMPONENTS.map((c) => mk('breakdown', c.key, c.label, val(cur, c.key), val(prior, c.key))),
  ];

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_other_expense', pointDate: ws, value: val(ws, 'total_other_expense') });
    for (const c of COMPONENTS) {
      series.push({ reportName: REPORT_NAME, seriesKey: c.key, pointDate: ws, value: val(ws, c.key) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
