// Daily refresh of the current month's finance numbers, in both places they live:
//   1. the 36 metric CSVs in Drive  Finance/FY <year>/<Month>/
//   2. the month's column in the "Cabswale Financials Monthly" spreadsheet
//
//   npm run finance:daily                       refresh the current IST month
//   npm run finance:daily -- 2026-07            refresh a specific month
//   FINANCE_DAILY_DRY=true npm run finance:daily        print the plan, write nothing
//   FINANCE_DAILY_SHEET=<id>  /  FINANCE_DAILY_TAB=<name>   retarget the spreadsheet
//
// Runs inside the 04:00 IST daily job (function.js), so the sheet and the CSVs are never more than a
// day behind. Re-running is idempotent: the month is rebuilt from source every time.
//
// ⚠ DATA GOES UP TO YESTERDAY IST, NEVER TODAY. Today is still accumulating, so including it would
// make the figures fall as often as they rise. Days after yesterday are written as 0.00 so each file
// still spans the full calendar month, matching the existing convention.
//
// ⚠ THE SHEET IS FED BY THESE CSVs. Verified 2026-08-26: 30 of 31 cells in the sheet's August column
// equal that metric's closing row in the August folder exactly. So both outputs come from ONE query
// here — writing them from separate reads is how they would drift apart.
//
// ⚠ SEVEN SHEET ROWS ARE NEVER TOUCHED because nothing in the warehouse produces them:
//     Vendor Advanced Collection · Rahul Tax Amount · Rahul Service Charge Amount ·
//     Rahul Tax Payment (From System) · Rahul Payment (From Bank) · Rahul Balance
// They are maintained by hand. (Subscription Advance IS written, from 2026-08 on — see below.) The job writes only the rows it can derive, and refuses to write a
// row whose label has moved (see ROW_MAP) rather than overwriting the wrong metric.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const { query } = require("../reports/lib");
const { clients } = require("./sheet-export");
const { SQL, METRICS, num } = require("./finance-fy-export");

const DRY = process.env.FINANCE_DAILY_DRY === "true";
const SHEET_ID = process.env.FINANCE_DAILY_SHEET || "1a05u15wdEPIMmR0n6ZG8mpeGpWqQOt9RwrC9UsPFI2k";
const TAB = process.env.FINANCE_DAILY_TAB || "Monthly Metrics";

const FY_FOLDERS = {
  2024: "1SNhGmv2qrrjeIOt4ZXtayZsdA_xTmuvb",
  2025: "19gdnFav1Px0Zi5tT7ZhmKN05wxxyVtpK",
  2026: "1pLWDlrJtavfSwiERHTHltSWF486_nn4U",
};
const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];

// Sheet row -> [expected label in column A, metric field]. The label is checked before writing: if a
// row has been moved or renamed the job skips it and says so, rather than silently writing a number
// into the wrong metric. Rows absent here are never written.
const ROW_MAP = {
  3:  ["Collection", "collection"],
  4:  ["Subscription Collection", "sub_coll"],
  5:  ["Booking Collection", "booking_coll"],
  6:  ["Wallet Collection", "wallet_coll"],
  8:  ["Others Collection", "others_coll"],
  10: ["Suvidha Collection", "suvidha_coll"],
  11: ["Suvidha Tax Collection", "suvidha_tax_coll"],
  12: ["Suvudha Service Charge Collection", "suvidha_sc_coll"], // sheet's own spelling — do not "fix"
  14: ["Total Revenue", "total_revenue"],
  15: ["Subscription Revenue", "sub_revenue"],
  16: ["Booking Revenue", "booking_revenue"],
  17: ["Suvidha Revenue", "suvidha_revenue"],
  18: ["Lead Revenue", "lead_revenue"],
  20: ["Total GST", "total_gst"],
  21: ["Subscription GST", "sub_gst"],
  22: ["Booking GST", "booking_gst"],
  23: ["Suvidha GST", "suvidha_gst"],
  24: ["Lead GST", "lead_gst"],
  26: ["Wallet Consumption", "wallet_consumption"],
  27: ["Booking Wallet Consumption", "booking_consumption"],
  28: ["Suvidha Wallet Consumption", "suvidha_consumption"],
  29: ["Lead Wallet Consumption", "lead_consumption"],
  30: ["Misc Wallet Consumption", "misc_consumption"],
  40: ["Total Expenses", "total_expenses"],
  42: ["Marketing Expenses", "marketing_expense"],
  43: ["Google Ads Expenses", "google_ads"],
  44: ["Influencer Marketing Expenses", "influencer"],
  46: ["Tech Expenses", "tech_expense"],
  47: ["Google Cloud Expenses", "google_cloud"],
  48: ["Tools & Platform Expenses", "tools_platform"],
  50: ["Wallet Balance", "driver_wallet_balance"],
  51: ["Subscription Advance", "subscription_advance"],
};

