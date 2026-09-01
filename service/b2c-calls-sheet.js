// Row-level B2C call export -> one Google Sheet per month in a Drive folder.
//
//   npm run sheet:b2c-calls                              every month found
//   B2C_CALLS_DRY=true npm run sheet:b2c-calls           print the plan + row counts, write nothing
//   B2C_CALLS_MONTHS=2026-05,2026-06 npm run sheet:b2c-calls   just those months
//
// One spreadsheet per month named "B2C Calls <YYYY-MM>", each with a single tab named <YYYY-MM>.
// One row per call: call id, trip id, driver id, customer id, call date, trip created date and the
// transcript. reports/sql/analysis/b2c_calls_monthly.sql owns every definition and caveat;
// BUSINESS_REPORT_LOGIC.md §32 documents them for humans.
//
// Each run REWRITES its month's tab in full, so it is safely re-runnable.
//
// ⚠ Months are bucketed on the TRIP'S creation date, not the call date — a June call on a May trip
// lands in the May sheet. Both dates are columns, so either view is available.
//
// ⚠ Calls with no resolvable trip are DROPPED (9,462 with no tripId + 1,137 whose tripId is missing
// from production.trips), so row counts do not tie to businessDataset.B2cCalls. That is intended.
//
// ⚠ A Google Sheets cell holds at most 50,000 characters and 8 transcripts exceed that (max 76,707),
// so those are truncated here with a visible marker. The SQL keeps the full value.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const { clients, scalar, openOrCreate, writeGrid, sheetUrl, DATE_FMT } = require("./sheet-export");

const FOLDER_ID = process.env.B2C_CALLS_FOLDER_ID || "186g_qIReMOdfB86m7DhpI_4__rYsqIwT";
const DRY = process.env.B2C_CALLS_DRY === "true";
const SQL_PATH = path.join(__dirname, "..", "reports", "sql", "analysis", "b2c_calls_monthly.sql");
const TITLE = (month) => `B2C Calls ${month}`;

// Google's hard per-cell limit. Truncating with a visible marker beats letting the API reject the
// whole 5,000-row chunk, and beats silently shipping a cell that is quietly incomplete.
const CELL_MAX = 50000;
const MARKER = " …[truncated]";

const COLUMNS = [
  { key: "call_id", header: "Call ID", kind: "text" },
  { key: "trip_id", header: "Trip ID", kind: "text" },
  { key: "driver_id", header: "Driver ID", kind: "text" },
  { key: "customer_id", header: "Customer ID", kind: "text" },
  { key: "call_date", header: "Call Date", kind: "date", fmt: DATE_FMT },
  { key: "trip_created_date", header: "Trip Created Date", kind: "date", fmt: DATE_FMT },
  { key: "transcript", header: "Transcript", kind: "text" },
];

const BANNER =
  "One row per B2C call, bucketed on the TRIP'S creation date — a June call on a May trip is in the May sheet. Call Date is when the call happened. " +
  "Sources: businessDataset.B2cCalls (call, driver, customer, transcript) joined via production.realTimeCall (the only callId -> tripId bridge) to production.trips (trip created date). " +
  "Calls with no resolvable trip are EXCLUDED — 9,462 carry no tripId and 1,137 point at a tripId absent from production.trips — so counts here do not tie to B2cCalls. " +
  "Transcript is the raw conversation text, mostly Hindi in Devanagari; a blank means the call has no transcript stored (22,675 of 403,335 overall). " +
  `Transcripts longer than ${CELL_MAX.toLocaleString("en-IN")} characters are truncated with "${MARKER.trim()}" because that is the Google Sheets cell limit.`;

