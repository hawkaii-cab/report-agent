// Every B2C customer with their signup attribution -> a single Google Sheet in Drive.
//
//   npm run sheet:customers                          build / refresh the sheet
//   CUSTOMER_DATA_DRY=true npm run sheet:customers   print the plan + coverage, write nothing
//   CUSTOMER_DATA_TO=2026-08-31 npm run sheet:customers   cut at a specific IST day
//
// One spreadsheet "customerData", one tab "Customers", one row per customer from
// production.users, newest signup first. reports/sql/analysis/customer_data.sql owns every
// column definition and caveat; BUSINESS_REPORT_LOGIC.md §38 documents them for humans.
//
// Re-runnable: each run rewrites the tab in full from source and reuses the existing spreadsheet by
// name, so the URL stays stable. Refreshed by the Monday 05:30 IST weekly job
// (service/weekly-sheets.js, key `customer_data`).
//
// ⚠ Lives in the ROOT "Cabswale" Drive folder, not in a subfolder of its own — placed there by
// request. It is the only loose spreadsheet at that level, so do not "tidy" it into a subfolder
// without saying so: openOrCreate() finds the file BY NAME WITHIN THAT FOLDER, and moving it would
// make the next run create a second, empty "customerData" beside it rather than update this one.
//
// ⚠ Data is cut at YESTERDAY IST, never today — today is still accumulating signups, so including
// it would make the row count fall as often as it rises between runs.
//
// ⚠ ~324k rows x 8 columns is ~2.6M cells, comfortably inside the 10,000,000-cell per-spreadsheet
// cap, so this is ONE file and needs no month splitting (unlike the B2C trip and call exports).
// At CHUNK_ROWS=5000 it is ~65 chunked writes; budget a couple of minutes.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query, yesterdayIST } = require("../reports/lib");
const {
  clients,
  scalar,
  openOrCreate,
  writeGrid,
  sheetUrl,
  DATETIME_FMT,
} = require("./sheet-export");

const FOLDER_ID = process.env.CUSTOMER_DATA_FOLDER_ID || "1RmWNjRqGlR97rm7L6cwqizNcvIBH-Wkg";
const DRY = process.env.CUSTOMER_DATA_DRY === "true";
const SQL_PATH = path.join(__dirname, "..", "reports", "sql", "analysis", "customer_data.sql");
const TITLE = "customerData";
const TAB = "Customers";

// `key` matches the SELECT aliases in customer_data.sql; `kind` drives the cell typing — see
// toCell() in service/sheet-export.js for why that matters under a RAW write. The UTMs are `text`
// on purpose: utm_campaign holds numeric-looking Google Ads ids (22864246038) that must stay
// strings, or Sheets would render them in scientific notation and lose the trailing digits.
const COLUMNS = [
  { key: "customer_id", header: "Customer ID", kind: "text" },
  { key: "created_at", header: "Created At (IST)", kind: "datetime", fmt: DATETIME_FMT },
  { key: "onboarding_access_method", header: "Onboarding Access Method", kind: "text" },
  { key: "utm_source", header: "UTM Source", kind: "text" },
  { key: "utm_medium", header: "UTM Medium", kind: "text" },
  { key: "utm_campaign", header: "UTM Campaign", kind: "text" },
  { key: "utm_content", header: "UTM Content", kind: "text" },
  { key: "utm_term", header: "UTM Term", kind: "text" },
];

// Coverage is measured every run rather than hard-coded, so the banner can never drift from what the
// sheet actually contains. The two gaps are counted separately because they mean different things:
// a missing UTM is an organic arrival, a missing access method is genuinely unrecorded.
const COVERAGE_SQL = `
SELECT
  COUNT(*)                                                                    AS total_users,
  COUNTIF(COALESCE(utm_source, utm_medium, utm_campaign, utm_content, utm_term) IS NOT NULL)
                                                                              AS with_utm,
  COUNTIF(onboardingAccessMethod IS NOT NULL AND onboardingAccessMethod != '') AS with_access_method,
  MIN(DATETIME(createdAt, 'Asia/Kolkata'))                                    AS first_signup,
  MAX(DATETIME(createdAt, 'Asia/Kolkata'))                                    AS last_signup
FROM \`bwi-cabswalle.production.users\`
WHERE DATE(createdAt, 'Asia/Kolkata') <= DATE(@to)`;

