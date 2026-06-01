// Monthly Tech Expenses — calendar-month mirror of reports/tech-expense.js (flow -> monthly sums).
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'tech_expenses';

const MAPPING = {
  google_cloud: 'Google Cloud',
  customer_interakt: 'Customer Interakt',
  partner_interakt: 'Partner Interakt',
  otp_less: 'OTP Less',
  invincible: 'Invinsible',
  cashfree: 'Cashfree',
  digital_ocean: 'Digital Ocean',
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  slack: 'Slack',
  gemini: 'Gemini',
  whatsapp_tool: 'Whatsapp Tool',
  legality: 'Leegality',
  godaddy: 'GoDaddy',
  superfone: 'Superfone',
  hiring_portals: 'Hiring Portals',
  canva: 'Canva',
  kalakar_io: 'Kalakar IO',
};

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const cols = ['monthStart', 'total_tech_expense', ...Object.keys(MAPPING)];
  const selectClause = cols.map((c) => c === 'monthStart' ? 'CAST(monthStart AS STRING) AS monthStart' : c).join(', ');

  const rows = await query(
    `SELECT ${selectClause} ` +
    'FROM `bwi-cabswalle.reporting.v_tech_expense_monthly` ' +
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
    mk('headline', 'total_tech_expense', 'Total Tech Expense', val(cur, 'total_tech_expense'), val(prior, 'total_tech_expense')),
  ];
  for (const [key, label] of Object.entries(MAPPING)) {
    const value = val(cur, key);
    const priorValue = val(prior, key);
    if (value !== 0 || priorValue !== 0) metrics.push(mk('breakdown', key, label, value, priorValue));
  }

  const series = [];
  for (const ms of months) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_tech_expense', pointDate: ms, value: val(ms, 'total_tech_expense') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
