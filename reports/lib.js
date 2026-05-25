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

// --- BigQuery ---

async function query(sql, params) {
  const [rows] = await bq.query({ query: sql, params, location: LOCATION });
  return rows;
}

// Day-over-day percent change; null when there's no usable baseline (e.g. a stock
// metric has no prior snapshot on launch day — that is normal, not an error).
function pctDelta(value, prior) {
  if (value == null || prior == null || prior === 0) return null;
  return ((value - prior) / prior) * 100;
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

module.exports = {
  bq, PROJECT_ID, LOCATION,
  istDateString, yesterdayIST, addDays,
  query, pctDelta, priorMetricValue, writeReportMetrics, writeReportTimeseries,
};
