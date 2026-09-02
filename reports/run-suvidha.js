// Standalone Suvidha DAILY rollup entry point.
// Computes one IST day's Suvidha report metrics + trend series + AI.FORECAST projection
// (+ optional AI insights) for the Suvidha report family ONLY, and writes them to
// reporting.ReportMetrics / reporting.ReportTimeseries.
//
// This is a focused substitute for the Suvidha portion of the merged daily run (reports/run.js);
// the merged run still emits these same reports — this just lets the Suvidha report be rolled up
// on its own trigger/schedule. Emits identical metricKeys/seriesKeys so render-suvidha.js works
// unchanged.
//   REPORT_DATE=YYYY-MM-DD   override the report day (default: yesterday IST)
//   AI_INSIGHTS=true         opt in to the AI insight step (off by default)
//   FORECAST=false           skip the AI.FORECAST step (no projection / grounding)
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const { query, yesterdayIST, writeReportMetrics, writeReportTimeseries } = require('./lib');
const { generateInsight } = require('./insights');
const { buildForecast } = require('./forecast');

// Suvidha report modules — each exports { REPORT_NAME, build(reportDate) -> { metrics, series } }.
// render-suvidha.js also reads consumption (wallet), value_drivers (unique/repeat drivers) and
// the month/year progress reports, so the focused rollup must emit those too.
const REPORTS = [
  require('./suvidha'),
  require('./suvidha-per-service'),
  require('./suvidha-refunds'),
  require('./suvidha-agents'),
  require('./border-tax-requests'),
  require('./challan-analytics'),
  require('./challanwala'),
  require('./consumption'),
  require('./value-drivers'),
  require('./month-progress'),
  require('./year-progress'),
];

const AI_ON = process.env.AI_INSIGHTS === 'true';
const FORECAST_ON = process.env.FORECAST !== 'false';

// Apply L3 metric views from reports/sql/ (CREATE OR REPLACE VIEW — idempotent).
async function applyViews() {
  const dir = path.join(__dirname, 'sql');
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
    throw new Error(`Failed to apply views:\n` + stillFailed.map(x => `  - ${x.file}: ${x.err.message || x.err}`).join('\n'));
  }
  console.log(`  ${files.length} view(s) applied`);
}

function fmtDelta(p) {
  if (p == null) return '   — ';
  return `${p >= 0 ? '+' : ''}${p.toFixed(1)}%`;
}

function summaryRow(reportName, insightText) {
  return {
    reportName, section: 'summary', metricKey: 'ai_insight', metricLabel: 'AI Insight',
    value: null, priorValue: null, pctDelta: null, unit: null, insightText,
  };
}

// One-line projection summary of a forecast series, for the insight prompt.
function projectionNote(label, points) {
  if (!points || !points.length) return null;
  const vals = points.map((p) => p.value);
  const lo = Math.round(Math.min(...vals)).toLocaleString('en-IN');
  const hi = Math.round(Math.max(...vals)).toLocaleString('en-IN');
  return `${points.length}-day projection for ${label}: ${lo}–${hi}`;
}

// AI.FORECAST bands are fitted to DAILY series. month_progress / year_progress reuse the SAME
// metricKeys for CUMULATIVE window totals (MTD / FY-to-date), so a band lookup keyed on metricKey
// alone compares an FY-to-date total against a one-day band and marks every one of them
// "outside range". Those reports are excluded from grounding entirely — a cumulative total has no
// meaningful daily band. Their metrics carry no expectedLow/High and no inRange, which is correct:
// they show no % change either (see SUVIDHA_LOGIC.md §9).
const CUMULATIVE_REPORTS = new Set(['month_progress', 'year_progress']);

async function runSuvidhaRollup(reportDate) {
  console.log(`report-agent SUVIDHA rollup — reportDate ${reportDate} (IST)${AI_ON ? '' : '  [AI off]'}\n`);

  await applyViews();

  // AI.FORECAST projection + expected-range grounding for every headline series.
  let fc = { grounding: {}, forecast: {} };
  if (FORECAST_ON) {
    try {
      fc = await buildForecast(reportDate);
      console.log(`  forecast computed — ${Object.keys(fc.forecast).length} series`);
    } catch (e) {
      console.error(`  forecast skipped: ${e.message || e}`);
    }
  }

  let ok = 0, failed = 0;
  for (const mod of REPORTS) {
    try {
      const { metrics, series } = await mod.build(reportDate);

      // Expected-range grounding — attach the reportDate band to headline metrics
      // whose metricKey matches a forecast series.
      for (const m of metrics) {
        const g = CUMULATIVE_REPORTS.has(mod.REPORT_NAME) ? null : fc.grounding[m.metricKey];
        if (g) {
          m.expectedLow = g.low;
          m.expectedHigh = g.high;
          m.inRange = m.value >= g.low && m.value <= g.high;
        }
      }

      // Forecast rows for every series in this report that AI.FORECAST covered.
      const seriesKeys = [...new Set(series.map((s) => s.seriesKey))];
      const forecastedKeys = seriesKeys.filter((k) => fc.forecast[k]);
      const fcRows = [];
      for (const k of forecastedKeys) {
        for (const p of fc.forecast[k]) {
          fcRows.push({
            reportName: mod.REPORT_NAME, seriesKey: k, pointDate: p.pointDate,
            value: p.value, kind: 'forecast', lowerBound: p.low, upperBound: p.high,
          });
        }
      }
      let projection = null;
      const primaryKey = forecastedKeys[0];
      if (primaryKey) {
        const hl = metrics.find((m) => m.section === 'headline' && m.metricKey === primaryKey);
        if (hl) projection = projectionNote(hl.metricLabel, fc.forecast[primaryKey]);
      }

      if (AI_ON) {
        try {
          metrics.push(summaryRow(mod.REPORT_NAME,
            await generateInsight(mod.REPORT_NAME, metrics, reportDate, projection)));
        } catch (e) {
          console.error(`  ${mod.REPORT_NAME} — insight skipped: ${e.message || e}`);
        }
      }

      await writeReportMetrics(reportDate, mod.REPORT_NAME, metrics);
      await writeReportTimeseries(reportDate, mod.REPORT_NAME, [...series, ...fcRows]);
      console.log(`\n  ${mod.REPORT_NAME} — ${metrics.length} metrics, ` +
        `${series.length} trend + ${fcRows.length} forecast points:`);
      for (const m of metrics) {
        if (m.metricKey === 'ai_insight') continue;
        const flag = m.inRange === false ? '  ⚠ outside range' : '';
        console.log(`    ${m.metricKey.padEnd(26)} ${String(Math.round(m.value)).padStart(11)}` +
          `  ${fmtDelta(m.pctDelta)}${flag}`);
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
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try {
    await runSuvidhaRollup(reportDate);
  } catch (e) {
    console.error('FATAL:', e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { runSuvidhaRollup };
