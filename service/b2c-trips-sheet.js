// Row-level B2C trip export -> one Google Sheet per month in a Drive folder.
//
//   npm run sheet:b2c-trips                              every month found in production.trips
//   B2C_TRIPS_DRY=true npm run sheet:b2c-trips           print the plan + row counts, write nothing
//   B2C_TRIPS_MONTHS=2026-04,2026-05 npm run sheet:b2c-trips   just those months
//
// One spreadsheet per month named "B2C Trips <YYYY-MM>", each with a single tab named <YYYY-MM>.
// One row per trip, 21 columns — see reports/sql/analysis/b2c_trips_monthly.sql, which owns every
// column definition and the caveats behind them, and BUSINESS_REPORT_LOGIC.md §28.
//
// Unlike service/b2c-sheet.js (one aggregated row per DAY, appended, never overwriting a cell),
// this is a bulk export: each run REWRITES its month's tab in full. That is what makes it
// re-runnable — the late-settling columns (a lead sold weeks after the trip, a second number
// exchange) are re-read from source every time instead of being patched in place.
//
// ⚠ Why one spreadsheet per month and not one file with month tabs: Google caps a spreadsheet at
// 10 million cells. All 501,742 trips x 21 columns is 10.5M and would not fit. Per month the
// largest is 2026-01 at 77,021 rows ~ 1.6M cells.
//
// ⚠ Auth: the target is a MY DRIVE folder, so the service account cannot create files in it at all
// (Google grants service accounts zero storage quota — see the note at the top of service/drive.js).
// driveClient() there resolves the OAuth-as-user credentials from .env, and its `drive` scope also
// authorises the Sheets API, so the same client covers both. Run `node service/drive-auth.js` once
// if DRIVE_OAUTH_REFRESH_TOKEN is missing.
//
// ⚠ Amounts are GROSS (GST-inclusive), matching the source tables. service/b2c-sheet.js divides the
// same figures by 1.18 — the two are meant to differ by exactly that factor.
//
// ⚠ Rows are a trip-CREATION cohort. The exchange and lead columns are as of the run, not as of the
// trip date, so re-running an old month can legitimately move those columns.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const {
  clients,
  scalar,
  openOrCreate,
  writeGrid,
  sheetUrl,
  MONEY_FMT,
  COUNT_FMT,
  DATETIME_FMT,
} = require("./sheet-export");

const FOLDER_ID = process.env.B2C_TRIPS_FOLDER_ID || "1mL-hlNvSRsTB_02Fx9fkrcWHCZm81H6-";
const DRY = process.env.B2C_TRIPS_DRY === "true";
const SQL_PATH = path.join(__dirname, "..", "reports", "sql", "analysis", "b2c_trips_monthly.sql");
const TITLE = (month) => `B2C Trips ${month}`;

// Column order = the SELECT order in b2c_trips_monthly.sql. `key` must match the query alias.
// `fmt` drives the number-format pass; `kind` drives the value conversion — see toCell() in
// service/sheet-export.js for why that matters under a RAW write.
const COLUMNS = [
  { key: "trip_id", header: "Trip ID", kind: "text" },
  { key: "customer_id", header: "Customer ID", kind: "text" },
  { key: "pickup_city", header: "Pickup City", kind: "text" },
  { key: "drop_city", header: "Drop City", kind: "text" },
  { key: "trip_created_at", header: "Trip Created At (IST)", kind: "datetime", fmt: DATETIME_FMT },
  { key: "quotations_sent", header: "Quotations Sent", kind: "num", fmt: COUNT_FMT },
  { key: "highest_quotation", header: "Highest Quotation", kind: "num", fmt: MONEY_FMT },
  { key: "lowest_quotation", header: "Lowest Quotation", kind: "num", fmt: MONEY_FMT },
  { key: "avg_quotation", header: "Avg Quotation", kind: "num", fmt: MONEY_FMT },
  { key: "total_calls", header: "Total Calls", kind: "num", fmt: COUNT_FMT },
  { key: "calls_connected", header: "Calls Connected", kind: "num", fmt: COUNT_FMT },
  { key: "calls_missed", header: "Calls Missed", kind: "num", fmt: COUNT_FMT },
  { key: "triggered_by_driver", header: "Triggered by Driver", kind: "num", fmt: COUNT_FMT },
  { key: "triggered_by_customer", header: "Triggered by Customer", kind: "num", fmt: COUNT_FMT },
  { key: "number_exchanged", header: "Number Exchanged", kind: "bool" },
  { key: "number_exchange_count", header: "Number Exchange Count", kind: "num", fmt: COUNT_FMT },
  { key: "number_exchange_at", header: "Number Exchange At (IST)", kind: "datetime", fmt: DATETIME_FMT },
  { key: "number_exchange_amount", header: "Number Exchange Amount (INR)", kind: "num", fmt: MONEY_FMT },
  { key: "sold_as_lead", header: "Sold As Lead", kind: "bool" },
  { key: "lead_amount", header: "Lead Amount (INR)", kind: "num", fmt: MONEY_FMT },
  { key: "lead_purchased_at", header: "Lead Purchased At (IST)", kind: "datetime", fmt: DATETIME_FMT },
];

