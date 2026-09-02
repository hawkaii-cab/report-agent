// Lead panel exports -> two Google Sheets in the Drive "Leads Purchase" folder.
//
//   npm run sheet:leads                    build / refresh both sheets
//   LEADS_DRY=true npm run sheet:leads     print the plan + row counts, write nothing
//
//   "Lead Purchases"  tab "Purchases"  one row per lead a driver PAID for
//   "Lead Vendors"    tab "Vendors"    one row per driver on the lead panel, with their totals
//
// reports/sql/analysis/lead_purchases.sql and lead_vendors.sql own every column definition and
// caveat; BUSINESS_REPORT_LOGIC.md §33 and §34 document them for humans.
//
// Re-runnable: each run rewrites both tabs in full from source and reuses the existing spreadsheets
// by name, so the URLs stay stable. Part of the Monday weekly refresh (service/weekly-sheets.js).
//
// ⚠ PAYMENT-BACKED, not the leadAssigned flag — see the header of lead_purchases.sql. The two
// sheets are built from the same population, so their lead counts and money must always tie: the
// summary printed below asserts exactly that and warns loudly if they ever drift.
//
// ⚠ Both sheets are TINY (629 purchases, 67 vendors as of 2026-08-31) because the lead panel only
// launched 2026-08-11. Do not read a small row count as a broken export.
//
// ⚠ Auth is OAuth-as-user via driveClient() — the target is a MY DRIVE folder owned by a person and
// Google grants service accounts zero storage quota, so an SA cannot create a file there at all.
// See the header of service/sheet-export.js.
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
  DATE_FMT,
} = require("./sheet-export");

const FOLDER_ID = process.env.LEADS_FOLDER_ID || "1mh5UlK0gIwFkGMGeS6XJIQseegfGHq8A";
const DRY = process.env.LEADS_DRY === "true";
const sqlPath = (n) => path.join(__dirname, "..", "reports", "sql", "analysis", n);

// `key` matches the SELECT aliases in the .sql; `kind` drives the cell typing — see toCell() in
// service/sheet-export.js for why that matters under a RAW write (a datetime passed as a string
// stays TEXT forever and sorts alphabetically).
const PURCHASE_COLUMNS = [
  { key: "trip_id", header: "Trip ID", kind: "text" },
  { key: "trip_created_at", header: "Trip Created At (IST)", kind: "datetime", fmt: DATETIME_FMT },
  { key: "pickup_city", header: "Pickup", kind: "text" },
  { key: "drop_city", header: "Drop", kind: "text" },
  { key: "purchased_by_driver_id", header: "Purchased By Driver ID", kind: "text" },
  { key: "purchased_by_driver_name", header: "Purchased By Driver Name", kind: "text" },
  { key: "purchased_at", header: "Purchase Date Time (IST)", kind: "datetime", fmt: DATETIME_FMT },
  { key: "purchase_cost_inr", header: "Purchase Cost (INR)", kind: "num", fmt: MONEY_FMT },
];

const VENDOR_COLUMNS = [
  { key: "vendor_id", header: "Vendor ID", kind: "text" },
  { key: "vendor_name", header: "Vendor Name", kind: "text" },
  { key: "vendor_joining_date", header: "Vendor Joining Date", kind: "date", fmt: DATE_FMT },
  { key: "leads_purchased", header: "Leads Purchased", kind: "num", fmt: COUNT_FMT },
  { key: "total_amount_spent_inr", header: "Total Amount Spent (INR)", kind: "num", fmt: MONEY_FMT },
  { key: "last_purchase_lead_at", header: "Last Purchase Lead Date Time (IST)", kind: "datetime", fmt: DATETIME_FMT },
];

// Row 1 carries the conventions, so a number in these sheets can never be read out of context.
const purchaseBanner = (s) =>
  "One row per lead a driver PAID for, newest purchase first. Source: businessDataset.LeadPayments WHERE paymentDetails_status = TRUE — the money actually moved — joined to production.trips for the trip's creation time. " +
  "This is the PAYMENT-BACKED definition of a sale, NOT production.trips.leadAssigned, which is TRUE on trips that were never paid for and overstates sales by ~10%. " +
  "Purchase Cost is what the driver actually paid (GROSS), not the advertised leadPrice — the two can differ. " +
  "Pickup and Drop are RAW CUSTOMER INPUT with only the casing normalised: 'Delhi' and 'New Delhi' stay different values, and a few are in Devanagari. " +
  "All times are IST. " +
  `${s.purchases.toLocaleString("en-IN")} purchases by ${s.buyers.toLocaleString("en-IN")} drivers, Rs ${s.spend.toLocaleString("en-IN")} total, ${s.first} to ${s.last}. ` +
  "The lead panel launched 2026-08-11, so nothing exists before then.";

