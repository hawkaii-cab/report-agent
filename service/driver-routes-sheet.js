// Per-driver route preferences -> a single Google Sheet in a Drive folder.
//
//   npm run sheet:driver-routes                      build / refresh the sheet
//   DRIVER_ROUTES_DRY=true npm run sheet:driver-routes   print the plan + coverage, write nothing
//
// One spreadsheet "Driver Routes — Top 5", tab "Drivers", one row per driver: their top 5 B2C routes
// and their top 5 B2B notification cities.
// reports/sql/analysis/driver_routes_top5.sql owns every column definition and caveat;
// BUSINESS_REPORT_LOGIC.md §30 documents them for humans.
//
// Re-runnable: each run rewrites the tab in full from source and reuses the existing spreadsheet by
// name, so the URL stays stable.
//
// ⚠ Two demand signals, both from businessDataset, both already one row per driver:
//   B2C — businessDataset.DriverRoutes: preferedCity + route1..route5, stored "From_To".
//   B2B — businessDataset.DriverNotificationCities: city1..city5. These are single CITIES the driver
//         asks to be notified about, not from->to routes.
//
// ⚠ No ordering decision is made here. Both tables already hold the driver's current top five in
// COLUMN ORDER, most recent first, so route1..route5 / city1..city5 are read verbatim. There is no
// createdAt to sort on and no tie-break to invent.
//
// ⚠ NOT production.driverRoutes — businessDataset.DriverRoutes is the sorted, one-row-per-driver form
// derived from it. The production table is a raw event log needing per-routeId dedup and delete
// filtering. It was used here once; keeping it out is deliberate.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const { clients, scalar, openOrCreate, writeGrid, sheetUrl, COUNT_FMT } = require("./sheet-export");

const FOLDER_ID = process.env.DRIVER_ROUTES_FOLDER_ID || "1hejtGX8AuFlwDZ6rOqmqzbShMY4njyXf";
const DRY = process.env.DRIVER_ROUTES_DRY === "true";
const SQL_PATH = path.join(__dirname, "..", "reports", "sql", "analysis", "driver_routes_top5.sql");
const TITLE = "Driver Routes — Top 5";
const TAB = "Drivers";

// `key` matches the SELECT aliases in driver_routes_top5.sql.
const COLUMNS = [
  { key: "driver_id", header: "Driver ID", kind: "text" },
  { key: "b2c_preferred_city", header: "B2C Preferred City", kind: "text" },
  { key: "b2c_route_1", header: "B2C Route 1", kind: "text" },
  { key: "b2c_route_2", header: "B2C Route 2", kind: "text" },
  { key: "b2c_route_3", header: "B2C Route 3", kind: "text" },
  { key: "b2c_route_4", header: "B2C Route 4", kind: "text" },
  { key: "b2c_route_5", header: "B2C Route 5", kind: "text" },
  { key: "b2b_city_1", header: "B2B City 1", kind: "text" },
  { key: "b2b_city_2", header: "B2B City 2", kind: "text" },
  { key: "b2b_city_3", header: "B2B City 3", kind: "text" },
  { key: "b2b_city_4", header: "B2B City 4", kind: "text" },
  { key: "b2b_city_5", header: "B2B City 5", kind: "text" },
  { key: "b2c_routes_total", header: "B2C Routes Total", kind: "num", fmt: COUNT_FMT },
];

const banner = (s) =>
  `One row per driver. B2C Preferred City and B2C Route 1-5 come from businessDataset.DriverRoutes (preferedCity, route1..route5) — the routes the driver demands for B2C trips. ` +
  `B2B City 1-5 come from businessDataset.DriverNotificationCities (city1..city5) — single CITIES the driver asks to be notified about, not from->to routes. ` +
  `Column order IS the rank: both tables already store the driver's current top five newest-first, so these are read verbatim and no sorting is applied here. ` +
  `B2C Routes Total counts all ten route slots, so a driver showing five routes can be told apart from one who ran out at three. ` +
  `${s.drivers.toLocaleString("en-IN")} drivers: ${s.withB2c.toLocaleString("en-IN")} have at least one B2C route, ${s.withB2b.toLocaleString("en-IN")} at least one B2B city, ${s.withBoth.toLocaleString("en-IN")} both, ${s.withCity.toLocaleString("en-IN")} a preferred city. ` +
  `A blank cell means the driver simply has nothing in that slot. ` +
  `Text is raw user input and is NOT canonicalised — 'Delhi', 'New Delhi' and 'delhi' are distinct, some values are in Devanagari, and a few cells hold a pincode, an address or a name instead of a place. ` +
  `B2C routes are stored as "From_To" and rendered here by turning the FIRST underscore into an arrow.`;

async function syncDriverRoutesSheet() {
  const rows = await query(fs.readFileSync(SQL_PATH, "utf8"));
  const nonEmpty = (r, k) => {
    const v = scalar(r[k]);
    return v != null && String(v).trim() !== "";
  };
  const stats = {
    drivers: rows.length,
    withB2c: rows.filter((r) => nonEmpty(r, "b2c_route_1")).length,
    withB2b: rows.filter((r) => nonEmpty(r, "b2b_city_1")).length,
    withCity: rows.filter((r) => nonEmpty(r, "b2c_preferred_city")).length,
    withBoth: rows.filter((r) => nonEmpty(r, "b2c_route_1") && nonEmpty(r, "b2b_city_1")).length,
  };

  console.log(`Driver routes export -> folder ${FOLDER_ID}`);
  console.log(`  drivers             ${stats.drivers.toLocaleString("en-IN")}`);
  console.log(`  with B2C route 1    ${stats.withB2c.toLocaleString("en-IN")}`);
  console.log(`  with B2B city 1     ${stats.withB2b.toLocaleString("en-IN")}`);
  console.log(`  with both sides     ${stats.withBoth.toLocaleString("en-IN")}`);
  console.log(`  with preferred city ${stats.withCity.toLocaleString("en-IN")}`);
  console.log("  sample:");
  for (const r of rows.slice(0, 3))
    console.log(
      `    ${scalar(r.driver_id)}  b2c1=${scalar(r.b2c_route_1) || "-"}  b2b1=${scalar(r.b2b_city_1) || "-"}  total=${scalar(r.b2c_routes_total)}`
    );

  if (DRY) {
    console.log("dry run — nothing written");
    return { dry: true, ...stats };
  }

  const { drive, sheets } = clients();
  const { id, sheetId, created } = await openOrCreate(drive, sheets, FOLDER_ID, TITLE, TAB);
  await writeGrid(sheets, id, sheetId, TAB, COLUMNS, rows, banner(stats));

  const url = sheetUrl(id);
  console.log(`done — ${rows.length.toLocaleString("en-IN")} drivers ${created ? "created" : "updated"}  ${url}`);
  return { ...stats, url, created };
}

if (require.main === module) {
  syncDriverRoutesSheet().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { syncDriverRoutesSheet };
