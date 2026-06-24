// Standalone Suvidha MONTHLY rollup entry point — calendar-month, last 7 complete months.
// Computes monthly Suvidha metrics + 7-month trend series and writes them to
// reporting.ReportMetricsMonthly / reporting.ReportTimeseriesMonthly.
// No AI forecast, no AI insights (monthly is a deterministic comparison report).
//
// Focused substitute for the Suvidha portion of the merged monthly run (reports/run-monthly.js);
// emits identical metricKeys/seriesKeys so the renderer works unchanged.
//   REPORT_DATE=YYYY-MM-DD   any date; the headline month is the latest complete calendar month <= it
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const {
  query, yesterdayIST, lastCompleteMonthEnd,
  writeReportMetricsMonthly, writeReportTimeseriesMonthly,
} = require('./lib');

const REPORTS = [
  require('./monthly/suvidha'),
];

// Apply monthly L3 views from reports/sql/monthly/ (CREATE OR REPLACE VIEW — idempotent).
async function applyViewsMonthly() {
  const dir = path.join(__dirname, 'sql', 'monthly');
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter((x) => x.endsWith('.sql'));
  
  const failed = [];
  for (const f of files) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8');
    try {
      await query(sql);
    } catch (err) {
      failed.push({ file: f, sql, err });
    }
  }

  const stillFailed = [];
  for (const item of failed) {
    try {
      await query(item.sql);
    } catch (err) {
      stillFailed.push({ file: item.file, err });
    }
  }

  if (stillFailed.length > 0) {
    throw new Error(`Failed to apply monthly views:\n` + stillFailed.map(x => `  - ${x.file}: ${x.err.message || x.err}`).join('\n'));
  }
  console.log(`  ${files.length} monthly view(s) applied`);
}

function fmtDelta(p) {
  if (p == null) return '   — ';
  return `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;
}

async function runSuvidhaMonthlyRollup(reportMonthEnd) {
  console.log(`report-agent SUVIDHA MONTHLY rollup — month ending ${reportMonthEnd} (IST)\n`);
  await applyViewsMonthly();

  let ok = 0, failed = 0;
  for (const mod of REPORTS) {
    try {
      const { metrics, series } = await mod.build(reportMonthEnd);
      await writeReportMetricsMonthly(reportMonthEnd, mod.REPORT_NAME, metrics);
      await writeReportTimeseriesMonthly(reportMonthEnd, mod.REPORT_NAME, series);
      console.log(`\n  ${mod.REPORT_NAME} — ${metrics.length} metrics, ${series.length} monthly points:`);
      for (const m of metrics) {
        if (m.metricKey === 'ai_insight') continue;
        console.log(`    ${m.metricKey.padEnd(28)} ${String(Math.round(m.value)).padStart(11)}  ${fmtDelta(m.pctDelta)}`);
      }
      ok++;
    } catch (e) {
      failed++;
      console.error(`\n  ${mod.REPORT_NAME} — FAILED: ${e.message || e}`);
    }
  }

  console.log(`\ndone — ${ok} ok, ${failed} failed.`);
  if (failed) process.exit(1);
}

async function cliMain() {
  const reportMonthEnd = lastCompleteMonthEnd(process.env.REPORT_DATE || yesterdayIST());
  try {
    await runSuvidhaMonthlyRollup(reportMonthEnd);
  } catch (e) {
    console.error('FATAL:', e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { runSuvidhaMonthlyRollup };
