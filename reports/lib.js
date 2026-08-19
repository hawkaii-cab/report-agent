// Shared helpers for the report-agent rollup.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BigQuery } = require('@google-cloud/bigquery');

const PROJECT_ID = 'bwi-cabswalle';
const LOCATION = 'US';
const KEY_FILE = path.join(__dirname, '..', 'partnersdb-service-account.json');

const bqOpts = { projectId: PROJECT_ID };
if (fs.existsSync(KEY_FILE)) bqOpts.keyFilename = KEY_FILE;
const bq = new BigQuery(bqOpts);

// --- IST date helpers (the report's calendar day is Asia/Kolkata) ---

// 'YYYY-MM-DD' for the IST day containing instant `d`.
function istDateString(d = new Date()) {
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

// Yesterday's IST date — the default report day.
function yesterdayIST() {
  return istDateString(new Date(Date.now() - 24 * 3600 * 1000));
}

// Shift a 'YYYY-MM-DD' string by n days.
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// --- ISO week helpers (Mon–Sun), for the weekly report ---
// Aligned with BigQuery DATE_TRUNC(d, WEEK(MONDAY)): the week starts Monday and
// Sunday is that week's last day.

function addWeeks(dateStr, n) {
  return addDays(dateStr, 7 * n);
}

// Monday of the ISO week containing dateStr.
function weekStartMonday(dateStr) {
  const dow = new Date(dateStr + 'T00:00:00Z').getUTCDay(); // Sun=0..Sat=6
  return addDays(dateStr, dow === 0 ? -6 : -(dow - 1));
}

// The most recent Sunday <= reportDate — i.e. the end of the latest COMPLETE ISO week.
function lastCompleteWeekEnd(reportDate) {
  const dow = new Date(reportDate + 'T00:00:00Z').getUTCDay();
  return dow === 0 ? reportDate : addDays(weekStartMonday(reportDate), -1);
}

// n {weekStart(Mon), weekEnd(Sun)} buckets ending at reportWeekEnd, oldest -> newest.
function weekBuckets(reportWeekEnd, n = 7) {
  const out = [];
  for (let k = n - 1; k >= 0; k--) {
    const weekEnd = addDays(reportWeekEnd, -7 * k);
    out.push({ weekStart: addDays(weekEnd, -6), weekEnd });
  }
  return out;
}

// Axis label for a week (the bar is keyed by its Monday): show the week-ENDING Sunday,
// e.g. Monday 2026-05-18 -> '24 May'. A completed-week report reads as "week ending <Sun>",
// which is unambiguous, unlike a lone Monday date that looks like a single day.
function formatWeekLabel(mondayStr) {
  const sunday = addDays(mondayStr, 6);
  return new Date(sunday + 'T00:00:00Z').toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', timeZone: 'UTC',
  });
}

