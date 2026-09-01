// GCP daily cloud cost -> "Expenses sheet" tab "Tech exp", column "Google cloud", matched on the
// "Date_" column. The figure written is Net payable (= portal "Subtotal") = SUM(cost) + SUM(credits),
// bucketed in Pacific time so it matches the GCP billing console exactly. Calculation is intentionally
// unchanged from the ad-hoc reconciliation (see reconcile queries) — this file only pushes it to Sheets.
//
// Timing rule: yesterday's billing is not settled yet, so we only ever write up to DAY-BEFORE-YESTERDAY
// (today IST - 2). Self-healing: each run fills every still-empty "Google cloud" cell for dated rows in
// a lookback window up to day-before-yesterday, so a missed run backfills itself on the next one. It
// NEVER overwrites a non-empty cell (manual entries are preserved) and NEVER touches yesterday/today.
// Writes set the same #,##0.00 number format the column already uses, so output looks hand-entered.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { google } = require("googleapis");
const { query, yesterdayIST, addDays } = require("../reports/lib");

const SPREADSHEET_ID = process.env.GCP_SHEET_ID || "1gJKUkYWRIYCX_UM2u4uB3ff9zAStgEu2-RYRaei9NvM";
const TAB = process.env.GCP_SHEET_TAB || "Tech exp";
const DATE_HEADER = process.env.GCP_SHEET_DATE_HEADER || "Date_";
const COST_HEADER = process.env.GCP_SHEET_COST_HEADER || "Google cloud";
const LOOKBACK_DAYS = Number(process.env.GCP_SHEET_LOOKBACK_DAYS || 14); // how far back to auto-fill gaps
const BILLING_TABLE = "`bwi-cabswalle.expenses.gcp_billing_export_resource_v1_01DC54_81ADB0_BEFA8B`";
const TECH_EXP_TABLE = "`bwi-cabswalle.expenses.techExp`"; // native mirror of the sheet the report reads
const TZ = "America/Los_Angeles"; // GCP billing console buckets each day in Pacific time
const KEY_FILE = path.join(__dirname, "..", "partnersdb-service-account.json");
const NUMBER_FORMAT = { type: "NUMBER", pattern: "#,##0.00" }; // matches the existing column cells

// Net payable for one calendar day (Pacific) = SUM(cost) + SUM(credits). Matches the portal Subtotal.
// Returns null when the day has no billing rows at all (so we skip rather than write a 0 for missing data).
async function gcpNetCost(dateISO) {
  const rows = await query(
    "SELECT COUNT(*) AS n, " +
      "ROUND(SUM(cost) + IFNULL(SUM((SELECT SUM(c.amount) FROM UNNEST(credits) c)), 0), 2) AS net " +
      "FROM " + BILLING_TABLE + " " +
      "WHERE DATE(usage_start_time, @tz) = DATE(@d)",
    { tz: TZ, d: dateISO }
  );
  const r = rows[0] || {};
  if (!Number(r.n)) return null; // no data for this day yet
  const net = r.net == null ? 0 : Number(r.net);
  return Object.is(net, -0) ? 0 : net; // normalize -0 -> 0
}

function sheetsClient() {
  // Prefer the local key file (dev); fall back to ADC (the function's runtime service account) in prod —
  // same resolution order as reports/lib.js. Either identity must have edit access to the spreadsheet.
  const opts = { scopes: ["https://www.googleapis.com/auth/spreadsheets"] };
  if (fs.existsSync(KEY_FILE)) opts.keyFile = KEY_FILE;
  return google.sheets({ version: "v4", auth: new google.auth.GoogleAuth(opts) });
}

// "M/D/YYYY" (sheet locale) -> "YYYY-MM-DD"; null if not a plain date string.
function parseSheetDate(s) {
  if (s == null) return null;
  const m = String(s).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, mo, d, y] = m;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
// "YYYY-MM-DD" -> "M/D/YYYY" (no leading zeros, matching the existing rows) — used only when appending.
function toSheetDate(iso) {
  const [y, mo, d] = iso.split("-");
  return `${Number(mo)}/${Number(d)}/${y}`;
}
// 0-based column index -> A1 letter. Header columns here are A/B, well within A..Z.
function colLetter(i) {
  if (i > 25) throw new Error(`column index ${i} beyond Z is not supported`);
  return String.fromCharCode(65 + i);
}