// STOCKS are a level, not a flow: the month's figure is the LATEST value, never a sum. Summing a
// daily wallet balance would produce a meaningless number roughly 30x too large. Their CSV closes
// with a `MONTH-END` row instead of `TOTAL` — the split/parse code depends on that distinction.
const STOCK = new Set(["driver_wallet_balance", "driver_wallet_liability", "subscription_advance"]);

// ── Subscription Advance ────────────────────────────────────────────────────────────────────
// The unexpired portion of subscriptions recharged THIS MONTH, as of `asof`:
//   a driver who recharges a 30-day plan on 20 Aug has, on 26 Aug, 24 days left
//   -> 549 * 24/30 counts as advance (money taken for service not yet delivered).
//
// ⚠ LIVE SOURCE, SO IT CANNOT BE REPLAYED. production.drivers is a current-state table: it holds
// only each driver's CURRENT membership, so querying it tomorrow gives tomorrow's answer and there
// is no way to reconstruct an earlier day. businessDataset.DriversMembershipHistory is not a
// substitute — it held just 14 paid memberships (Rs 8,586) starting in Aug 2026, against an actual
// figure near Rs 10 lakh. Because of that the daily file is ACCUMULATED, never rebuilt: each run
// keeps every day already written and fills in only today's. Rewriting it would erase the history.
//
// Verified 2026-08-26 against the published Aug figure of Rs 10,28,670: this formula brackets it —
// Rs 10,10,172 as of 21 Aug and Rs 10,45,850 as of 22 Aug. An exact tie is not achievable precisely
// because of the drift above.
//
// Filters, per the metric owner: the Rs 549 one-month plan and the Rs 999 three-month plan only,
// positive amounts, test drivers excluded.
const SUBSCRIPTION_ADVANCE_SQL = `
SELECT SUM(
    membershipAmount * SAFE_DIVIDE(
      GREATEST(DATE_DIFF(DATE(membershipEndDate), DATE(@asof), DAY), 0),
      NULLIF(DATE_DIFF(DATE(membershipEndDate), DATE(membershipStartDate), DAY), 0))) AS v
FROM \`bwi-cabswalle.production.drivers\`
WHERE membershipActive
  AND membershipAmount IN (549, 999)
  AND membershipAmount > 0
  AND DATE(membershipStartDate) BETWEEN DATE(@from) AND DATE(@asof)
  AND DATE(membershipEndDate) > DATE(@asof)
  AND driverId NOT IN (
    SELECT driverId FROM \`bwi-cabswalle.businessDataset.TestingDriverId\` WHERE driverId IS NOT NULL)`;

// Only maintained from this month on — earlier months are deliberately left without the file.
const SUBSCRIPTION_ADVANCE_FROM = "2026-08";

const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

