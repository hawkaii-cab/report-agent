// Rollup module for subscription plan distribution (1m, 3m, 6m, yearly counts).
const { query, monthStart, addMonths } = require('./lib');

const REPORT_NAME = 'payment_distribution';

async function build(reportDate) {
  // Compute start dates
  const d = new Date(reportDate + 'T00:00:00Z');
  const monthStartDay = monthStart(reportDate);
  
  // Indian FY starts 1 April
  const fyStartYear = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  const yearStart = `${fyStartYear}-04-01`;

  const [row] = await query(
    'SELECT ' +
    '  SUM(IF(istDate BETWEEN DATE(@monthStart) AND DATE(@d), count_1m, 0)) AS mtd_1m, ' +
    '  SUM(IF(istDate BETWEEN DATE(@monthStart) AND DATE(@d), count_3m, 0)) AS mtd_3m, ' +
    '  SUM(IF(istDate BETWEEN DATE(@monthStart) AND DATE(@d), count_6m, 0)) AS mtd_6m, ' +
    '  SUM(IF(istDate BETWEEN DATE(@monthStart) AND DATE(@d), count_yearly, 0)) AS mtd_yearly, ' +
    '  SUM(IF(istDate BETWEEN DATE(@yearStart) AND DATE(@d), count_1m, 0)) AS ytd_1m, ' +
    '  SUM(IF(istDate BETWEEN DATE(@yearStart) AND DATE(@d), count_3m, 0)) AS ytd_3m, ' +
    '  SUM(IF(istDate BETWEEN DATE(@yearStart) AND DATE(@d), count_6m, 0)) AS ytd_6m, ' +
    '  SUM(IF(istDate BETWEEN DATE(@yearStart) AND DATE(@d), count_yearly, 0)) AS ytd_yearly ' +
    'FROM `bwi-cabswalle.reporting.v_payment_distribution_daily` ' +
    'WHERE istDate BETWEEN DATE(@yearStart) AND DATE(@d)',
    { monthStart: monthStartDay, yearStart, d: reportDate }
  );

  const data = row || {
    mtd_1m: 0, mtd_3m: 0, mtd_6m: 0, mtd_yearly: 0,
    ytd_1m: 0, ytd_3m: 0, ytd_6m: 0, ytd_yearly: 0
  };

  const mk = (section, key, label, value) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value: Number(value || 0), priorValue: null, pctDelta: null, unit: 'count', insightText: null,
  });

  const metrics = [
    // Current Month values
    mk('current_month', '1_month_plan', '1 Month Plan (549)', data.mtd_1m),
    mk('current_month', '3_month_plan', '3 Month Plan (749/999)', data.mtd_3m),
    mk('current_month', '6_month_plan', '6 Month Plan (1299)', data.mtd_6m),
    mk('current_month', 'yearly_plan', 'Yearly Plan (2099)', data.mtd_yearly),

    // Financial Year values
    mk('financial_year', '1_month_plan', '1 Month Plan (549)', data.ytd_1m),
    mk('financial_year', '3_month_plan', '3 Month Plan (749/999)', data.ytd_3m),
    mk('financial_year', '6_month_plan', '6 Month Plan (1299)', data.ytd_6m),
    mk('financial_year', 'yearly_plan', 'Yearly Plan (2099)', data.ytd_yearly),
  ];

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