// Header row + the tab's numeric sheetId (needed for cell-format writes) in one call.
async function readMeta(sheets) {
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: SPREADSHEET_ID,
    ranges: [`'${TAB}'!1:1`],
    fields: "sheets(properties(title,sheetId),data(rowData(values(formattedValue))))",
  });
  const sh = (meta.data.sheets || [])[0];
  if (!sh) throw new Error(`tab "${TAB}" not found`);
  const sheetId = sh.properties.sheetId;
  const headerVals = (((sh.data || [])[0] || {}).rowData || [])[0]?.values || [];
  const headers = headerVals.map((v) => (v && v.formattedValue) || "");
  const norm = (s) => String(s).trim().toLowerCase();
  const dateIdx = headers.findIndex((h) => norm(h) === norm(DATE_HEADER));
  const costIdx = headers.findIndex((h) => norm(h) === norm(COST_HEADER));
  if (dateIdx < 0) throw new Error(`"${DATE_HEADER}" column not found in tab "${TAB}"`);
  if (costIdx < 0) throw new Error(`"${COST_HEADER}" column not found in tab "${TAB}"`);
  return { sheetId, dateIdx, costIdx };
}

// One updateCells request that sets both the numeric value and the #,##0.00 format for a single cell.
function setCellReq(sheetId, rowNum, colIdx, value) {
  return {
    updateCells: {
      start: { sheetId, rowIndex: rowNum - 1, columnIndex: colIdx },
      rows: [{ values: [{ userEnteredValue: { numberValue: value }, userEnteredFormat: { numberFormat: NUMBER_FORMAT } }] }],
      fields: "userEnteredValue,userEnteredFormat.numberFormat",
    },
  };
}

// Fill every empty COST cell for dated rows in [dbY - LOOKBACK_DAYS + 1 .. dbY]. dbY = day-before-yesterday.
async function syncGcpCostToSheet() {
  const sheets = sheetsClient();
  const dbY = addDays(yesterdayIST(), -1); // today(IST) - 2
  const floor = addDays(dbY, -(LOOKBACK_DAYS - 1));
  const { sheetId, dateIdx, costIdx } = await readMeta(sheets);
  const lastLetter = colLetter(costIdx);

  // Read Date_(A) .. cost column in one shot; row array indexes align with column indexes (A = 0).
  const resp = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: `'${TAB}'!A2:${lastLetter}` });
  const rows = resp.data.values || [];

  const requests = [];
  const written = [];
  let dbYFound = false;
  for (let i = 0; i < rows.length; i++) {
    const iso = parseSheetDate(rows[i] && rows[i][dateIdx]);
    if (!iso) continue;
    if (iso === dbY) dbYFound = true;
    if (iso < floor || iso > dbY) continue; // window is [floor .. day-before-yesterday]
    const cell = rows[i][costIdx];
    if (cell != null && String(cell).trim() !== "") continue; // preserve existing / manual values
    const net = await gcpNetCost(iso);
    if (net == null) { console.log(`[gcp-sheet] ${iso}: no billing rows yet — skip`); continue; }
    requests.push(setCellReq(sheetId, i + 2, costIdx, net));
    written.push({ date: iso, value: net, row: i + 2 });
  }

  // Fallback: day-before-yesterday has no dated row at all (ran past the pre-filled dates) -> append it.
  if (!dbYFound) {
    const net = await gcpNetCost(dbY);
    if (net != null) {
      const values = Array.from({ length: costIdx + 1 }, () => ({}));
      values[dateIdx] = { userEnteredValue: { stringValue: toSheetDate(dbY) } };
      values[costIdx] = { userEnteredValue: { numberValue: net }, userEnteredFormat: { numberFormat: NUMBER_FORMAT } };
      requests.push({ appendCells: { sheetId, rows: [{ values }], fields: "userEnteredValue,userEnteredFormat.numberFormat" } });
      written.push({ date: dbY, value: net, row: "appended" });
    }
  }

  if (requests.length) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SPREADSHEET_ID, requestBody: { requests } });
    written.forEach((w) => console.log(`[gcp-sheet] ${w.date}: set ${COST_HEADER} ${w.row === "appended" ? "(appended)" : "row " + w.row} = ${w.value}`));
  } else {
    console.log(`[gcp-sheet] up to ${dbY}: nothing to fill (all cells present)`);
  }
  return { dayBeforeYesterday: dbY, written };
}

