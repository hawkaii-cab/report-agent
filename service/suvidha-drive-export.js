// Suvidha per-service metrics into Drive, month by month — the Suvidha counterpart of the
// Finance FY export (service/finance-daily.js), pointed at the "Suvidha" Drive folder.
//
//   npm run suvidha:drive                     refresh the current IST month (+ the previous month
//                                             for its first CARRY_DAYS days)
//   npm run suvidha:drive -- 2026-07          refresh one specific month
//   npm run suvidha:drive:fy -- 2026          build every month of FY 2026-27 (1 Apr -> 31 Mar)
//   SUVIDHA_DRIVE_DRY=true npm run suvidha:drive       print the plan, write nothing
//   SUVIDHA_DRIVE_FOLDER_ID=<id>              retarget the parent folder
//
// Layout, mirroring the Finance folder's month structure:
//   Suvidha / FY 2026 - 2027 / April / Border_Tax
//
// One NATIVE GOOGLE SHEET per SERVICE (not a CSV), with every metric as a column:
//   Date        Month            Requests  Collection  Govt_Tax  Service_Charge     Revenue
//   2026-06-01  June 2026             412   285340.00  241900.00      43440.00    36813.56
//   (blank)     June 2026 TOTAL     11840  8134500.00 6892000.00    1242400.00  1052881.36
//
// Refunds are deliberately NOT here. They live in the Suvidha PDF's Refund Analytics section and
// in `npm run sheet:refunds`; this folder is the per-service completion + money ledger.
// Full calendar months, zero-filled, ascending within the month, TOTAL row bold.
//
// ⚠ CELLS ARE WRITTEN TYPED, NOT AS TEXT. Dates go in as Sheets date serials and every figure as a
// real number, written with valueInputOption RAW. USER_ENTERED would look easier but silently
// mangles this data: the Month column reads "August 2026", which Sheets would helpfully parse into
// a DATE. RAW + explicit serials is the only way both columns survive intact.
//
// ⚠ A NEW MONTH NEEDS NO HUMAN: the month folder is created by the first run that falls inside the
// month, and the FY folder by the first run on or after 1 April (see fyFolderFor).
//
// ⚠ RUNS IN THE MONDAY 05:30 IST WEEKLY JOB (service/weekly-sheets.js), NOT the 04:00 daily one —
// moved 2026-09-07. These are aggregate per-month files with no same-day consumer, while the daily
// run had reached 1341s of its 1500s budget with this export near the end of the chain, where a
// timeout would have stopped it silently. The weekly job hands it [previous month, current month]
// explicitly on every run, so a month is always closed out on the first Monday after it ends.
// Consequence, by design: these sheets are up to 7 days behind, not 1.
//
// ⚠ DATA GOES UP TO YESTERDAY IST, NEVER TODAY. Today is still accumulating, so including it would
// make figures fall as often as they rise. Days after yesterday are written as 0.00 so each file
// still spans the full calendar month.
//
// ⚠ THE TWO "CHECK" SERVICES ARE COUNTED BY `status`, NOT completion. A check is a lookup with no
// fulfilment step, so `completedAt` is NULL on every row of SuvidhaStateTaxCheck and
// SuvidhaChallanCheck. Only `status = 'amountAdded'` rows count — the check found an amount and the
// fee is earned — bucketed on createdAt. `amountMissing` means only a request was created and is
// NOT counted; ChallanCheck's `checkSettlement` (159 rows) is not counted either. See
// v_suvidha_per_service_daily.sql and SUVIDHA_LOGIC.md §2.1.
//
// ⚠ Challan_Check reads 0 from August 2026 on, and that is correct: the table stopped receiving
// rows on 2026-07-14 when challan moved to SubChallanRequests. Its April 2026 sheet is not empty
// (2,660 checks, Rs 3,21,860).
//
// ⚠ COMPLETIONS ONLY EXIST FROM 2026-05-13. Every Suvidha completion source starts then — even
// production.borderTaxRequests, whose rows go back to 2026-02-06, has completedAt populated only
// from 2026-05-13. Refunds go back further (border tax from 2026-02-10) because they read Wallet
// and paymentsV2, not the Suvidha* mirrors. So a month before May 2026 is genuinely empty apart
// from refunds; the run prints per-service coverage so this is never silent.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const { query } = require("../reports/lib");
const { clients, dateSerial } = require("./sheet-export");

