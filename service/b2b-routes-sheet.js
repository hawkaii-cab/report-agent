// B2B calls aggregated by lead route -> a single Google Sheet in a Drive folder.
//
//   npm run sheet:b2b-routes                     build / refresh the sheet
//   B2B_ROUTES_DRY=true npm run sheet:b2b-routes print the plan + coverage, write nothing
//   B2B_ROUTES_MIN_CALLS=5 npm run sheet:b2b-routes  only routes with >= 5 calls
//
// One spreadsheet "B2B Calls by Route", one tab "Routes", one row per DIRECTIONAL route
// (Delhi -> Jaipur and Jaipur -> Delhi are separate rows), sorted by call volume.
// reports/sql/analysis/b2b_calls_by_route.sql owns every column definition and caveat;
// BUSINESS_REPORT_LOGIC.md §29 documents them for humans.
//
// Re-runnable: each run rewrites the tab in full from source and reuses the existing spreadsheet by
// name, so the URL stays stable.
//
// ⚠ No connected / missed / triggered split exists for B2B calls — businessDataset.B2bCalls records
// only that a call happened (createdAt, leadId, senderId, receiverId). Every call-status column in
// the warehouse belongs to B2C trips or to a retired per-driver-per-day table, and none is keyed on
// a leadId. See the header of the .sql for the full scan. `Calls` is the total, unsplit.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const { clients, scalar, openOrCreate, writeGrid, sheetUrl, COUNT_FMT } = require("./sheet-export");

const FOLDER_ID = process.env.B2B_ROUTES_FOLDER_ID || "1LYoRNl0xVpfNX8L5YoUBHcMi-FLRxkbY";
const DRY = process.env.B2B_ROUTES_DRY === "true";
const MIN_CALLS = Number(process.env.B2B_ROUTES_MIN_CALLS || 0);
const SQL_PATH = path.join(__dirname, "..", "reports", "sql", "analysis", "b2b_calls_by_route.sql");
const TITLE = "B2B Calls by Route";
const TAB = "Routes";

// `key` matches the SELECT aliases in b2b_calls_by_route.sql; `kind` drives the cell typing — see
// toCell() in service/sheet-export.js for why that matters under a RAW write.
// Two columns only, by request: the route and its raw call count.
const COLUMNS = [
  { key: "route", header: "Route", kind: "text" },
  { key: "calls", header: "Calls", kind: "num", fmt: COUNT_FMT },
];

// Coverage is measured every run rather than hard-coded, so the banner can never drift from what the
// sheet actually contains — the unmatched share is a real limitation and must stay visible.
const COVERAGE_SQL = `
SELECT
  COUNT(*)                                          AS total_calls,
  -- The two exclusion causes are counted separately because they mean very different things: a call
  -- with no leadId could NEVER be attributed to a route, while a missing Leads row is a data gap.
  COUNTIF(c.leadId IS NULL OR c.leadId = '')        AS no_lead_id,
  COUNTIF(c.leadId IS NOT NULL AND c.leadId != ''
          AND l.leadId IS NULL)                     AS lead_not_found,
  COUNTIF(l.leadId IS NOT NULL)                     AS matched_calls,
  MIN(DATETIME(c.createdAt, 'Asia/Kolkata'))        AS first_call,
  MAX(DATETIME(c.createdAt, 'Asia/Kolkata'))        AS last_call
FROM \`bwi-cabswalle.businessDataset.B2bCalls\` c
LEFT JOIN (SELECT DISTINCT leadId FROM \`bwi-cabswalle.businessDataset.Leads\`) l
  ON l.leadId = c.leadId`;

const banner = (cov, routes, shown) => {
  const total = Number(scalar(cov.total_calls));
  const matched = Number(scalar(cov.matched_calls));
  const noLead = Number(scalar(cov.no_lead_id));
  const notFound = Number(scalar(cov.lead_not_found));
  const pct = ((matched / total) * 100).toFixed(1);
  return (
    `One row per DIRECTIONAL lead route — "Delhi -> Jaipur" and "Jaipur -> Delhi" are separate rows and are never summed. ` +
    `Calls come from businessDataset.B2bCalls joined to businessDataset.Leads on leadId. ` +
    `"Calls" is a straight COUNT of call rows on the route — NOT distinct leads and NOT distinct drivers, so a driver ringing the same lead five times counts five. ` +
    `NO connected/missed/triggered split exists for B2B calls: the warehouse records only that a call happened, so "Calls" is the unsplit total. ` +
    `Coverage: ${matched.toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")} calls (${pct}%) have a resolvable route; ` +
    `the other ${(total - matched).toLocaleString("en-IN")} are excluded — ${noLead.toLocaleString("en-IN")} carry NO leadId at all, so no route could ever be attributed to them, and ${notFound.toLocaleString("en-IN")} reference a leadId absent from the Leads table. ` +
    `Calls span ${scalar(cov.first_call)} to ${scalar(cov.last_call)} IST. ` +
    `City names are raw user input and are NOT canonicalised (Delhi != New Delhi). ` +
    `${routes.toLocaleString("en-IN")} routes total${shown < routes ? `, ${shown.toLocaleString("en-IN")} shown at >= ${MIN_CALLS} calls` : ""}.`
  );
};

async function syncB2bRoutesSheet() {
  const [cov] = await query(COVERAGE_SQL);
  const all = await query(fs.readFileSync(SQL_PATH, "utf8"));
  const rows = MIN_CALLS > 0 ? all.filter((r) => Number(scalar(r.calls)) >= MIN_CALLS) : all;

  const total = Number(scalar(cov.total_calls));
  const matched = Number(scalar(cov.matched_calls));
  const routed = all.reduce((s, r) => s + Number(scalar(r.calls)), 0);
  console.log(`B2B routes export -> folder ${FOLDER_ID}`);
  console.log(`  calls total     ${total.toLocaleString("en-IN")}`);
  console.log(`  lead matched    ${matched.toLocaleString("en-IN")}  (${((matched / total) * 100).toFixed(1)}%)`);
  console.log(`  route resolved  ${routed.toLocaleString("en-IN")}  (${((routed / total) * 100).toFixed(1)}%)`);
  console.log(`  distinct routes ${all.length.toLocaleString("en-IN")}${MIN_CALLS > 0 ? `, ${rows.length.toLocaleString("en-IN")} at >= ${MIN_CALLS} calls` : ""}`);
  console.log(`  span            ${scalar(cov.first_call)} .. ${scalar(cov.last_call)} IST`);
  console.log("  top 10:");
  for (const r of rows.slice(0, 10))
    console.log(`    ${String(scalar(r.calls)).padStart(7)} calls  ${scalar(r.route)}`);

  if (DRY) {
    console.log("dry run — nothing written");
    return { dry: true, routes: all.length };
  }

  const { drive, sheets } = clients();
  const { id, sheetId, created } = await openOrCreate(drive, sheets, FOLDER_ID, TITLE, TAB);
  await writeGrid(sheets, id, sheetId, TAB, COLUMNS, rows, banner(cov, all.length, rows.length));

  const url = sheetUrl(id);
  console.log(`done — ${rows.length.toLocaleString("en-IN")} routes ${created ? "created" : "updated"}  ${url}`);
  return { routes: rows.length, url, created };
}

if (require.main === module) {
  syncB2bRoutesSheet().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { syncB2bRoutesSheet };
