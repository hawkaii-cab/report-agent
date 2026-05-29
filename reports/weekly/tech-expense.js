// Weekly Tech Expenses — ISO-week mirror of reports/tech-expense.js (flow -> weekly sums).
const { query, weekBuckets, pctDelta } = require('../lib');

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

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const cols = ['weekStart', 'total_tech_expense', ...Object.keys(MAPPING)];
  const selectClause = cols.map((c) => c === 'weekStart' ? 'CAST(weekStart AS STRING) AS weekStart' : c).join(', ');

  const rows = await query(
    `SELECT ${selectClause} ` +
    'FROM `bwi-cabswalle.reporting.v_tech_expense_weekly` ' +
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
    mk('headline', 'total_tech_expense', 'Total Tech Expense', val(cur, 'total_tech_expense'), val(prior, 'total_tech_expense')),
  ];
  for (const [key, label] of Object.entries(MAPPING)) {
    const value = val(cur, key);
    const priorValue = val(prior, key);
    if (value !== 0 || priorValue !== 0) metrics.push(mk('breakdown', key, label, value, priorValue));
  }

  const series = [];
  for (const ws of weeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_tech_expense', pointDate: ws, value: val(ws, 'total_tech_expense') });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
