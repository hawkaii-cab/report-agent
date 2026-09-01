// Daily refresh of the current month's finance numbers, in both places they live:
//   1. the 36 metric CSVs in Drive  Finance/FY <year>/<Month>/
//   2. the month's column in the "Cabswale Financials Monthly" spreadsheet
//
//   npm run finance:daily                       refresh the current IST month (+ the previous
//                                               month for its first CARRY_DAYS days)
//   npm run finance:daily -- 2026-07            refresh a specific month
//   FINANCE_DAILY_DRY=true npm run finance:daily        print the plan, write nothing
//   FINANCE_DAILY_SHEET=<id>  /  FINANCE_DAILY_TAB=<name>   retarget the spreadsheet
//
// Runs inside the 04:00 IST daily job (function.js), so the sheet and the CSVs are never more than a
// day behind. Re-running is idempotent: the month is rebuilt from source every time.
//
// ⚠ A NEW MONTH NEEDS NO HUMAN. On the 1st there is no complete day to write yet, but the run still
// creates the month's column in the sheet (inserted at B — see ensureMonthColumn), its folder under
// Finance/FY <year>/, and, each 1 April, the FY folder itself (see fyFolderFor). Figures start
// landing the next day.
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

// Known FY folders, as a fast path only — an FY that is not listed is looked up by name under
// FINANCE_FOLDER and CREATED if it does not exist yet, so 1 April does not need a code change.
// ⚠ The existing three are named inconsistently ("FY 2024 -2025", "FY 2025 - 2026", "FY 2026 -2027"),
// so the lookup matches on the YEAR PAIR, never on an exact string; a new one is created with the
// canonical spacing.
const FINANCE_FOLDER = process.env.FINANCE_FOLDER_ID || "1_j0XbrGzhGc_rQWnJTTsPJ3HKkZy78Km";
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

// ── The FY folder, resolved and created on demand ────────────────────────────────────────────
// FY_FOLDERS is only a cache of ids we already know. Anything else is found by scanning
// FINANCE_FOLDER for a folder whose name carries the right YEAR PAIR — the three existing folders
// spell it three different ways ("FY 2024 -2025", "FY 2025 - 2026", "FY 2026 -2027"), so an exact
// name match would miss them and create a duplicate. Nothing found -> create it. Without this the
// job would die every 1 April with "no Drive folder mapped for FY 2027-28" until someone edited the
// map by hand.
async function fyFolderFor(drive, month) {
  const fy = fyOf(month);
  if (FY_FOLDERS[fy]) return FY_FOLDERS[fy];
  const r = await drive.files.list({
    q: `'${FINANCE_FOLDER}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id,name)", pageSize: 200, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  for (const f of r.data.files || []) {
    const m = /(\d{4})\s*-\s*(\d{4})/.exec(f.name || "");
    if (m && Number(m[1]) === fy) {
      console.log(`  FY ${fy}-${fy + 1} folder resolved by name: "${f.name}"`);
      FY_FOLDERS[fy] = f.id;
      return f.id;
    }
  }
  const name = `FY ${fy} - ${fy + 1}`;
  const c = await drive.files.create({
    requestBody: { name, parents: [FINANCE_FOLDER], mimeType: "application/vnd.google-apps.folder" },
    fields: "id", supportsAllDrives: true,
  });
  console.log(`  created Drive folder "${name}"`);
  FY_FOLDERS[fy] = c.data.id;
  return c.data.id;
}

// ── The month's column in the Financials sheet, created on demand ────────────────────────────
// Header row 1 runs NEWEST FIRST: A is the metric labels, B the most recent month, and each older
// month to its right. A new month therefore means INSERTING a column at B, not appending one.
//
// ⚠ INSERT WITH inheritFromBefore:false so the new column takes its formatting from the month that
// was at B (its right-hand neighbour after the shift) — with true it would inherit column A, the
// label column, and every figure would land left-aligned and unformatted.
//
// The sheet is plain values with no formulas (checked 2026-09-01, A1:C55), so shifting columns
// cannot break a reference.
const monthKeyOf = (header) => {
  const m = /^([A-Za-z]{3,})\.?\s+(\d{4})$/.exec(String(header || "").trim());
  if (!m) return null;
  const i = MONTH_NAMES.findIndex((n) => n.slice(0, 3).toLowerCase() === m[1].slice(0, 3).toLowerCase());
  return i < 0 ? null : `${m[2]}-${String(i + 1).padStart(2, "0")}`;
};

// Two matchers before a column is declared missing — inserting a DUPLICATE month column is the one
// failure here that would corrupt the sheet. The first understands the real header vocabulary
// ("Apr 2026", "March 2026"); the loose fallback (first three letters + year) catches anything
// decorated, e.g. "Aug 2026 (final)". Returns -1 when the month genuinely has no column.
function findMonthColumn(headers, month) {
  const key = (x) => String(x).trim().slice(0, 3).toLowerCase() + String(x).trim().slice(-4);
  const want = monthLabel(month);
  const strict = headers.findIndex((h) => h && monthKeyOf(h) === month);
  return strict !== -1 ? strict : headers.findIndex((h) => h && key(h) === key(want));
}

async function readHeaders(sheets) {
  const head = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${TAB}'!A1:BZ1` });
  return (head.data.values || [[]])[0] || [];
}