// CLI helper: fill an explicit inclusive date range (empty cells only; existing rows only, no append).
async function backfillRange(fromISO, toISO) {
  const sheets = sheetsClient();
  const { sheetId, dateIdx, costIdx } = await readMeta(sheets);
  const lastLetter = colLetter(costIdx);
  const resp = await sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range: `'${TAB}'!A2:${lastLetter}` });
  const rows = resp.data.values || [];
  const byDate = new Map();
  rows.forEach((r, i) => { const iso = parseSheetDate(r && r[dateIdx]); if (iso) byDate.set(iso, { row: i + 2, cost: r[costIdx] }); });
  const requests = [];
  const written = [];
  for (let d = fromISO; d <= toISO; d = addDays(d, 1)) {
    const hit = byDate.get(d);
    if (!hit) { console.log(`[gcp-sheet] ${d}: no dated row — skip (range mode does not append)`); continue; }
    if (hit.cost != null && String(hit.cost).trim() !== "") { console.log(`[gcp-sheet] ${d}: already = "${hit.cost}" — skip`); continue; }
    const net = await gcpNetCost(d);
    if (net == null) { console.log(`[gcp-sheet] ${d}: no billing rows yet — skip`); continue; }
    requests.push(setCellReq(sheetId, hit.row, costIdx, net));
    written.push({ date: d, value: net, row: hit.row });
  }
  if (requests.length) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SPREADSHEET_ID, requestBody: { requests } });
    written.forEach((w) => console.log(`[gcp-sheet] ${w.date}: set ${COST_HEADER} row ${w.row} = ${w.value}`));
  }
  return { written };
}

// Mirror the same net-cost figures straight into the native expenses.techExp table — the store the
// daily report actually reads — so it never lags behind the sheet or the once-a-day sheet->techExp
// rebuild. Same window and policy as the sheet sync: fill dated rows in [dbY - LOOKBACK + 1 .. dbY]
// (dbY = day-before-yesterday) whose Google_cloud is still empty; NEVER overwrite an existing value
// (manual entries / an already-rebuilt cell are preserved); NEVER touch yesterday/today (unsettled).
// techExp is CREATE OR REPLACE'd from the sheet daily, so writing the identical net figure here keeps
// both stores consistent — the next rebuild re-affirms the same value. That only holds because of the
// nightly ordering, which is load-bearing:
//   04:00 IST  this MERGE puts the settled GCP cost into techExp
//   04:01-04:09  reports build, all reading the same techExp
//   ~04:10 IST syncGcpCostToSheet() (function.js) writes the SAME figures into the "Tech exp" sheet
//   05:00 IST  "Nightly Sync - Tech Exp" rebuilds techExp from that sheet -> re-affirms, wipes nothing
// The rebuild used to run at 04:06 IST — between step 2 and step 3 — so it dropped the newest day's
// value (not yet in the sheet) mid-run, and reports built after it disagreed with reports built
// before. See the SCHEDULING INVARIANT note in reports/run.js. The billing net formula is the exact
// one gcpNetCost() uses (SUM(cost)+SUM(credits), Pacific-day). Called at the start of the daily
// rollup (reports/run.js) so the report reads a fresh techExp regardless of the sheet's timing.
async function syncGcpCostToTechExp() {
  const dbY = addDays(yesterdayIST(), -1); // today(IST) - 2
  const floor = addDays(dbY, -(LOOKBACK_DAYS - 1));
  await query(
    "MERGE " + TECH_EXP_TABLE + " T " +
      "USING ( " +
      "  SELECT DATE(usage_start_time, @tz) AS d, " +
      "    ROUND(SUM(cost) + IFNULL(SUM((SELECT SUM(c.amount) FROM UNNEST(credits) c)), 0), 2) AS net " +
      "  FROM " + BILLING_TABLE + " " +
      "  WHERE DATE(usage_start_time, @tz) BETWEEN DATE(@floor) AND DATE(@dbY) " +
      "  GROUP BY d " +
      ") S " +
      "ON T.Date_ = S.d " +
      "WHEN MATCHED AND T.Google_cloud IS NULL THEN UPDATE SET Google_cloud = S.net",
    { tz: TZ, floor, dbY }
  );
  return { dayBeforeYesterday: dbY, floor };
}

module.exports = { syncGcpCostToSheet, syncGcpCostToTechExp, backfillRange, gcpNetCost };

if (require.main === module) {
  (async () => {
    const from = process.env.GCP_SHEET_FROM;
    const to = process.env.GCP_SHEET_TO;
    const res = from && to ? await backfillRange(from, to) : await syncGcpCostToSheet();
    console.log("[gcp-sheet] done:", JSON.stringify(res));
  })().catch((e) => { console.error("[gcp-sheet] FAILED:", e.stack || e.message || e); process.exit(1); });
}