// Row 1 carries the conventions, so a number in this sheet can never be read out of context.
const BANNER =
  "One row per B2C trip, bucketed on trip creation in IST. " +
  "Amounts are GROSS (GST-inclusive) — the daily B2C Report sheet shows the same figures pre-GST (/1.18). " +
  "Highest/Lowest/Avg Quotation come from reporting.TripQuotations, HAND-LOADED (npm run load:quotations) — nothing syncs it, so a BLANK quotation cell means 'not in the dump', NOT 'no quotations on this trip'. Coverage is 87% of all trips overall, 75-94% in every month from 2025-09 onward, but only 45% in 2025-08 and ~0% in 2026-08. " +
  "Quotations Sent is a different field — production.trips.quotationsAcceptedCount, quotations ACCEPTED — and is populated for every trip regardless of the dump. " +
  "Exchange and lead columns are as of the export run, not as of the trip date. " +
  "Cities are raw customer input and are not canonicalised (Delhi != New Delhi). " +
  "Lead columns are empty before 2026-08-11, when the lead panel launched.";

// Every IST month that has at least one trip, plus its row count — one cheap scan that doubles as
// the dry-run plan. Trips with no usable date at all are skipped: they cannot be filed to a month.
// `only` is the caller's month filter (service/weekly-sheets.js passes current + previous month);
// with none given it falls back to B2C_TRIPS_MONTHS, and with neither, every month is exported.
async function monthPlan(only = null) {
  const rows = await query(
    "SELECT FORMAT_DATE('%Y-%m', IFNULL(DATE(createdAtTimestamp, 'Asia/Kolkata'), createdAt)) AS month, " +
      "COUNT(*) AS trips " +
      "FROM `bwi-cabswalle.production.trips` " +
      "WHERE IFNULL(DATE(createdAtTimestamp, 'Asia/Kolkata'), createdAt) IS NOT NULL " +
      "GROUP BY month ORDER BY month"
  );
  const plan = rows.map((r) => ({ month: r.month, trips: Number(scalar(r.trips)) }));
  const want = (only || (process.env.B2C_TRIPS_MONTHS || "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);
  if (!want.length) return plan;
  const known = new Set(plan.map((p) => p.month));
  for (const m of want) if (!known.has(m)) console.warn(`  ! ${m} has no trips — skipped`);
  return plan.filter((p) => want.includes(p.month));
}

const monthBounds = (month) => {
  const from = `${month}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0); // last day of `month`
  return { from, to: d.toISOString().slice(0, 10) };
};

async function writeMonth(drive, sheets, month, expected) {
  const { from, to } = monthBounds(month);
  const rows = await query(fs.readFileSync(SQL_PATH, "utf8"), { from, to });
  if (rows.length !== expected)
    console.warn(`  ! ${month}: query returned ${rows.length} rows, plan said ${expected}`);

  const { id, sheetId, created } = await openOrCreate(drive, sheets, FOLDER_ID, TITLE(month), month);
  await writeGrid(sheets, id, sheetId, month, COLUMNS, rows, BANNER);

  const url = sheetUrl(id);
  console.log(`  ${month}  ${String(rows.length).padStart(6)} rows  ${created ? "created" : "updated"}  ${url}`);
  return { month, rows: rows.length, url, created };
}

async function syncB2cTripsSheets({ months = null } = {}) {
  const plan = await monthPlan(months);
  const total = plan.reduce((s, p) => s + p.trips, 0);
  console.log(`B2C trip export -> folder ${FOLDER_ID}`);
  console.log(`${plan.length} month(s), ${total.toLocaleString("en-IN")} trips, ${COLUMNS.length} columns`);

  if (DRY) {
    for (const p of plan)
      console.log(`  ${p.month}  ${String(p.trips).padStart(6)} rows  ~${((p.trips + 2) * COLUMNS.length).toLocaleString("en-IN")} cells  "${TITLE(p.month)}"`);
    console.log("dry run — nothing written");
    return { dry: true, months: plan };
  }

  const { drive, sheets } = clients();
  const results = [];
  for (const p of plan) results.push(await writeMonth(drive, sheets, p.month, p.trips));
  console.log(`done — ${results.length} sheet(s), ${results.reduce((s, r) => s + r.rows, 0).toLocaleString("en-IN")} rows`);
  return { months: results };
}

if (require.main === module) {
  syncB2cTripsSheets().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { syncB2cTripsSheets };
