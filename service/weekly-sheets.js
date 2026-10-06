// Weekly refresh of every bulk Google Sheet export — the Monday morning job.
//
//   npm run sheet:weekly                       refresh all eight exports
//   WEEKLY_SHEETS_DRY=true npm run sheet:weekly    print the plan + row counts, write nothing
//   WEEKLY_SHEETS_ONLY=leads,b2b_routes npm run sheet:weekly    run a subset (debugging / retry)
//
// Fired in production by the `weekly-sheets-trigger` Cloud Scheduler job (Mon 05:30 IST) against
// POST /?type=sheets-weekly on the daily-report function. Deliberately a SEPARATE job from the
// 04:00 daily report: these exports take minutes and share nothing with the report, so a Sheets or
// Drive failure here must never delay the PDF executives wait on, and vice versa.
//
// ⚠ SCOPE — the three per-month exports refresh the CURRENT and PREVIOUS IST month only, not all
// history. Every month of B2C trips and calls is ~500k + ~400k rows, which would blow the
// function's 1500s timeout and burn the Sheets write quota for no benefit: a trip from March is
// settled and cannot change. Two months is what actually moves — the current month is still
// filling, and the previous month's last days are still collecting late-settling columns (a lead
// sold weeks after the trip, a second number exchange). Crossing a month boundary therefore also
// CREATES the new month's spreadsheet automatically on the first Monday of the month.
// To rebuild an older month, run it by hand: B2C_TRIPS_MONTHS=2026-03 npm run sheet:b2c-trips
//
// ⚠ The other five exports are single-file and are rewritten IN FULL every run — they are
// snapshots of current state (routes, driver preferences, the lead panel, the customer list), not
// append-only history, so a partial refresh would be meaningless.
//
// ⚠ `gst` scopes ITSELF and takes no month argument. It rebuilds the whole financial year to date
// every run — 1 April to yesterday IST — so a new month appears as a new row on the first Monday
// inside it, and the current month's row is rewritten each week as the month fills. Consequence, by
// design: its last row is always month-to-date, never final. A settled month never changes, so the
// full-FY rebuild is cheap (two aggregate queries, a few seconds) and keeps the numbers immune to a
// missed week. Filing from it means reading a month whose successor has already started.
//
// ⚠ Every export is isolated in its own try/catch. One failing export must not cost the others
// their weekly refresh; failures are collected and reported, and the caller decides what to do.
// A non-empty `failed` list in the result is the signal that something needs looking at.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });

const DRY = process.env.WEEKLY_SHEETS_DRY === "true";

// ⚠ MUST run BEFORE the requires below. Each child export freezes its own dry-run flag into a
// module-level const at load time, so setting these after requiring it would be read too late and
// a "dry" weekly run would happily write to seven live spreadsheet sets.
if (DRY) {
  process.env.LEADS_DRY = "true";
  process.env.B2C_TRIPS_DRY = "true";
  process.env.B2C_CALLS_DRY = "true";
  process.env.B2B_ROUTES_DRY = "true";
  process.env.DRIVER_ROUTES_DRY = "true";
  process.env.SUVIDHA_DRIVE_DRY = "true";
  process.env.CUSTOMER_DATA_DRY = "true";
  process.env.GST_DRY = "true";
  process.env.SUBSCRIPTION_USAGE_DRY = "true";
}

const { istDateString } = require("../reports/lib");
const { syncB2cTripsSheets } = require("./b2c-trips-sheet");
const { syncB2cCallsSheets } = require("./b2c-calls-sheet");
const { syncB2bRoutesSheet } = require("./b2b-routes-sheet");
const { syncDriverRoutesSheet } = require("./driver-routes-sheet");
const { syncLeadSheets } = require("./lead-purchase-sheet");
const { refreshSuvidhaDrive } = require("./suvidha-drive-export");
const { syncCustomerDataSheet } = require("./customer-data-sheet");
const { syncGstSheets } = require("./gst-drive-export");
const { syncSubscriptionUsageSheets } = require("./subscription-usage-sheet");

// The current IST month and the one before it, as 'YYYY-MM'. Derived from the IST day rather than
// UTC: between 18:30 and 24:00 UTC on the last of a month, UTC is still in the old month while IST
// has already rolled over, and the job would refresh the wrong pair.
function recentMonths(today = istDateString()) {
  const [y, m] = today.split("-").map(Number);
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  return [prev, `${y}-${String(m).padStart(2, "0")}`];
}