const DRY = process.env.SUVIDHA_DRIVE_DRY === "true";
const SUVIDHA_FOLDER = process.env.SUVIDHA_DRIVE_FOLDER_ID || "1QOtTHUwlRPAh0E2IVVWATlHSEMc9tURL";

const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];

// Cache of FY folder ids discovered at runtime. Empty on purpose — nothing exists in the Suvidha
// folder yet, so every FY is resolved by name or created. Same year-pair matching as finance-daily,
// so a hand-made folder spelt "FY 2026 -2027" is reused rather than duplicated.
const FY_FOLDERS = {};

// The six services, in file order.
// `file` is the spreadsheet name — Google Sheets carry no extension. `legacyCsv` is the name this
// export used while it wrote CSVs; a leftover file under that name is trashed on the next run so a
// month folder never shows the same service twice in two formats.
const SERVICES = [
  { tag: "border_tax",       file: "Border_Tax",       legacyCsv: "Border_Tax.csv",       label: "Border Tax" },
  { tag: "challan_requests", file: "Challan_Requests", legacyCsv: "Challan_Requests.csv", label: "Challan Requests" },
  { tag: "state_tax",        file: "State_Tax",        legacyCsv: "State_Tax.csv",        label: "State Tax" },
  { tag: "puc",              file: "PUC",              legacyCsv: "PUC.csv",              label: "PUC" },
  { tag: "state_tax_check",  file: "State_Tax_Check",  legacyCsv: "State_Tax_Check.csv",  label: "State Tax Check" },
  { tag: "challan_check",    file: "Challan_Check",    legacyCsv: "Challan_Check.csv",    label: "Challan Check" },
];

// Column order inside each service sheet. `int` columns are whole counts, the rest money to 2dp;
// `fmt` is the Sheets number format applied to the whole column after the write.
const INT_FMT = { type: "NUMBER", pattern: "#,##0" };
const MONEY_FMT = { type: "NUMBER", pattern: "#,##0.00" };
const COLUMNS = [
  { key: "requests",        header: "Requests",        int: true, fmt: INT_FMT },
  { key: "collection",      header: "Collection",      fmt: MONEY_FMT },
  { key: "govt_tax",        header: "Govt_Tax",        fmt: MONEY_FMT },
  { key: "service_charge",  header: "Service_Charge",  fmt: MONEY_FMT },
  { key: "revenue",         header: "Revenue",         fmt: MONEY_FMT },
];
const DATE_FMT = { type: "DATE", pattern: "yyyy-mm-dd" };

// One row per IST day per service for the whole month, zero-filled from a day x service grid so a
// service with no activity still gets a full set of dated rows.
const SQL = `
WITH days AS (
  SELECT d AS istDate FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@from), DATE(@to))) d
),
svc AS (
  SELECT s AS service FROM UNNEST([
    'border_tax', 'challan_requests', 'state_tax', 'puc', 'state_tax_check', 'challan_check'
  ]) s
),
grid AS (SELECT d.istDate, s.service FROM days d CROSS JOIN svc s),
ps AS (
  SELECT istDate, service, request_count, amount, tax, serviceCharge, net_revenue
  FROM \`bwi-cabswalle.reporting.v_suvidha_per_service_daily\`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
)
SELECT
  CAST(g.istDate AS STRING)             AS istDate,
  g.service                             AS service,
  IFNULL(ps.request_count, 0)           AS requests,
  IFNULL(ps.amount, 0)                  AS collection,
  IFNULL(ps.tax, 0)                     AS govt_tax,
  IFNULL(ps.serviceCharge, 0)           AS service_charge,
  IFNULL(ps.net_revenue, 0)             AS revenue
FROM grid g
LEFT JOIN ps ON ps.istDate = g.istDate AND ps.service = g.service
ORDER BY g.istDate, g.service`;

const num = (v) => (v == null || Number.isNaN(Number(v)) ? 0 : Number(v));
const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const istYesterday = () => new Date(Date.now() + 5.5 * 3600 * 1000 - 86400000).toISOString().slice(0, 10);
const monthLabel = (month) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
// Indian FY: Jan-Mar belong to the FY that began the previous April.
const fyOf = (month) => {
  const [y, m] = month.split("-").map(Number);
  return m >= 4 ? y : y - 1;
};

