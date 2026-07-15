// report-agent rollup entry point.
// Computes one IST day's report metrics + trend series + AI.FORECAST projection +
// AI insights and writes them to reporting.ReportMetrics / reporting.ReportTimeseries.
//   REPORT_DATE=YYYY-MM-DD   override the report day (default: yesterday IST)
//   AI_INSIGHTS=true         opt in to the AI insight step (off by default)
//   FORECAST=false           skip the AI.FORECAST step (no projection / grounding)
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const fs = require('fs');
const { query, yesterdayIST, writeReportMetrics, writeReportTimeseries } = require('./lib');
const { generateInsight } = require('./insights');
const { buildForecast } = require('./forecast');
const { buildPartials } = require('./partials');
const { syncGcpCostToTechExp } = require('../service/gcp-sheet');

// Report modules — each exports { REPORT_NAME, build(reportDate) -> { metrics, series } }.
// Add a module here to add a report section; nothing else changes.
const REPORTS = [
  require('./value-drivers'),
  require('./collection'),
  require('./revenue'),
  require('./subscription'),
  require('./booking'),
  require('./suvidha'),
  require('./suvidha-per-service'),
  require('./suvidha-agents'),
  require('./border-tax-requests'),
  require('./users'),
  require('./active-users'),
  require('./consumption'),
  require('./driver-wallet-balance'),
  require('./driver-ltv'),
  require('./daily-arpu'),
  require('./trips'),
  require('./routes'),
  require('./expense'),
  require('./tech-expense'),
  require('./other-expense'),
  require('./profit'),
  require('./month-progress'),
  require('./year-progress'),
  require('./payment-distribution'),
  require('./state-wise-payment-distribution'),
  require('./guaranteed-trips'),
  require('./guaranteed-booking-routes'),
  require('./club-analytics'),
  require('./challan-analytics'),
  require('./app-usage'),
  require('./support-tickets'),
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

async function runRollup(reportDate) {
  console.log(`report-agent rollup — reportDate ${reportDate} (IST)${AI_ON ? '' : '  [AI off]'}\n`);

  await applyViews();

  console.log("  syncing daily driver wallet balance...");
  try {
    await query(`
      MERGE \`bwi-cabswalle.reporting.t_current_driver_balance_daily\` T
      USING (
        SELECT
          DATE(@d) AS syncedAt,
          SUM(balance) AS total_balance
        FROM \`bwi-cabswalle.businessDataset.currentDriverBalance\`
      ) S
      ON T.syncedAt = S.syncedAt
      WHEN MATCHED THEN
        UPDATE SET total_balance = S.total_balance
      WHEN NOT MATCHED THEN
        INSERT (syncedAt, total_balance) VALUES (S.syncedAt, S.total_balance)
    `, { d: reportDate });
  } catch (err) {
    console.warn("  WARNING: Could not sync driver wallet balance:", err.message);
  }

  // Backfill Google Cloud cost straight into expenses.techExp (the store the tech-expense report
  // reads) from the billing export, BEFORE any report builds — so the report never lags behind the
  // sheet or the once-a-day sheet->techExp rebuild. Fills settled days (up to day-before-yesterday)
  // whose Google_cloud is still empty; never overwrites. Non-fatal — a billing/permission hiccup
  // must not fail the rollup. See service/gcp-sheet.js.
  console.log("  syncing Google Cloud cost into techExp...");
  try {
    const g = await syncGcpCostToTechExp();
    console.log(`  Google Cloud filled into techExp through ${g.dayBeforeYesterday} (from ${g.floor})`);
  } catch (err) {
    console.warn("  WARNING: Could not sync Google Cloud cost into techExp:", err.message);
  }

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
  const headlines = [];
  for (const mod of REPORTS) {
    try {
      const { metrics, series } = await mod.build(reportDate);

      // Expected-range grounding — attach the reportDate band to headline metrics
      // whose metricKey matches a forecast series (6 of 7; active_users windows skip).
      for (const m of metrics) {
        const forecastKey = m.metricKey === 'premium_users' ? 'premium_users_daily' : m.metricKey;
        const g = fc.grounding[forecastKey];
        if (g) {
          m.expectedLow = g.low;
          m.expectedHigh = g.high;
          m.inRange = m.value >= g.low && m.value <= g.high;
        }
      }

      // Forecast rows for every series in this report that AI.FORECAST covered.
      // (Most reports have one — multi-chart sections like suvidha have several.)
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
      // Projection note only when a headline metric IS one of the forecasted series —
      // skips active_users, whose headline is a window count, not the daily series.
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

      // In-progress week-to-date / month-to-date points for the merged report's flow
      // metrics (kind 'wtd'/'mtd'); empty for stock/ratio reports. Written in the SAME
      // ReportTimeseries scope as this report's series so replaceScope doesn't drop them.
      const partialRows = await buildPartials(mod.REPORT_NAME, reportDate);

      await writeReportMetrics(reportDate, mod.REPORT_NAME, metrics);
      await writeReportTimeseries(reportDate, mod.REPORT_NAME, [...series, ...fcRows, ...partialRows]);
      for (const m of metrics) if (m.section === 'headline') headlines.push(m);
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

  // Executive-summary insight synthesising every report's headline metrics.
  if (AI_ON && headlines.length) {
    try {
      const text = await generateInsight('executive summary', headlines, reportDate);
      await writeReportMetrics(reportDate, 'executive_summary', [summaryRow('executive_summary', text)]);
      console.log('\n  executive_summary — insight written');
    } catch (e) {
      console.error(`  executive_summary — insight skipped: ${e.message || e}`);
    }
  }

  console.log(`\ndone — ${ok} ok, ${failed} failed.`);
  if (failed) process.exit(1);
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try {
    await runRollup(reportDate);
  } catch (e) {
    console.error('FATAL:', e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { runRollup };
