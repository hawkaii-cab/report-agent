// Local-only runner for the unfinished New Flow Distribution report.
// This file is excluded from the Cloud Function deployment source.
const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query, yesterdayIST, writeReportMetrics, writeReportTimeseries } = require('./lib');
const { build, REPORT_NAME } = require('./flow-distribution');

async function applyFlowView() {
  const file = path.join(__dirname, 'sql', 'v_flow_distribution_daily.sql');
  if (!fs.existsSync(file)) throw new Error(`Missing flow view: ${file}`);
  await query(fs.readFileSync(file, 'utf8'));
  console.log('  flow distribution view applied');
}

async function runFlowRollup(reportDate) {
  console.log(`flow-distribution rollup — reportDate ${reportDate} (IST)`);
  await applyFlowView();
  const { metrics, series } = await build(reportDate);
  await writeReportMetrics(reportDate, REPORT_NAME, metrics);
  await writeReportTimeseries(reportDate, REPORT_NAME, series);
  console.log(`done — ${metrics.length} metrics, ${series.length} series points`);
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try {
    await runFlowRollup(reportDate);
  } catch (error) {
    console.error('FATAL:', error.message || error);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { runFlowRollup };