function monthSpan(month) {
  const from = `${month}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return { from, to: d.toISOString().slice(0, 10) };
}
// Indian FY: Jan–Mar belong to the FY that began the previous April.
const fyOf = (month) => {
  const [y, m] = month.split("-").map(Number);
  return m >= 4 ? y : y - 1;
};
const monthLabel = (month) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

// One metric's CSV for a single month: daily rows then the closing row.
function csvFor(days, field) {
  const label = monthLabel(days[0].istDate.slice(0, 7));
  const out = ["Date,Month,Value"];
  let total = 0, last = 0;
  for (const r of days) {
    const v = num(r[field]);
    total += v;
    if (v) last = v;
    out.push(`${r.istDate},${label},${v.toFixed(2)}`);
  }
  const stock = STOCK.has(field);
  out.push(`,${label} ${stock ? "MONTH-END" : "TOTAL"},${(stock ? last : total).toFixed(2)}`);
  return { text: out.join("\n") + "\n", closing: stock ? last : total };
}


// Read a metric CSV already in Drive back into date -> value. Used only for accumulated metrics,
// where prior days cannot be recomputed and must therefore be carried forward.
async function readExisting(drive, folderId, name) {
  const out = new Map();
  const r = await drive.files.list({
    q: `'${folderId}' in parents and name = '${name}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (r.data.files || [])[0]?.id;
  if (!id) return out;
  const d = await drive.files.get({ fileId: id, alt: "media", supportsAllDrives: true }, { responseType: "text" });
  for (const line of String(d.data).split(/\r?\n/).slice(1)) {
    const [date, , v] = line.split(",");
    if (date && v !== undefined) out.set(date, Number(v));
  }
  return out;
}

