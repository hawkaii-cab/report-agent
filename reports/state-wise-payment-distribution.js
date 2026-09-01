const { query } = require('./lib');

const REPORT_NAME = 'state_wise_payment_distribution';

async function build(reportDate) {
  // Query the unified view
  // Sort by count_plans DESC, as chosen by the user
  const rows = await query(
    'SELECT state, count_plans, count_suvidha, count_booking ' +
    'FROM `bwi-cabswalle.reporting.v_state_wise_payment_distribution` ' +
    'ORDER BY count_plans DESC'
  );

  const metrics = [];

  // Convert each row into 3 metric rows: count_plans, count_suvidha, count_booking
  rows.forEach((row) => {
    const state = row.state;
    // We store the state as the metricLabel.
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'count_plans',
      metricLabel: state,
      value: Number(row.count_plans || 0),
      priorValue: null,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'count_suvidha',
      metricLabel: state,
      value: Number(row.count_suvidha || 0),
      priorValue: null,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'count_booking',
      metricLabel: state,
      value: Number(row.count_booking || 0),
      priorValue: null,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