function monthSpan(month) {
  const from = `${month}-01`;
  const d = new Date(`${from}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return { from, to: d.toISOString().slice(0, 10) };
}

const prevMonth = (month) => {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

// One service's grid for a single month: a header row, one row per day, then the closing TOTAL row.
// Every column is a FLOW (a per-day count or amount), so the closing row is always a sum — unlike
// the Finance export, which carries stock metrics needing a MONTH-END row instead.
//
// Cells are typed for Sheets: the date as a serial number, the month as text, figures as numbers.
// The TOTAL row's Date cell is left empty, matching the Finance convention.
function gridFor(rows, month) {
  const label = monthLabel(month);
  const values = [["Date", "Month", ...COLUMNS.map((c) => c.header)]];
  const totals = Object.fromEntries(COLUMNS.map((c) => [c.key, 0]));
  for (const r of rows) {
    const cells = COLUMNS.map((c) => {
      const v = num(r[c.key]);
      totals[c.key] += v;
      return c.int ? Math.round(v) : Number(v.toFixed(2));
    });
    values.push([dateSerial(r.istDate), label, ...cells]);
  }
  values.push(["", `${label} TOTAL`,
    ...COLUMNS.map((c) => (c.int ? Math.round(totals[c.key]) : Number(totals[c.key].toFixed(2))))]);
  return { values, totals };
}

async function findFolder(drive, parentId, name) {
  const r = await drive.files.list({
    q: `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' ` +
       `and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  return (r.data.files || [])[0]?.id || null;
}

async function ensureFolder(drive, parentId, name) {
  const found = await findFolder(drive, parentId, name);
  if (found) return found;
  const c = await drive.files.create({
    requestBody: { name, parents: [parentId], mimeType: "application/vnd.google-apps.folder" },
    fields: "id", supportsAllDrives: true,
  });
  console.log(`  created folder "${name}"`);
  return c.data.id;
}

// The FY folder, resolved and created on demand. Matched on the YEAR PAIR, never an exact string,
// so a folder someone spelt "FY 2026 -2027" by hand (as the Finance ones are) is reused instead of
// duplicated. Without this the job would break every 1 April until someone edited a map by hand.
async function fyFolderFor(drive, month) {
  const fy = fyOf(month);
  if (FY_FOLDERS[fy]) return FY_FOLDERS[fy];
  const r = await drive.files.list({
    q: `'${SUVIDHA_FOLDER}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: "files(id,name)", pageSize: 200, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  for (const f of r.data.files || []) {
    const m = /(\d{4})\s*-\s*(\d{4})/.exec(f.name || "");
    if (m && Number(m[1]) === fy) {
      FY_FOLDERS[fy] = f.id;
      return f.id;
    }
  }
  const name = `FY ${fy} - ${fy + 1}`;
  const c = await drive.files.create({
    requestBody: { name, parents: [SUVIDHA_FOLDER], mimeType: "application/vnd.google-apps.folder" },
    fields: "id", supportsAllDrives: true,
  });
  console.log(`  created Drive folder "${name}"`);
  FY_FOLDERS[fy] = c.data.id;
  return c.data.id;
}

