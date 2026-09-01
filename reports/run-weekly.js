// Weekly report rollup entry point — ISO-week (Mon–Sun), compares the last 7 complete weeks.
// Computes weekly metrics + 7-week trend series and writes them to
// reporting.ReportMetricsWeekly / reporting.ReportTimeseriesWeekly.
// No AI forecast, no AI insights (weekly is a deterministic comparison report).
//   REPORT_DATE=YYYY-MM-DD   any date; the headline week is the latest complete ISO week <= it
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const {
  query, yesterdayIST, lastCompleteWeekEnd,
  writeReportMetricsWeekly, writeReportTimeseriesWeekly,
} = require('./lib');

// Weekly report modules — same { REPORT_NAME, build(reportWeekEnd) } contract as daily,
// emitting identical metricKeys/seriesKeys so the renderer's SECTIONS work unchanged.
const REPORTS = [
  require('./weekly/value-drivers'),
  require('./weekly/collection'),
  require('./weekly/revenue'),
  require('./weekly/subscription'),
  require('./weekly/booking'),
  require('./weekly/suvidha'),
  require('./weekly/users'),
  require('./weekly/active-users'),
  require('./weekly/consumption'),
  require('./weekly/driver-ltv'),
  require('./weekly/daily-arpu'),
  require('./weekly/trips'),
  require('./weekly/lead-model'),
  require('./weekly/expense'),
  require('./weekly/tech-expense'),
  require('./weekly/other-expense'),
  require('./weekly/profit'),
  require('./weekly/month-progress'),
];

// Apply weekly L3 views from reports/sql/weekly/ (CREATE OR REPLACE VIEW — idempotent).
// Kept separate from the daily applyViews(): the daily run never touches these.
async function applyViewsWeekly() {
  const dir = path.join(__dirname, 'sql', 'weekly');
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
    throw new Error(`Failed to apply weekly views:\n` + stillFailed.map(x => `  - ${x.file}: ${x.err.message || x.err}`).join('\n'));
  }
  console.log(`  ${files.length} weekly view(s) applied`);
}

function fmtDelta(p) {
  if (p == null) return '   — ';
  return `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;
}

async function runWeeklyRollup(reportWeekEnd) {
  console.log(`report-agent WEEKLY rollup — week ending ${reportWeekEnd} (Sun, IST)\n`);
  await applyViewsWeekly();

  let ok = 0, failed = 0;
  for (const mod of REPORTS) {
    try {
      const { metrics, series } = await mod.build(reportWeekEnd);
      await writeReportMetricsWeekly(reportWeekEnd, mod.REPORT_NAME, metrics);
      await writeReportTimeseriesWeekly(reportWeekEnd, mod.REPORT_NAME, series);
      console.log(`\n  ${mod.REPORT_NAME} — ${metrics.length} metrics, ${series.length} weekly points:`);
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
  const reportWeekEnd = lastCompleteWeekEnd(process.env.REPORT_DATE || yesterdayIST());
  try {
    await runWeeklyRollup(reportWeekEnd);
  } catch (e) {
    console.error('FATAL:', e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { runWeeklyRollup };