// Order matters only for the log: cheapest and most-watched first, the 137k-row driver export last.
// `key` is what WEEKLY_SHEETS_ONLY filters on and what keys the JSON result.
const EXPORTS = [
  { key: "leads", label: "Lead purchases + vendors", run: () => syncLeadSheets() },
  { key: "b2c_trips", label: "B2C trips (2 months)", run: (months) => syncB2cTripsSheets({ months }) },
  { key: "b2c_calls", label: "B2C calls (2 months)", run: (months) => syncB2cCallsSheets({ months }) },
  { key: "b2b_routes", label: "B2B calls by route", run: () => syncB2bRoutesSheet() },
  { key: "subscription_usage", label: "Subscription usage by driver + cycle", run: () => syncSubscriptionUsageSheets() },
  // Self-scoping: rebuilds the whole FY to yesterday IST, so it takes no month argument. Two
  // aggregate queries over ~84k source rows — the cheapest export here, hence its place near the
  // front. See BUSINESS_REPORT_LOGIC.md §39.
  { key: "gst", label: "GST summary + working papers (FY to date)", run: () => syncGstSheets() },
  // Per-month like b2c_*, so it takes `want` — [prev, current]. Moved here from the 04:00 daily job
  // on 2026-09-07: aggregate month files with no same-day consumer, and the daily run was at 1341s
  // of 1500s with this export near the end of the chain. SUVIDHA_LOGIC.md §11.
  { key: "suvidha_drive", label: "Suvidha per-service sheets (2 months)", run: (months) => refreshSuvidhaDrive(months) },
  // Takes no month argument: a full snapshot of every customer ever, cut at yesterday IST. ~324k
  // rows in one file (~2.6M cells, well inside the 10M cap), so it needs no month splitting.
  { key: "customer_data", label: "Customer data + UTM attribution", run: () => syncCustomerDataSheet() },
  { key: "driver_routes", label: "Driver routes top 5", run: () => syncDriverRoutesSheet() },
];

async function runWeeklySheets({ months = null, only = null } = {}) {
  const want = months || recentMonths();
  const filter = (only || (process.env.WEEKLY_SHEETS_ONLY || "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);
  const todo = filter.length ? EXPORTS.filter((e) => filter.includes(e.key)) : EXPORTS;
  for (const k of filter)
    if (!EXPORTS.some((e) => e.key === k))
      console.warn(`! unknown export "${k}" — valid keys: ${EXPORTS.map((e) => e.key).join(", ")}`);

  console.log("=".repeat(78));
  console.log(`WEEKLY SHEET REFRESH — ${istDateString()} IST${DRY ? "  (DRY RUN)" : ""}`);
  console.log(`per-month exports scoped to ${want.join(" + ")}; ${todo.length} export(s) to run`);
  console.log("=".repeat(78));

  const t0 = Date.now();
  const results = {};
  const durations = {};
  const failed = [];

  for (const e of todo) {
    console.log(`\n--- ${e.label} (${e.key}) ---`);
    const t = Date.now();
    try {
      // Under WEEKLY_SHEETS_DRY every child is already in its own dry mode (set above, before the
      // requires), so the call still runs and still prints its plan and row counts — it just does
      // not write. That is the point: a dry run must exercise the real queries.
      results[e.key] = await e.run(want);
    } catch (err) {
      console.error(`! ${e.key} FAILED (non-fatal):`, err.stack || err.message || err);
      results[e.key] = { error: String(err.message || err) };
      failed.push(e.key);
    }
    durations[e.key] = Date.now() - t;
    console.log(`--- ${e.key} done in ${(durations[e.key] / 1000).toFixed(1)}s ---`);
  }

  const totalMs = Date.now() - t0;
  console.log("\n" + "=".repeat(78));
  console.log(`WEEKLY SHEET REFRESH done in ${(totalMs / 1000).toFixed(1)}s`);
  for (const e of todo)
    console.log(
      `  ${e.key.padEnd(15)} ${String((durations[e.key] / 1000).toFixed(1)).padStart(7)}s  ${
        failed.includes(e.key) ? "FAILED" : "ok"
      }`
    );
  if (failed.length) console.log(`  ${failed.length} export(s) FAILED: ${failed.join(", ")}`);
  console.log("=".repeat(78));

  return { months: want, ran: todo.map((e) => e.key), failed, totalMs, durations, results };
}

if (require.main === module) {
  // Exit non-zero if any export failed, so a manual re-run or a CI wrapper can tell.
  runWeeklySheets()
    .then((r) => process.exit(r.failed.length ? 1 : 0))
    .catch((e) => {
      console.error("FATAL:", e.stack || e.message || e);
      process.exit(1);
    });
}

module.exports = { runWeeklySheets, recentMonths };