// Trash a leftover file from the CSV era so a month folder never carries the same service twice.
async function trashLegacyCsv(drive, folderId, name) {
  const r = await drive.files.list({
    q: `'${folderId}' in parents and name = '${name}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  for (const f of r.data.files || []) {
    await drive.files.update({ fileId: f.id, requestBody: { trashed: true }, supportsAllDrives: true });
    console.log(`    trashed legacy ${name}`);
  }
}

// Create the spreadsheet or rewrite it in place. Rewriting keeps the file id, so a link someone
// saved to Border_Tax keeps working across every refresh.
//
// The tab is named for the month, so an open file says which month it belongs to without reading
// a cell. The grid is sized BEFORE the write — a new sheet defaults to 1000x26 and any write past
// that is rejected — and cleared first, so a shorter month can never leave a stale tail behind.
async function upsertSheet(drive, sheets, folderId, title, tabName, values) {
  const found = await drive.files.list({
    q: `'${folderId}' in parents and name = '${title.replace(/'/g, "\\'")}' ` +
       `and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  let id = (found.data.files || [])[0]?.id;
  const created = !id;
  if (!id) {
    const c = await drive.files.create({
      requestBody: { name: title, mimeType: "application/vnd.google-apps.spreadsheet", parents: [folderId] },
      fields: "id", supportsAllDrives: true,
    });
    id = c.data.id;
  }

  const meta = await sheets.spreadsheets.get({
    spreadsheetId: id, fields: "sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))",
  });
  const first = meta.data.sheets[0].properties;
  const sheetId = first.sheetId;
  const nRows = values.length, nCols = values[0].length;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [{
        updateSheetProperties: {
          properties: {
            sheetId, title: tabName,
            gridProperties: {
              rowCount: Math.max(nRows, first.gridProperties.rowCount),
              columnCount: Math.max(nCols, first.gridProperties.columnCount),
              frozenRowCount: 1,
            },
          },
          fields: "title,gridProperties(rowCount,columnCount,frozenRowCount)",
        },
      }],
    },
  });
  await sheets.spreadsheets.values.clear({ spreadsheetId: id, range: `'${tabName}'` });
  // RAW, never USER_ENTERED — see the header note on the Month column.
  await sheets.spreadsheets.values.update({
    spreadsheetId: id, range: `'${tabName}'!A1`,
    valueInputOption: "RAW", requestBody: { values },
  });

  const fmtReqs = [
    { repeatCell: {
        range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: "userEnteredFormat.textFormat.bold" } },
    // the closing TOTAL row
    { repeatCell: {
        range: { sheetId, startRowIndex: nRows - 1, endRowIndex: nRows },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: "userEnteredFormat.textFormat.bold" } },
    { repeatCell: {
        range: { sheetId, startRowIndex: 1, endRowIndex: nRows, startColumnIndex: 0, endColumnIndex: 1 },
        cell: { userEnteredFormat: { numberFormat: DATE_FMT } },
        fields: "userEnteredFormat.numberFormat" } },
  ];
  COLUMNS.forEach((c, i) => {
    fmtReqs.push({ repeatCell: {
      range: { sheetId, startRowIndex: 1, endRowIndex: nRows, startColumnIndex: i + 2, endColumnIndex: i + 3 },
      cell: { userEnteredFormat: { numberFormat: c.fmt } },
      fields: "userEnteredFormat.numberFormat" } });
  });
  fmtReqs.push({ autoResizeDimensions: {
    dimensions: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: nCols } } });
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: fmtReqs } });

  return created ? "created" : "updated";
}

// Refresh one month: 6 CSVs into Suvidha/FY <y> - <y+1>/<Month>/.
async function refreshMonth(month, drive, sheets) {
  const { from, to } = monthSpan(month);
  const yesterday = istYesterday();
  // Never write today or later — those days are still accumulating.
  const cutoff = to < yesterday ? to : yesterday;

  const rows = cutoff >= from ? await query(SQL, { from, to: cutoff }) : [];
  const byService = new Map(SERVICES.map((s) => [s.tag, []]));

  // Zero-fill the whole calendar month so every file spans it, then overlay what the query returned.
  const blank = (d) => Object.fromEntries([["istDate", d], ...COLUMNS.map((c) => [c.key, 0])]);
  const days = [];
  for (let d = from; d <= to; ) {
    days.push(d);
    const nd = new Date(`${d}T00:00:00Z`);
    nd.setUTCDate(nd.getUTCDate() + 1);
    d = nd.toISOString().slice(0, 10);
  }
  for (const s of SERVICES) byService.set(s.tag, days.map(blank));
  const idx = new Map(days.map((d, i) => [d, i]));
  for (const r of rows) {
    const list = byService.get(r.service);
    const i = idx.get(r.istDate);
    if (!list || i === undefined) continue;
    for (const c of COLUMNS) list[i][c.key] = num(r[c.key]);
  }

  const fyFolder = DRY ? null : await fyFolderFor(drive, month);
  const folderName = MONTH_NAMES[Number(month.slice(5, 7)) - 1];
  const monthFolder = DRY ? null : await ensureFolder(drive, fyFolder, folderName);

  let created = 0, updated = 0;
  const summary = [];
  for (const s of SERVICES) {
    const { values, totals } = gridFor(byService.get(s.tag), month);
    summary.push({ service: s.label, requests: Math.round(totals.requests),
      collection: totals.collection, revenue: totals.revenue });
    if (DRY) continue;
    ((await upsertSheet(drive, sheets, monthFolder, s.file, monthLabel(month), values)) === "created"
      ? created++ : updated++);
    await trashLegacyCsv(drive, monthFolder, s.legacyCsv);
  }

  console.log(`\n  ${monthLabel(month)}  (${from} .. ${cutoff >= from ? cutoff : "no complete day yet"})`);
  for (const r of summary) {
    console.log(`    ${r.service.padEnd(18)} req ${String(r.requests).padStart(6)}` +
      `  collection ${r.collection.toFixed(0).padStart(12)}` +
      `  revenue ${r.revenue.toFixed(0).padStart(11)}`);
  }
  if (!DRY) console.log(`    -> ${created} created, ${updated} updated`);
  return { month, created, updated, summary };
}

// Fallback scope for a bare `npm run suvidha:drive`: the current IST month, plus the previous one
// for its first CARRY_DAYS days (a month's last days can still settle just after it ends).
//
// ⚠ NOT what production uses any more. The weekly job passes [prev, current] explicitly on EVERY
// run, so the previous month is closed out on the first Monday after it ends. A CARRY_DAYS window
// is the wrong tool for a weekly cadence — a 3-day window can fall entirely between two Mondays,
// and the month would then be frozen a few days short, permanently and silently (the exact bug
// finance-daily documents at its own CARRY_DAYS).
const CARRY_DAYS = 3;
function monthsInScope(today = istToday()) {
  const month = today.slice(0, 7);
  const months = [month];
  if (Number(today.slice(8, 10)) <= CARRY_DAYS) months.push(prevMonth(month));
  return months;
}

// `monthArg` is an ARRAY of months (what weekly-sheets.js passes), a single 'YYYY-MM' string (the
// CLI), or absent (fall back to monthsInScope). The array form is what keeps the production scope
// identical to the other per-month exports and makes `?months=` on the HTTP route reach this one too.
async function refreshSuvidhaDrive(monthArg) {
  const months = Array.isArray(monthArg) ? monthArg : monthArg ? [monthArg] : monthsInScope();
  console.log(`suvidha drive export — ${months.join(", ")}${DRY ? "  [DRY]" : ""}`);
  const { drive, sheets } = DRY ? {} : clients();
  const out = [];
  for (const m of months) out.push(await refreshMonth(m, drive, sheets));
  console.log(`\ndone — ${out.length} month(s).`);
  return out;
}

// Whole-FY backfill: 1 April <fy> -> 31 March <fy+1>, skipping months that start after today.
async function backfillFY(fy) {
  const today = istToday();
  const months = [];
  for (let i = 0; i < 12; i++) {
    const m = new Date(Date.UTC(Number(fy), 3 + i, 1)).toISOString().slice(0, 7);
    if (m <= today.slice(0, 7)) months.push(m);
  }
  console.log(`suvidha drive backfill — FY ${fy}-${Number(fy) + 1}, ${months.length} month(s)${DRY ? "  [DRY]" : ""}`);
  const { drive, sheets } = DRY ? {} : clients();
  const out = [];
  for (const m of months) out.push(await refreshMonth(m, drive, sheets));

  const empty = out.filter((r) => r.summary.every((s) => !s.requests)).map((r) => r.month);
  console.log(`\ndone — ${out.length} month(s).`);
  if (empty.length) {
    console.log(`⚠ ${empty.length} month(s) hold no data at all: ${empty.join(", ")}`);
    console.log('  Suvidha completions only exist from 2026-05-13 (check services from 2026-02-06).');
  }
  return out;
}

if (require.main === module) {
  const arg = process.argv[2] || "";
  const run = /^\d{4}$/.test(arg) ? backfillFY(arg)
    : refreshSuvidhaDrive(/^\d{4}-\d{2}$/.test(arg) ? arg : undefined);
  run.catch((e) => { console.error("FATAL:", e.stack || e.message || e); process.exit(1); });
}

module.exports = { refreshSuvidhaDrive, backfillFY, SQL, SERVICES, COLUMNS, gridFor, monthsInScope };
