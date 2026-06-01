// Monthly Other Expenses — calendar-month mirror of reports/other-expense.js (flow -> monthly sums).
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'other_expenses';

const COMPONENTS = [
  { key: 'accounting',      label: 'Accounting' },
  { key: 'legal',           label: 'Legal' },
  { key: 'office_rent',     label: 'Office Rents (Gurgaon + Saharanpur)' },
  { key: 'office_expenses', label: 'Office Expenses (Gurgaon + Saharanpur)' },
  { key: 'tax_vendor',      label: 'Tax Vendor' },
];

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, accounting, legal, office_rent, ' +
    'office_expenses, tax_vendor, total_other_expense ' +
    'FROM `bwi-cabswalle.reporting.v_other_expense_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const day = (ms) => rows.find((r) => r.monthStart === ms) || {};
  const val = (ms, f) => Number(day(ms)[f] || 0);

  const mk = (section, key, label, value, priorValue) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
  });

  const metrics = [
    mk('headline', 'total_other_expense', 'Total Other Expense', val(cur, 'total_other_expense'), val(prior, 'total_other_expense')),
    ...COMPONENTS.map((c) => mk('breakdown', c.key, c.label, val(cur, c.key), val(prior, c.key))),
  ];

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_other_expense', pointDate: ms, value: val(ms, 'total_other_expense') });
    for (const c of COMPONENTS) {
      series.push({ reportName: REPORT_NAME, seriesKey: c.key, pointDate: ms, value: val(ms, c.key) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
