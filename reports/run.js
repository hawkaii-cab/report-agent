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
  require('./suvidha-refunds'),
  require('./suvidha-agents'),
  require('./border-tax-requests'),
  require('./users'),
  require('./active-users'),
  require('./driver-growth'),
  require('./consumption'),
  require('./driver-wallet-balance'),
  require('./driver-ltv'),
  require('./daily-arpu'),
  require('./trips'),
  require('./lead-model'),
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
  require('./challan-funnel'),
  require('./border-tax-funnel'),
  require('./state-tax-funnel'),
  require('./sos-funnel'),
  require('./support-funnel'),
  require('./stay-funnel'),
  require('./app-usage'),
  require('./feature-time'),
  require('./support-tickets'),
];

const AI_ON = process.env.AI_INSIGHTS === 'true';
const FORECAST_ON = process.env.FORECAST !== 'false';

// Apply L3 metric views from reports/sql/ (CREATE OR REPLACE VIEW — idempotent).
async function applyViews() {
  const dir = path.join(__dirname, 'sql');
  if (!fs.existsSync(dir)) return;
  // The unfinished flow-distribution view is owned by reports/run-flow.js and must not
  // be applied by the production daily rollup.
  const files = fs.readdirSync(dir).filter((x) => x.endsWith('.sql') && x !== 'v_flow_distribution_daily.sql');
  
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

async function runRollup(reportDate) {
  console.log(`report-agent rollup — reportDate ${reportDate} (IST)${AI_ON ? '' : '  [AI off]'}\n`);

  await applyViews();

  // Two bases are frozen every day, and the report reads the SECOND one:
  //   total_balance   — SUM(balance), no filter. The ORIGINAL definition. Overdrawn drivers
  //                     net off, so it is a NET POSITION, not a liability. Kept only so the
  //                     pre-2026-08-18 history stays intact and the basis change is auditable.
  //   total_liability — SUM(balance) WHERE balance > 0, test drivers excluded. The CURRENT
  //                     definition of `driver_wallet_balance` (redefined 2026-08-18): what
  //                     cabswale actually owes drivers. You do not owe a negative balance.
  //
  // ⚠ total_liability CANNOT BE BACKFILLED. Rows written before 2026-08-18 have it NULL and
  // must stay NULL. `currentDriverBalance` is current-state only, there is no frozen per-day
  // balance anywhere (DriverDailySnapshot has no balance column), and replaying
  // driverWalletTransactions misestimates the overdraft component by ~60% (-Rs.5.66L replayed
  // vs -Rs.3.52L actual), so any reconstruction would be invented precision. The reader in
  // reports/driver-wallet-balance.js therefore SKIPS null days rather than falling back to
  // total_balance — silently mixing the two bases would put a fake ~3.3% step in the trend.
  //
  // The test-driver exclusion is a no-op on this table (it holds none) but is written out
  // anyway so the definition is self-documenting and survives the mirror gaining one.
  console.log("  syncing daily driver wallet balance...");
  try {
    await query(`
      MERGE \`bwi-cabswalle.reporting.t_current_driver_balance_daily\` T
      USING (
        SELECT
          DATE(@d) AS syncedAt,
          SUM(balance) AS total_balance,
          SUM(IF(balance > 0
                 AND driverId NOT IN (
                   SELECT driverId
                   FROM \`bwi-cabswalle.businessDataset.TestingDriverId\`
                   WHERE driverId IS NOT NULL
                 ), balance, 0)) AS total_liability
        FROM \`bwi-cabswalle.businessDataset.currentDriverBalance\`
      ) S
      ON T.syncedAt = S.syncedAt
      WHEN MATCHED THEN
        UPDATE SET total_balance = S.total_balance, total_liability = S.total_liability
      WHEN NOT MATCHED THEN
        INSERT (syncedAt, total_balance, total_liability)
        VALUES (S.syncedAt, S.total_balance, S.total_liability)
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

  // techExp staleness guard. expenses.techExp is CREATE OR REPLACE'd from the "Tech exp" Google
  // Sheet by the "Nightly Sync - Tech Exp" scheduled query.
  //
  // SCHEDULING INVARIANT — that job must never fire while this rollup is running. It was at 04:06
  // IST (22:36 UTC), i.e. INSIDE this run (04:00–04:09 IST), and the CREATE OR REPLACE wipes the
  // Google_cloud values syncGcpCostToTechExp() MERGEs in above (the sheet's column is empty for
  // recent days). Reports built before the rebuild saw those values, reports built after did not,
  // so `tech_expenses` and `profit` disagreed on days when the ~1s race went the wrong way —
  // 2026-08-07 (₹4,681 vs ₹1,947) and 2026-08-09 (₹7,057 vs ₹5,144); 2026-08-08 won it by 1.2s and
  // looked fine. Moved to 05:00 IST (23:30 UTC) on 2026-08-10 so it lands after the rollup ends.
  // If the rollup's start time ever moves, move this job too.
  //
  // That job is all-or-nothing: ONE unparseable date cell
  // (a date typed as text, e.g. '7/19/2026') aborts the whole rebuild and leaves techExp frozen at
  // its last good day — it has happened twice (2026-07-14, 2026-07-22).
  //
  // Nothing downstream notices on its own, which is why this check exists. v_tech_expense_daily
  // builds its own calendar and divides a running month total by day-of-month, so a frozen source
  // does NOT leave a hole — it renders as a smooth ~5%/day DECLINE that reads as a genuine cost
  // saving. The 2026-07-22 stall showed 19-22 Jul falling 26,251 -> 21,689 on data that stopped at
  // the 18th. Warn loudly rather than fail: a stale sheet must not block the other 20 reports.
  try {
    const [t] = await query(
      'SELECT CAST(MAX(Date_) AS STRING) AS lastDay FROM `bwi-cabswalle.expenses.techExp` ' +
      'WHERE Google_cloud IS NOT NULL'
    );
    const lastDay = t && t.lastDay;
    if (!lastDay || lastDay < reportDate) {
      console.warn(
        `  WARNING: expenses.techExp has no spend rows after ${lastDay || 'never'} but the report ` +
        `date is ${reportDate}. Tech Expense figures for the missing days are NOT real — the view ` +
        `dilutes the last known month total across the extra days, producing a fake downward trend. ` +
        `Cause is almost always a date cell entered as TEXT in the "Tech exp" sheet, which fails the ` +
        `05:00 IST rebuild. Fix the cell, then re-run: CREATE OR REPLACE TABLE ` +
        `\`bwi-cabswalle.expenses.techExp\` AS SELECT * FROM \`bwi-cabswalle.expenses.ext_techExpRaw\` ` +
        `WHERE Date_ IS NOT NULL`
      );
    } else {
      console.log(`  techExp is current through ${lastDay}`);
    }
  } catch (err) {
    console.warn("  WARNING: Could not check techExp freshness:", err.message);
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
        const g = CUMULATIVE_REPORTS.has(mod.REPORT_NAME) ? null : fc.grounding[forecastKey];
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