// Every trip-creation month that has at least one exported call, plus its row count — one cheap scan
// that doubles as the dry-run plan.
// `only` is the caller's month filter (service/weekly-sheets.js passes current + previous month);
// with none given it falls back to B2C_CALLS_MONTHS, and with neither, every month is exported.
async function monthPlan(only = null) {
  const rows = await query(
    "WITH rtc AS (SELECT callId, ANY_VALUE(tripId) AS tripId FROM `bwi-cabswalle.production.realTimeCall` " +
      "WHERE tripId IS NOT NULL AND tripId != '' GROUP BY callId), " +
      "c AS (SELECT callId FROM `bwi-cabswalle.businessDataset.B2cCalls` " +
      "QUALIFY ROW_NUMBER() OVER (PARTITION BY callId ORDER BY createdAt) = 1) " +
      "SELECT FORMAT_DATE('%Y-%m', IFNULL(DATE(t.createdAtTimestamp,'Asia/Kolkata'), t.createdAt)) AS month, " +
      "COUNT(*) AS calls " +
      "FROM c JOIN rtc USING (callId) " +
      "JOIN `bwi-cabswalle.production.trips` t ON t.tripId = rtc.tripId " +
      "WHERE IFNULL(DATE(t.createdAtTimestamp,'Asia/Kolkata'), t.createdAt) IS NOT NULL " +
      "GROUP BY month ORDER BY month"
  );
  const plan = rows.map((r) => ({ month: r.month, calls: Number(scalar(r.calls)) }));
  const want = (only || (process.env.B2C_CALLS_MONTHS || "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (!want.length) return plan;
  const known = new Set(plan.map((p) => p.month));
  for (const m of want) if (!known.has(m)) console.warn(`  ! ${m} has no calls — skipped`);
  return plan.filter((p) => want.includes(p.month));
}

const monthBounds = (month) => {
  const from = `${month}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return { from, to: d.toISOString().slice(0, 10) };
};

async function writeMonth(drive, sheets, month, expected) {
  const { from, to } = monthBounds(month);
  const rows = await query(fs.readFileSync(SQL_PATH, "utf8"), { from, to });
  if (rows.length !== expected)
    console.warn(`  ! ${month}: query returned ${rows.length} rows, plan said ${expected}`);

  let truncated = 0;
  for (const r of rows) {
    const tx = r.transcript;
    if (typeof tx === "string" && tx.length > CELL_MAX) {
      r.transcript = tx.slice(0, CELL_MAX - MARKER.length) + MARKER;
      truncated++;
    }
  }

  const { id, sheetId, created } = await openOrCreate(drive, sheets, FOLDER_ID, TITLE(month), month);
  await writeGrid(sheets, id, sheetId, month, COLUMNS, rows, BANNER);

  const url = sheetUrl(id);
  console.log(
    `  ${month}  ${String(rows.length).padStart(6)} calls  ${created ? "created" : "updated"}` +
      `${truncated ? `  (${truncated} transcript${truncated > 1 ? "s" : ""} truncated)` : ""}  ${url}`
  );
  return { month, rows: rows.length, truncated, url, created };
}

async function syncB2cCallsSheets({ months = null } = {}) {
  const plan = await monthPlan(months);
  const total = plan.reduce((s, p) => s + p.calls, 0);
  console.log(`B2C call export -> folder ${FOLDER_ID}`);
  console.log(`${plan.length} month(s), ${total.toLocaleString("en-IN")} calls, ${COLUMNS.length} columns`);

  if (DRY) {
    for (const p of plan)
      console.log(`  ${p.month}  ${String(p.calls).padStart(6)} calls  "${TITLE(p.month)}"`);
    console.log("dry run — nothing written");
    return { dry: true, months: plan };
  }

  const { drive, sheets } = clients();
  const results = [];
  for (const p of plan) results.push(await writeMonth(drive, sheets, p.month, p.calls));
  const cut = results.reduce((s, r) => s + r.truncated, 0);
  console.log(
    `done — ${results.length} sheet(s), ${results.reduce((s, r) => s + r.rows, 0).toLocaleString("en-IN")} calls` +
      `${cut ? `, ${cut} transcript(s) truncated` : ""}`
  );
  return { months: results };
}

if (require.main === module) {
  syncB2cCallsSheets().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { syncB2cCallsSheets };