// ⚠ A MONTH HEADER IS A DATE, NOT TEXT. Every existing header cell holds the 1st of its month as a
// Sheets serial with a `mmmm yyyy` DATE format (checked 2026-09-01: C1 = 46235, "August 2026"), so a
// new column must be written the same way. A plain string renders identically but is a different
// type — left-aligned, and invisible to anything that reads the row as dates.
const HEADER_EPOCH = Date.UTC(1899, 11, 30);
const HEADER_FMT = { type: "DATE", pattern: "mmmm yyyy" };
const HEADER_FIELDS = "userEnteredValue,userEnteredFormat.numberFormat,userEnteredFormat.horizontalAlignment";
const monthHeaderCell = (month) => ({
  userEnteredValue: {
    numberValue: (Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1) - HEADER_EPOCH) / 86400000,
  },
  userEnteredFormat: { numberFormat: HEADER_FMT, horizontalAlignment: "RIGHT" },
});

async function ensureMonthColumn(sheets, month, sheetId) {
  const headers = await readHeaders(sheets);
  const want = monthLabel(month);

  const colIdx = findMonthColumn(headers, month);
  if (colIdx !== -1) return { colIdx, header: headers[colIdx], created: false };

  // Descending order, so the new month goes immediately left of the first OLDER month.
  let at = headers.findIndex((h, i) => i > 0 && monthKeyOf(h) && monthKeyOf(h) < month);
  if (at === -1) at = Math.max(headers.length, 2); // older than every column, or an empty sheet: append

  if (DRY) {
    console.log(`  would INSERT a new column "${want}" at ${colLetter(at)} (no column exists yet)`);
    return { colIdx: at, header: want, created: true, dry: true };
  }

  // Insert and label in ONE batch, so the sheet is never left holding an unlabelled column.
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: {
      requests: [
        {
          insertDimension: {
            range: { sheetId, dimension: "COLUMNS", startIndex: at, endIndex: at + 1 },
            inheritFromBefore: at >= headers.length, // only when there is no right-hand neighbour to copy
          },
        },
        { updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: at, endColumnIndex: at + 1 }, rows: [{ values: [monthHeaderCell(month)] }], fields: HEADER_FIELDS } },
      ],
    },
  });
  console.log(`  inserted a new column "${want}" at ${colLetter(at)}`);
  return { colIdx: at, header: want, created: true };
}