const banner = (cov, cutoff) => {
  const total = Number(scalar(cov.total_users));
  const utm = Number(scalar(cov.with_utm));
  const oam = Number(scalar(cov.with_access_method));
  const n = (v) => v.toLocaleString("en-IN");
  const pct = (v) => ((v / total) * 100).toFixed(1);
  return (
    `One row per B2C CUSTOMER from production.users — the customer-side registration table, NOT drivers and NOT businessDataset.Customers. ` +
    `Customer ID is the push id that joins to production.trips.customerId. Created At is the signup moment in IST. ` +
    `Sorted newest signup first. Data runs to ${cutoff} IST (yesterday) — today is still accumulating and is deliberately excluded. ` +
    `Attribution is partial BY NATURE: ${n(utm)} of ${n(total)} customers (${pct(utm)}%) carry any UTM, essentially all of them utm_source='googleads'; ` +
    `a blank UTM means the customer arrived organically or through a channel that sets none, NOT that data is missing. ` +
    `Onboarding Access Method is set on ${n(oam)} rows (${pct(oam)}%) and takes only website / mobile-app / whatsapp. ` +
    `UTM values are RAW, UNPARSED input and are exported verbatim — about 8 rows carry an entire query string inside UTM Source because the web capture failed to split it; filter those out if you group by source. ` +
    `Signups span ${scalar(cov.first_signup)} to ${scalar(cov.last_signup)} IST. ` +
    `${n(total)} customers total.`
  );
};

async function syncCustomerDataSheet({ to = null } = {}) {
  const cutoff = to || process.env.CUSTOMER_DATA_TO || yesterdayIST();
  const [cov] = await query(COVERAGE_SQL, { to: cutoff });
  const rows = await query(fs.readFileSync(SQL_PATH, "utf8"), { to: cutoff });

  const total = Number(scalar(cov.total_users));
  const utm = Number(scalar(cov.with_utm));
  const oam = Number(scalar(cov.with_access_method));
  console.log(`customerData export -> folder ${FOLDER_ID}${DRY ? "  [DRY]" : ""}`);
  console.log(`  cutoff (IST)      ${cutoff}  (yesterday; today excluded)`);
  console.log(`  customers         ${total.toLocaleString("en-IN")}`);
  console.log(`  with any UTM      ${utm.toLocaleString("en-IN")}  (${((utm / total) * 100).toFixed(1)}%)`);
  console.log(`  with access mthd  ${oam.toLocaleString("en-IN")}  (${((oam / total) * 100).toFixed(1)}%)`);
  console.log(`  span              ${scalar(cov.first_signup)} .. ${scalar(cov.last_signup)} IST`);
  console.log(`  cells             ${(rows.length * COLUMNS.length).toLocaleString("en-IN")} of the 10,000,000 cap`);
  console.log("  newest 5:");
  for (const r of rows.slice(0, 5))
    console.log(
      `    ${scalar(r.created_at)}  ${String(scalar(r.onboarding_access_method) ?? "-").padEnd(11)} ` +
        `${String(scalar(r.utm_source) ?? "-").slice(0, 20).padEnd(20)} ${scalar(r.customer_id)}`
    );

  if (DRY) {
    console.log("dry run — nothing written");
    return { dry: true, customers: rows.length, cutoff };
  }

  const { drive, sheets } = clients();
  const { id, sheetId, created } = await openOrCreate(drive, sheets, FOLDER_ID, TITLE, TAB);
  await writeGrid(sheets, id, sheetId, TAB, COLUMNS, rows, banner(cov, cutoff));

  const url = sheetUrl(id);
  console.log(
    `done — ${rows.length.toLocaleString("en-IN")} customers ${created ? "created" : "updated"}  ${url}`
  );
  return { customers: rows.length, cutoff, url, created };
}

if (require.main === module) {
  const arg = process.argv[2] || "";
  syncCustomerDataSheet(/^\d{4}-\d{2}-\d{2}$/.test(arg) ? { to: arg } : {}).catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { syncCustomerDataSheet };
