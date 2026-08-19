// Exception-summary rollup: detect -> AI prose -> reporting.ReportExceptions.
//
//   REPORT_DATE=YYYY-MM-DD   override the report day (default: yesterday IST)
//   EXCEPTION_AI=false       skip the AI prose (page still renders; every number is computed)
//
// Runs AFTER reports/run.js in the daily job, because it reads the ReportMetrics rows that
// run.js has just written — including the AI.FORECAST band columns it stamps on.
//
// Persists to its own table rather than squeezing into ReportMetrics: a finding carries
// z-scores, streaks, window trends and kind-specific payloads that the fixed metric schema
// has nowhere to put. service/render-exception.js then reads ONLY this table, keeping the
// render contract intact (renderers never touch source tables).
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query, yesterdayIST, replaceScope } = require('./lib');
const { detectAnomalies } = require('./anomaly');
const { generateExceptionInsight } = require('./exception-insight');

const AI_ON = process.env.EXCEPTION_AI !== 'false';
const REPORT_NAME = 'exception_summary';
const TABLE = 'ReportExceptions';

// Idempotent — safe to run on every invocation, same pattern as applyViews() in run.js.
async function ensureTable() {
  await query(
    'CREATE TABLE IF NOT EXISTS `bwi-cabswalle.reporting.' + TABLE + '` (' +
    '  reportDate DATE NOT NULL, reportName STRING NOT NULL, generatedAt TIMESTAMP,' +
    '  report STRING, kind STRING, severity STRING, rank INT64, score FLOAT64,' +
    '  sourceReport STRING, section STRING, metricKey STRING, metricLabel STRING,' +
    '  displayLabel STRING, unit STRING, value FLOAT64, priorValue FLOAT64, pctDelta FLOAT64,' +
    '  expectedLow FLOAT64, expectedHigh FLOAT64, zScore FLOAT64,' +
    '  streakDays INT64, streakMovePct FLOAT64,' +
    '  windowPct FLOAT64, windowPrior FLOAT64, windowRecent FLOAT64,' +
    '  suspectDataGap BOOL, provisional BOOL, insightText STRING, detailJson STRING' +
    ') PARTITION BY reportDate'
  );
}

const numOrNull = (v) => (v == null || Number.isNaN(Number(v)) ? null : Number(v));

// Kind-specific payload that has no dedicated column — divergence legs, squeeze legs, stall
// facts and the 14-point sparkline trail.
function detailOf(f) {
  const d = { trail: (f.trail || []).map((v) => Number(v)) };
  if (f.kind === 'divergence') { d.fell = f.fell; d.rose = f.rose; d.why = f.why; }
  if (f.kind === 'squeeze') { d.revenue = f.revenue; d.cost = f.cost; d.why = f.why; }
  if (f.kind === 'stall') {
    d.component = f.component; d.stallDays = f.stallDays;
    d.stallSince = f.stallSince; d.frozenMtd = f.frozenMtd; d.storedValue = f.storedValue;
  }
  if (f.tier) d.tier = f.tier;
  if (f.good) d.good = f.good;
  return JSON.stringify(d);
}

function toRow(f, rank, insightText) {
  return {
    reportName: REPORT_NAME,
    report: f.report, kind: f.kind, severity: f.severity, rank, score: numOrNull(f.score),
    sourceReport: f.reportName || null, section: f.section || null,
    metricKey: f.metricKey || null, metricLabel: f.metricLabel || null,
    displayLabel: f.displayLabel || null, unit: f.unit || null,
    value: numOrNull(f.value), priorValue: numOrNull(f.priorValue), pctDelta: numOrNull(f.pctDelta),
    expectedLow: numOrNull(f.expectedLow), expectedHigh: numOrNull(f.expectedHigh),
    zScore: numOrNull(f.z), streakDays: f.streak ? Math.round(f.streak) : 0,
    streakMovePct: numOrNull(f.streakMovePct),
    windowPct: numOrNull(f.windowPct), windowPrior: numOrNull(f.windowPrior),
    windowRecent: numOrNull(f.windowRecent),
    suspectDataGap: !!f.suspectDataGap, provisional: !!f.provisional,
    insightText: insightText || null, detailJson: detailOf(f),
  };
}

// The header row carries the AI verdict, the focus line and the scan counts, so the renderer
// can draw the whole page from this one table.
function headerRow(res, ai) {
  const perReport = {};
  for (const rep of res.order) {
    perReport[rep] = { scanned: res.byReport[rep].scanned, flagged: res.byReport[rep].findings.length };
  }
  return {
    reportName: REPORT_NAME, report: 'all', kind: 'verdict', severity: 'info', rank: 0,
    score: null, sourceReport: null, section: null, metricKey: 'verdict',
    metricLabel: 'Verdict', displayLabel: ai.verdict || null, unit: null,
    value: res.stats.scanned, priorValue: null, pctDelta: null,
    expectedLow: null, expectedHigh: null, zScore: null, streakDays: 0, streakMovePct: null,
    windowPct: null, windowPrior: null, windowRecent: null,
    suspectDataGap: false, provisional: false,
    insightText: ai.focus || null,
    detailJson: JSON.stringify({ stats: res.stats, perReport, order: res.order }),
  };
}

async function runExceptionRollup(reportDate) {
  console.log(`exception summary — reportDate ${reportDate} (IST)${AI_ON ? '' : '  [AI off]'}`);
  await ensureTable();

  const res = await detectAnomalies(reportDate);
  const s = res.stats;
  console.log(`  scanned ${s.scanned} daily metrics · ${s.critical} critical · ${s.watch} watch · ` +
    `${s.good} good${s.suppressed ? ` · ${s.suppressed} suppressed by per-funnel cap` : ''}`);
  for (const rep of res.order) {
    const g = res.byReport[rep];
    if (!g.scanned) continue;
    console.log(`    ${g.label.padEnd(11)} ${String(g.findings.length).padStart(2)} flagged of ${g.scanned}`);
  }

  let ai = { verdict: null, focus: null, lines: {} };
  if (AI_ON && res.findings.length) {
    try {
      ai = await generateExceptionInsight(reportDate, res.findings, res.positives, s);
      if (ai.verdict) console.log(`  verdict: ${ai.verdict}`);
    } catch (e) {
      // Non-fatal by design — every number on the page is computed, so it renders without prose.
      console.error(`  AI prose skipped (page still renders): ${e.message || e}`);
    }
  }

  const rows = [headerRow(res, ai)];
  res.findings.forEach((f, i) => rows.push(toRow(f, i + 1, ai.lines[String(i + 1)])));
  res.positives.forEach((f, i) => rows.push(toRow(f, 1000 + i, null)));

  await replaceScope(TABLE, reportDate, REPORT_NAME, rows);
  console.log(`  wrote ${rows.length} row(s) to reporting.${TABLE}`);
  return { ...s, verdict: ai.verdict };
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try {
    await runExceptionRollup(reportDate);
  } catch (e) {
    console.error('FATAL:', e.stack || e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { runExceptionRollup, REPORT_NAME, TABLE };