const vendorBanner = (s) =>
  "One row per lead VENDOR — a driver on the lead-buying panel. The population is the UNION of businessDataset.LeadAdvanceDeposit (paid the Rs 5,000 advance deposit to enter the panel) and businessDataset.LeadPayments (actually bought a lead), so no buyer and no depositor can be missed. " +
  "Vendor Joining Date is the driver's APP SIGNUP date (production.drivers.createdAt) — when they joined CabsWale, NOT when they joined the lead panel. " +
  "Leads Purchased counts DISTINCT trips paid for; Total Amount Spent sums successful lead payments only. " +
  "The Rs 5,000 advance deposit is NOT counted as amount spent — it is a refundable float, not lead spend. " +
  "A vendor showing 0 leads is real, not a join failure: they hold a deposit and have never bought. " +
  `${s.vendors.toLocaleString("en-IN")} vendors, ${s.buyers.toLocaleString("en-IN")} of whom have bought at least one lead; ${s.leads.toLocaleString("en-IN")} leads, Rs ${s.spend.toLocaleString("en-IN")} total spend. ` +
  (s.noJoinDate ? `${s.noJoinDate} vendor(s) have no signup date on production.drivers and show a blank cell. ` : "") +
  "All times are IST.";

const fmtDT = (v) => (v ? String(scalar(v)).replace("T", " ").slice(0, 16) : "-");

async function syncLeadSheets() {
  const purchases = await query(fs.readFileSync(sqlPath("lead_purchases.sql"), "utf8"));
  const vendors = await query(fs.readFileSync(sqlPath("lead_vendors.sql"), "utf8"));

  const spend = purchases.reduce((s, r) => s + Number(scalar(r.purchase_cost_inr) || 0), 0);
  const buyers = new Set(purchases.map((r) => scalar(r.purchased_by_driver_id))).size;
  const pStats = {
    purchases: purchases.length,
    buyers,
    spend: Math.round(spend),
    // The query is ORDER BY purchased_at DESC, so the newest row is first and the oldest last.
    first: fmtDT(purchases[purchases.length - 1]?.purchased_at),
    last: fmtDT(purchases[0]?.purchased_at),
  };
  const vLeads = vendors.reduce((s, r) => s + Number(scalar(r.leads_purchased) || 0), 0);
  const vSpend = vendors.reduce((s, r) => s + Number(scalar(r.total_amount_spent_inr) || 0), 0);
  const vStats = {
    vendors: vendors.length,
    buyers: vendors.filter((r) => Number(scalar(r.leads_purchased) || 0) > 0).length,
    leads: vLeads,
    spend: Math.round(vSpend),
    noJoinDate: vendors.filter((r) => !scalar(r.vendor_joining_date)).length,
  };

  console.log(`Lead panel export -> folder ${FOLDER_ID}`);
  console.log(`  purchases       ${pStats.purchases.toLocaleString("en-IN")} rows by ${pStats.buyers} drivers, Rs ${pStats.spend.toLocaleString("en-IN")}`);
  console.log(`  span            ${pStats.first} .. ${pStats.last} IST`);
  console.log(`  vendors         ${vStats.vendors} (${vStats.buyers} have bought, ${vStats.vendors - vStats.buyers} deposit-only)`);
  console.log(`  no signup date  ${vStats.noJoinDate}`);

  // The two sheets are cut from the same population, so their totals MUST tie. A mismatch means one
  // of the two queries drifted and the sheets would quietly disagree — say so rather than ship it.
  const reconciled = vLeads === purchases.length && Math.round(vSpend) === pStats.spend;
  if (!reconciled)
    console.warn(
      `  ! RECONCILIATION MISMATCH — vendors sheet says ${vLeads} leads / Rs ${Math.round(vSpend)}, ` +
        `purchases sheet has ${purchases.length} rows / Rs ${pStats.spend}`
    );
  else console.log(`  reconciled      ${vLeads} leads / Rs ${pStats.spend.toLocaleString("en-IN")} on both sheets`);

  console.log("  top vendors:");
  for (const r of vendors.slice(0, 5))
    console.log(
      `    ${String(scalar(r.leads_purchased)).padStart(4)} leads  Rs ${String(
        Math.round(Number(scalar(r.total_amount_spent_inr) || 0))
      ).padStart(6)}  ${scalar(r.vendor_name) || scalar(r.vendor_id)}`
    );

  if (DRY) {
    console.log("dry run — nothing written");
    return { dry: true, purchases: pStats, vendors: vStats, reconciled };
  }

  const { drive, sheets } = clients();
  const out = { reconciled };
  for (const s of [
    {
      title: "Lead Purchases",
      tab: "Purchases",
      cols: PURCHASE_COLUMNS,
      rows: purchases,
      banner: purchaseBanner(pStats),
      key: "purchases",
    },
    {
      title: "Lead Vendors",
      tab: "Vendors",
      cols: VENDOR_COLUMNS,
      rows: vendors,
      banner: vendorBanner(vStats),
      key: "vendors",
    },
  ]) {
    const { id, sheetId, created } = await openOrCreate(drive, sheets, FOLDER_ID, s.title, s.tab);
    await writeGrid(sheets, id, sheetId, s.tab, s.cols, s.rows, s.banner);
    const url = sheetUrl(id);
    console.log(
      `  ${s.title.padEnd(15)} ${String(s.rows.length).padStart(5)} rows  ${created ? "created" : "updated"}  ${url}`
    );
    out[s.key] = { rows: s.rows.length, url, created };
  }
  console.log("done — 2 sheet(s)");
  return out;
}

if (require.main === module) {
  syncLeadSheets().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { syncLeadSheets };