async function findFolder(drive, parentId, name) {
  const r = await drive.files.list({
    q: `'${parentId}' in parents and name = '${name}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (r.data.files || [])[0]?.id;
  if (id) return id;
  const c = await drive.files.create({
    requestBody: { name, parents: [parentId], mimeType: "application/vnd.google-apps.folder" },
    fields: "id", supportsAllDrives: true,
  });
  return c.data.id;
}

async function upsertCsv(drive, folderId, name, text) {
  const r = await drive.files.list({
    q: `'${folderId}' in parents and name = '${name}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (r.data.files || [])[0]?.id;
  const media = { mimeType: "text/csv", body: text };
  if (id) { await drive.files.update({ fileId: id, media, supportsAllDrives: true }); return "updated"; }
  await drive.files.create({
    requestBody: { name, parents: [folderId], mimeType: "text/csv" }, media, fields: "id", supportsAllDrives: true,
  });
  return "created";
}

const colLetter = (i) => {
  let s = "";
  for (let n = i + 1; n > 0; ) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
};

async function refreshFinanceDaily(monthArg) {
  const month = monthArg || process.argv[2] || process.env.FINANCE_DAILY_MONTH || istToday().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`bad month "${month}" — expected YYYY-MM`);

  const { from, to } = monthSpan(month);
  const yesterday = addDays(istToday(), -1);
  // Never read past yesterday: today is still accumulating.
  const readTo = to < yesterday ? to : yesterday;
  console.log(`Finance daily refresh — ${monthLabel(month)}`);
  console.log(`  data through ${readTo} (yesterday IST is ${yesterday}); ${from}..${to} written`);
  if (readTo < from) { console.log("  month has not started yet — nothing to do"); return { skipped: true }; }

  const rows = await query(SQL, { from, to: readTo });
  const byDate = new Map(rows.map((r) => [r.istDate, r]));
  if (rows.length !== new Set(rows.map((r) => r.istDate)).size)
    throw new Error("query returned duplicate dates — a join is fanning out; refusing to write");

  // Full calendar month: real values through readTo, zeros after.
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(byDate.get(d) || { istDate: d });

  // Subscription Advance is computed separately: it comes from a LIVE table (production.drivers),
  // so it is a single as-of figure rather than a per-day series, and it only exists from
  // SUBSCRIPTION_ADVANCE_FROM onward — earlier months are deliberately left without the file.
  const wantAdvance = month >= SUBSCRIPTION_ADVANCE_FROM;
  let advance = null;
  if (wantAdvance) {
    const [a] = await query(SUBSCRIPTION_ADVANCE_SQL, { from, asof: readTo });
    advance = Number(a?.v || 0);
    console.log(`  subscription advance as of ${readTo}: ${advance.toFixed(2)}`);
  }

  const files = METRICS.map(([name, field]) => {
    const { text, closing } = csvFor(days, field);
    return { name: `${name}.csv`, field, text, closing };
  });

  const fy = fyOf(month);
  const fyFolder = FY_FOLDERS[fy];
  if (!fyFolder) throw new Error(`no Drive folder mapped for FY ${fy}-${fy + 1}`);
  const folderName = MONTH_NAMES[Number(month.slice(5, 7)) - 1];

  console.log(`  ${files.length} metric files -> FY ${fy}-${String(fy + 1).slice(2)} / ${folderName}`);
  for (const f of files.slice(0, 5))
    console.log(`     ${f.name.replace(/\.csv$/, "").padEnd(34)} ${f.closing.toFixed(2).padStart(14)}`);
  console.log(`     … and ${files.length - 5} more`);

  const { drive, sheets } = clients();

  // ── sheet: locate the month's column by its header text, never by a hard-coded letter ──
  const head = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${TAB}'!A1:AZ1` });
  const headers = (head.data.values || [[]])[0] || [];
  const want = monthLabel(month);
  // The sheet abbreviates some months ("Apr 2026"), so match on the first three letters + year.
  const key = (s) => String(s).trim().slice(0, 3).toLowerCase() + String(s).trim().slice(-4);
  let colIdx = headers.findIndex((h) => h && key(h) === key(want));
  if (colIdx === -1) throw new Error(`no column headed "${want}" in ${TAB} — headers: ${headers.filter(Boolean).join(" | ")}`);
  const col = colLetter(colIdx);

  const labels = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${TAB}'!A1:A60` });
  const colA = labels.data.values || [];
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

  const updates = [];
  const skipped = [];
  for (const [rowStr, [label, field]] of Object.entries(ROW_MAP)) {
    const row = Number(rowStr);
    const actual = (colA[row - 1] || [])[0];
    if (norm(actual) !== norm(label)) { skipped.push(`row ${row}: expected "${label}", found "${actual || ""}"`); continue; }
    // Subscription Advance is not in METRICS (it comes from a live table, computed above), so it is
    // resolved from `advance` rather than from the per-day files. Skipped entirely for months before
    // SUBSCRIPTION_ADVANCE_FROM, leaving whatever is already in the cell untouched.
    let value;
    if (field === "subscription_advance") {
      if (!wantAdvance) { skipped.push(`row ${row}: Subscription Advance not maintained before ${SUBSCRIPTION_ADVANCE_FROM}`); continue; }
      value = advance;
    } else {
      const f = files.find((x) => x.field === field);
      if (!f) { skipped.push(`row ${row}: no metric "${field}"`); continue; }
      value = f.closing;
    }
    updates.push({ range: `'${TAB}'!${col}${row}`, values: [[Number(value.toFixed(2))]] });
  }
  console.log(`  sheet column ${col} ("${headers[colIdx]}") — ${updates.length} rows to write, ${skipped.length} skipped`);
  for (const s of skipped) console.warn(`     ! ${s}`);

  if (DRY) { console.log("dry run — nothing written"); return { dry: true, month, updates: updates.length }; }

  const monthFolder = await findFolder(drive, fyFolder, folderName);

  // ⚠ ACCUMULATE, never rebuild. production.drivers holds only each driver's CURRENT membership, so
  // a past day's advance cannot be recomputed — rewriting the file would erase every day already
  // recorded. Prior days are carried forward and only `readTo` is filled in.
  if (wantAdvance) {
    const prior = await readExisting(drive, monthFolder, "Subscription_Advance.csv");
    prior.set(readTo, advance);
    const label = monthLabel(month);
    const out = ["Date,Month,Value"];
    let last = 0;
    for (const d of days) {
      const v = prior.get(d.istDate) || 0;
      if (v) last = v;
      out.push(`${d.istDate},${label},${v.toFixed(2)}`);
    }
    out.push(`,${label} MONTH-END,${last.toFixed(2)}`);
    files.push({ name: "Subscription_Advance.csv", field: "subscription_advance", text: out.join("\n") + "\n", closing: last });
  }

  let created = 0, updated = 0;
  for (const f of files) ((await upsertCsv(drive, monthFolder, f.name, f.text)) === "created" ? created++ : updated++);

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { valueInputOption: "RAW", data: updates },
  });

  console.log(`done — ${created} file(s) created, ${updated} updated; ${updates.length} sheet cells written`);
  return { month, created, updated, cells: updates.length, through: readTo };
}

if (require.main === module) {
  refreshFinanceDaily().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { refreshFinanceDaily };