// The numeric sheetId of TAB — insertDimension addresses the tab by id, not by name.
async function tabSheetId(sheets) {
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SHEET_ID, fields: "sheets(properties(sheetId,title))" });
  const s = (meta.data.sheets || []).find((x) => x.properties.title === TAB);
  if (!s) throw new Error(`no tab "${TAB}" in the Financials spreadsheet`);
  return s.properties.sheetId;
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
  const folderName = MONTH_NAMES[Number(month.slice(5, 7)) - 1];

  // ⚠ A MONTH WITH NO COMPLETE DAY YET STILL GETS ITS COLUMN AND FOLDER, on the 1st, so the sheet
  // shows the new month the moment it starts and tomorrow's run has somewhere to write. There is no
  // data to put in either yet — the column stays blank for a day rather than being filled with
  // zeros, which would read as "we collected nothing" instead of "the month just began".
  if (readTo < from) {
    console.log("  month has not started yet — creating its column and folder, no data to write");
    if (DRY) {
      const { sheets } = clients();
      await ensureMonthColumn(sheets, month);
      console.log("dry run — nothing written");
      return { dry: true, month, skipped: true };
    }
    const { drive, sheets } = clients();
    const fyFolder = await fyFolderFor(drive, month);
    await findFolder(drive, fyFolder, folderName);
    const { created } = await ensureMonthColumn(sheets, month, await tabSheetId(sheets));
    console.log(`done — structure ready${created ? " (column inserted)" : ""}; data starts tomorrow`);
    return { skipped: true, month, columnCreated: created };
  }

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

  console.log(`  ${files.length} metric files -> FY ${fy}-${String(fy + 1).slice(2)} / ${folderName}`);
  for (const f of files.slice(0, 5))
    console.log(`     ${f.name.replace(/\.csv$/, "").padEnd(34)} ${f.closing.toFixed(2).padStart(14)}`);
  console.log(`     … and ${files.length - 5} more`);

  const { drive, sheets } = clients();

  // ── sheet: locate the month's column by its header text, never by a hard-coded letter, and
  // create it if this is the month's first run (see ensureMonthColumn) ──
  const { colIdx, header: colHeader } = await ensureMonthColumn(sheets, month, DRY ? null : await tabSheetId(sheets));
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
  console.log(`  sheet column ${col} ("${colHeader}") — ${updates.length} rows to write, ${skipped.length} skipped`);
  for (const s of skipped) console.warn(`     ! ${s}`);

  if (DRY) { console.log("dry run — nothing written"); return { dry: true, month, updates: updates.length }; }

  const monthFolder = await findFolder(drive, await fyFolderFor(drive, month), folderName);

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

// ── Which months a no-argument run refreshes ────────────────────────────────────────────────
// The current month, always — plus the PREVIOUS month for the first few days of a new month.
//
// ⚠ WITHOUT THE CARRY-BACK A MONTH LOSES ITS LAST DAY, SILENTLY. Data is read through YESTERDAY, so
// the last run that saw August was 31 Aug reading through the 30th. On 1 Sep the month rolls over to
// September, whose readTo (31 Aug) is before its `from` (1 Sep) — the run logs "month has not
// started yet" and writes NOTHING, for either month. August is then frozen a day short forever,
// because from 2 Sep on the job only ever targets September. Verified 1 Sep 2026: August had to be
// rebuilt by hand with `npm run finance:daily -- 2026-08`.
//
// Three days, not one, so a single failed or skipped 04:00 run does not lose the month-end again.
// Re-running a settled month is free — every metric is rebuilt from source and the write is a pure
// overwrite. The one exception is Subscription_Advance.csv, which accumulates (live source, cannot
// be replayed): a carry-back run fills in only days still missing from it and leaves the rest alone.
const CARRY_DAYS = 3;

const prevMonth = (month) => {
  const [y, m] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

function monthsInScope(today = istToday()) {
  const month = today.slice(0, 7);
  const months = [];
  if (Number(today.slice(8, 10)) <= CARRY_DAYS) months.push(prevMonth(month));
  months.push(month);
  return months;
}

// What the 04:00 IST job and a bare `npm run finance:daily` call. Each month is isolated, so a
// failure closing out the previous month cannot stop the current one from refreshing.
//
// ⚠ RETURNS `failed` RATHER THAN THROWING on a per-month failure — alert on that array, not on
// whether this rejected.
async function refreshFinanceDailyRolling() {
  const months = monthsInScope();
  const results = [];
  const failed = [];
  for (const month of months) {
    try {
      results.push({ month, ...(await refreshFinanceDaily(month)) });
    } catch (e) {
      console.error(`Finance daily refresh failed for ${month}:`, e.stack || e.message || e);
      failed.push(month);
      results.push({ month, error: String(e.message || e) });
    }
  }
  return { months, results, failed };
}

if (require.main === module) {
  // An explicit month argument still refreshes exactly that month, and nothing else.
  const arg = process.argv[2] || process.env.FINANCE_DAILY_MONTH;
  (arg ? refreshFinanceDaily(arg) : refreshFinanceDailyRolling()).catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

// ROW_MAP, ensureMonthColumn and friends are exported so service/finance-sheet-backfill.js writes
// through the SAME sheet contract — the row/label map must have exactly one owner, or a renamed row
// would be honoured in one script and silently ignored in the other.
module.exports = {
  refreshFinanceDaily, refreshFinanceDailyRolling, monthsInScope,
  fyFolderFor, monthKeyOf, findMonthColumn, readHeaders, ensureMonthColumn, tabSheetId,
  monthLabel, colLetter, FY_FOLDERS, ROW_MAP, STOCK, SHEET_ID, TAB, MONTH_NAMES,
};
