const { query, addDays, pctDelta } = require('./lib');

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

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const cols = ['istDate', 'total_tech_expense', ...Object.keys(MAPPING)];
  const selectClause = cols.map(c => c === 'istDate' ? 'CAST(istDate AS STRING) AS istDate' : c).join(', ');

  const rows = await query(
    `SELECT ${selectClause} ` +
    'FROM `bwi-cabswalle.reporting.v_tech_expense_daily` ' +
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
    mk('headline', 'total_tech_expense', 'Total Tech Expense', val(reportDate, 'total_tech_expense'), val(prior, 'total_tech_expense'), 'inr'),
  ];

  // Dynamic breakdown: only add active (non-zero today or yesterday) components
  for (const [key, label] of Object.entries(MAPPING)) {
    const value = val(reportDate, key);
    const priorValue = val(prior, key);
    if (value !== 0 || priorValue !== 0) {
      metrics.push(mk('breakdown', key, label, value, priorValue, 'inr'));
    }
  }

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'total_tech_expense', pointDate: ds, value: val(ds, 'total_tech_expense') });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build, MAPPING };