// Cover subtitle for a week: 'Week of 18–24 May 2026'.
function formatWeekRange(weekStart, weekEnd) {
  const s = new Date(weekStart + 'T00:00:00Z');
  const e = new Date(weekEnd + 'T00:00:00Z');
  const sameMonth = s.getUTCMonth() === e.getUTCMonth() && s.getUTCFullYear() === e.getUTCFullYear();
  const opt = { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' };
  const startTxt = sameMonth
    ? String(s.getUTCDate())
    : s.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `Week of ${startTxt}–${e.toLocaleDateString('en-GB', opt)}`;
}

// --- Calendar-month helpers (1st→month-end is to monthly what Mon→Sun is to weekly) ---
// Aligned with BigQuery DATE_TRUNC(d, MONTH). Pure UTC-string math, same as day/week helpers.

// Shift a 'YYYY-MM-DD' by n calendar months.
function addMonths(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}

// First day ('YYYY-MM-01') of the month containing dateStr.
function monthStart(dateStr) {
  return dateStr.slice(0, 8) + '01';
}

// Last day of the latest COMPLETE calendar month <= reportDate. The current month counts
// as incomplete until we cross into the next, so this is the last day of the month *before*
// reportDate's month (2026-06-01 or 2026-06-15 -> 2026-05-31).
function lastCompleteMonthEnd(reportDate) {
  return addDays(monthStart(reportDate), -1);
}

// n {monthStart(1st), monthEnd(last day)} buckets ending at reportMonthEnd, oldest -> newest.
function monthBuckets(reportMonthEnd, n = 7) {
  const lastStart = monthStart(reportMonthEnd);
  const out = [];
  for (let k = n - 1; k >= 0; k--) {
    const mStart = addMonths(lastStart, -k);
    const mEnd = addDays(addMonths(mStart, 1), -1);
    out.push({ monthStart: mStart, monthEnd: mEnd });
  }
  return out;
}

// Axis label for a month (point keyed by its 1st): short month, e.g. '2026-05-01' -> 'May'.
// Uniform width (no year suffix) so every month label fits and shows on the mini-chart.
function formatMonthLabel(monthStartStr) {
  return new Date(monthStartStr + 'T00:00:00Z')
    .toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
}

// Cover/subtitle label for a month: 'May 2026'.
function formatMonthRange(monthStartStr) {
  return new Date(monthStartStr + 'T00:00:00Z')
    .toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

// --- BigQuery ---

async function query(sql, params) {
  if (!sql) {
    console.error("UNDEFINED SQL DETECTED!", new Error().stack);
  }
  // console.log("EXECUTING QUERY:\n", sql);
  const [rows] = await bq.query({ query: sql, params, location: LOCATION });
  return rows;
}

// Day-over-day percent change; null when there's no usable baseline (e.g. a stock
// metric has no prior snapshot on launch day — that is normal, not an error).
//
// Divides by ABS(prior) so the sign always tracks the direction of movement. With a
// negative baseline (profit is the metric that legitimately goes negative), dividing by
// the raw prior flips it: a loss shrinking from -17351 to -14760 is a 2591 improvement
// but reported as -14.9%, reading as a further decline. ABS keeps that +14.9%.
// For non-negative metrics ABS(prior) === prior, so nothing else changes.
function pctDelta(value, prior) {
  if (value == null || prior == null || prior === 0) return null;
  return ((value - prior) / Math.abs(prior)) * 100;
}

// Yesterday's stored value for a metric — used as priorValue for stock metrics that
// cannot be recomputed from source history. Returns null when there's no prior row.
async function priorMetricValue(reportName, metricKey, reportDate) {
  const rows = await query(
    'SELECT value FROM `bwi-cabswalle.reporting.ReportMetrics` ' +
    'WHERE reportName = @r AND metricKey = @k ' +
    'AND reportDate = DATE_SUB(DATE(@d), INTERVAL 1 DAY) LIMIT 1',
    { r: reportName, k: metricKey, d: reportDate }
  );
  return rows.length && rows[0].value != null ? Number(rows[0].value) : null;
}

// Replace every row for one (reportDate, reportName) scope in a reporting.* table.
// DELETE + load job — idempotent even on rapid re-runs (load jobs commit immediately,
// so there is no streaming-buffer window a re-run could miss). `reportDate` and
// `generatedAt` are stamped onto every row here so report modules don't repeat it.
async function replaceScope(tableId, reportDate, reportName, rows) {
  await query(
    'DELETE FROM `bwi-cabswalle.reporting.' + tableId + '` ' +
    'WHERE reportDate = DATE(@d) AND reportName = @r',
    { d: reportDate, r: reportName }
  );
  if (!rows.length) return;
  const generatedAt = new Date().toISOString();
  const stamped = rows.map((r) => ({ ...r, reportDate, generatedAt }));
  const tmp = path.join(os.tmpdir(), `${tableId}-${reportName}-${Date.now()}.ndjson`);
  fs.writeFileSync(tmp, stamped.map((r) => JSON.stringify(r)).join('\n') + '\n');
  try {
    const [job] = await bq.dataset('reporting').table(tableId).load(tmp, {
      sourceFormat: 'NEWLINE_DELIMITED_JSON',
      writeDisposition: 'WRITE_APPEND',
      location: LOCATION,
    });
    const errs = job.status && job.status.errors;
    if (errs && errs.length) {
      throw new Error(tableId + ' load failed: ' + JSON.stringify(errs));
    }
  } finally {
    fs.unlinkSync(tmp);
  }
}

const writeReportMetrics = (reportDate, reportName, rows) =>
  replaceScope('ReportMetrics', reportDate, reportName, rows);
const writeReportTimeseries = (reportDate, reportName, rows) =>
  replaceScope('ReportTimeseries', reportDate, reportName, rows);
const writeReportMetricsWeekly = (reportDate, reportName, rows) =>
  replaceScope('ReportMetricsWeekly', reportDate, reportName, rows);
const writeReportTimeseriesWeekly = (reportDate, reportName, rows) =>
  replaceScope('ReportTimeseriesWeekly', reportDate, reportName, rows);
const writeReportMetricsMonthly = (reportDate, reportName, rows) =>
  replaceScope('ReportMetricsMonthly', reportDate, reportName, rows);
const writeReportTimeseriesMonthly = (reportDate, reportName, rows) =>
  replaceScope('ReportTimeseriesMonthly', reportDate, reportName, rows);

module.exports = {
  bq, PROJECT_ID, LOCATION,
  istDateString, yesterdayIST, addDays,
  addWeeks, weekStartMonday, lastCompleteWeekEnd, weekBuckets, formatWeekLabel, formatWeekRange,
  addMonths, monthStart, lastCompleteMonthEnd, monthBuckets, formatMonthLabel, formatMonthRange,
  query, pctDelta, priorMetricValue,
  // Exported for reporting.* tables outside the Metrics/Timeseries pair — the exception
  // summary writes its own table (reports/run-exception.js) and needs the same
  // DELETE-then-load-job scoping so re-runs stay idempotent.
  replaceScope,
  writeReportMetrics, writeReportTimeseries,
  writeReportMetricsWeekly, writeReportTimeseriesWeekly,
  writeReportMetricsMonthly, writeReportTimeseriesMonthly,
};
