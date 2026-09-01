// Fill a whole financial year's columns in the "Cabswale Financials Monthly" sheet from the metric
// CSVs already sitting in that year's Drive folder.
//
//   npm run finance:backfill -- 2025                 FY 2025-26 (April 2025 … March 2026)
//   FINANCE_BACKFILL_DRY=true npm run finance:backfill -- 2025    print the plan, write nothing
//   FINANCE_BACKFILL_FORCE=true …                    also overwrite cells that already hold a value
//   FINANCE_BACKFILL_CREATE=true …                   also add a column for a month the sheet lacks
//
// ⚠ READS THE DRIVE CSVs, RECOMPUTES NOTHING. The FY folder is the published record of that year;
// re-deriving the months from BigQuery could quietly disagree with it (several metrics come from
// live tables that have moved on since — see the Subscription Advance and Wallet Balance notes in
// service/finance-daily.js). Whatever the folder published is what lands in the sheet.
//
// ⚠ THE YEAR FILES ARE ALREADY GROUPED INTO MONTH BLOCKS, each closed by a `,<Month YYYY> TOTAL,<v>`
// row — and for the STOCK metrics by `,<Month YYYY> MONTH-END,<v>` instead, because summing a daily
// balance is meaningless. This reads those published closing rows rather than re-adding the daily
// column, exactly as service/finance-split-months.js does, so the sheet cannot disagree with the
// file it came from. A month with no closing row falls back to summing (flows) or last non-zero
// (stocks) and says so.
//
// ⚠ NON-EMPTY CELLS ARE LEFT ALONE unless FINANCE_BACKFILL_FORCE=true. Six rows in this sheet are
// hand-maintained (Vendor Advanced Collection + the five Rahul rows) and are never in ROW_MAP, but a
// human may also have typed a figure into a derived row; a backfill must not silently replace it.
//
// The sheet contract — which row holds which metric, and how a month's column is found or created —
// lives in service/finance-daily.js and is imported, never re-declared here.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const { clients } = require("./sheet-export");
const { METRICS } = require("./finance-fy-export");
const {
  fyFolderFor, findMonthColumn, readHeaders, ensureMonthColumn, tabSheetId,
  monthLabel, colLetter, ROW_MAP, STOCK, SHEET_ID, TAB,
} = require("./finance-daily");

const DRY = process.env.FINANCE_BACKFILL_DRY === "true";
const FORCE = process.env.FINANCE_BACKFILL_FORCE === "true";
const CREATE = process.env.FINANCE_BACKFILL_CREATE === "true";

const FIELD_TO_FILE = new Map(METRICS.map(([name, field]) => [field, `${name}.csv`]));

// The 12 months of an Indian FY, April first.
const fyMonths = (fy) =>
  Array.from({ length: 12 }, (_, i) => {
    const m = 4 + i;
    return m <= 12 ? `${fy}-${String(m).padStart(2, "0")}` : `${fy + 1}-${String(m - 12).padStart(2, "0")}`;
  });

const num = (v) => {
  const n = Number(String(v == null ? "" : v).replace(/[₹,\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

// One whole-year CSV -> { "2025-04": value, … }, taking each month's published closing row.
// `label` maps "April 2025" back to "2025-04"; anything unparseable is ignored rather than guessed.
function closingByMonth(text, field, monthOf) {
  const closing = new Map();
  const daily = new Map(); // fallback material, only used if a block has no closing row
  for (const line of String(text).split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const parts = line.split(",");
    if (parts.length < 3) continue;
    const [date, rawLabel, value] = parts;
    const suffix = /\s+(TOTAL|MONTH-END)$/.exec(rawLabel || "");
    const month = monthOf(String(rawLabel || "").replace(/\s+(TOTAL|MONTH-END)$/, "").trim());
    if (!month) continue;
    if (suffix) { closing.set(month, num(value)); continue; }
    if (!daily.has(month)) daily.set(month, []);
    daily.get(month).push(num(value));
  }
  const stock = STOCK.has(field);
  for (const [month, values] of daily) {
    if (closing.has(month)) continue;
    // No published closing row: reproduce the rule the file itself uses — sum for a flow, last
    // non-zero for a stock — and let the caller report it.
    const v = stock ? [...values].reverse().find((x) => x) || 0 : values.reduce((a, b) => a + b, 0);
    closing.set(month, v);
    closing.set(`${month}:derived`, true);
  }
  return closing;
}

async function downloadCsv(drive, folderId, name) {
  const r = await drive.files.list({
    q: `'${folderId}' in parents and name = '${name.replace(/'/g, "\\'")}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (r.data.files || [])[0]?.id;
  if (!id) return null;
  const d = await drive.files.get({ fileId: id, alt: "media", supportsAllDrives: true }, { responseType: "text" });
  return String(d.data);
}

async function backfillFinancialYear(fyArg) {
  const fy = Number(fyArg || process.argv[2] || process.env.FINANCE_BACKFILL_FY);
  if (!Number.isInteger(fy) || fy < 2020 || fy > 2100)
    throw new Error(`bad FY "${fyArg || process.argv[2]}" — pass the starting year, e.g. 2025 for FY 2025-26`);

  const months = fyMonths(fy);
  const labelToMonth = new Map(months.map((m) => [monthLabel(m), m]));
  const monthOf = (label) => labelToMonth.get(String(label).trim()) || null;

  console.log(`Financials sheet backfill — FY ${fy}-${fy + 1} (${monthLabel(months[0])} … ${monthLabel(months[11])})`);
  console.log(`  source: the FY folder's metric CSVs${FORCE ? "" : "; existing values are kept"}`);

  const { drive, sheets } = clients();
  const fyFolder = await fyFolderFor(drive, `${fy}-04`);

  // ── read every metric the sheet knows about ──
  const values = new Map(); // field -> Map(month -> value)
  const missingFiles = [];
  const derived = [];
  for (const [, [, field]] of Object.entries(ROW_MAP)) {
    const file = FIELD_TO_FILE.get(field);
    if (!file) { missingFiles.push(`${field} (no CSV is produced for it)`); continue; }
    const text = await downloadCsv(drive, fyFolder, file);
    if (text == null) { missingFiles.push(`${file} (not in the FY folder)`); continue; }
    const byMonth = closingByMonth(text, field, monthOf);
    values.set(field, byMonth);
    for (const m of months) if (byMonth.get(`${m}:derived`)) derived.push(`${file} ${m}`);
  }
  console.log(`  ${values.size} of ${Object.keys(ROW_MAP).length} sheet rows have a CSV`);
  for (const m of missingFiles) console.warn(`     ! skipped: ${m}`);
  if (derived.length) console.warn(`     ! no published closing row, value derived: ${derived.join(", ")}`);

  // ── the sheet: labels, headers, and what is already there ──
  const labels = await sheets.spreadsheets.values.get({ spreadsheetId: SHEET_ID, range: `'${TAB}'!A1:A60` });
  const colA = labels.data.values || [];
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

  let headers = await readHeaders(sheets);
  const grid = await sheets.spreadsheets.values.get({
    spreadsheetId: SHEET_ID, range: `'${TAB}'!A1:BZ60`, valueRenderOption: "UNFORMATTED_VALUE",
  });
  const cells = grid.data.values || [];

  const updates = [];
  const skipped = [];
  const occupied = [];
  const perMonth = [];

  for (const month of months) {
    let colIdx = findMonthColumn(headers, month);
    if (colIdx === -1) {
      // ⚠ A MISSING COLUMN IS SKIPPED, NOT CREATED. Creating columns is the daily job's business,
      // for months that are just starting. A past month with no column is usually a month that
      // predates the business — FY 2024-25 has no April/May/June 2024 columns and no data for them
      // either — so inventing one would add an empty column nobody asked for. CREATE=true opts in.
      if (!CREATE) { skipped.push(`${monthLabel(month)}: no column in the sheet — skipped (set FINANCE_BACKFILL_CREATE=true to add one)`); continue; }
      if (DRY) { skipped.push(`${monthLabel(month)}: no column (would be created)`); continue; }
      ({ colIdx } = await ensureMonthColumn(sheets, month, await tabSheetId(sheets)));
      headers = await readHeaders(sheets); // an insert shifts every column to its right
    }
    const col = colLetter(colIdx);
    let wrote = 0;

    for (const [rowStr, [label, field]] of Object.entries(ROW_MAP)) {
      const row = Number(rowStr);
      // Same guard as the daily job: a row whose label has moved is skipped, never overwritten.
      if (norm((colA[row - 1] || [])[0]) !== norm(label)) {
        skipped.push(`row ${row}: expected "${label}", found "${(colA[row - 1] || [])[0] || ""}"`);
        continue;
      }
      const v = values.get(field)?.get(month);
      if (v === undefined) continue;
      const existing = (cells[row - 1] || [])[colIdx];
      if (!FORCE && existing !== undefined && existing !== "") {
        occupied.push(`${col}${row} (${label}, ${monthLabel(month)}) = ${existing}`);
        continue;
      }
      updates.push({ range: `'${TAB}'!${col}${row}`, values: [[Number(v.toFixed(2))]] });
      wrote++;
    }
    perMonth.push(`${monthLabel(month).padEnd(15)} ${col.padStart(2)}  ${String(wrote).padStart(2)} cells`);
  }

  for (const line of perMonth) console.log(`     ${line}`);
  if (occupied.length) {
    console.log(`  ${occupied.length} cell(s) already had a value and were kept${FORCE ? " — FORCE is on, they WILL be overwritten" : ""}:`);
    for (const o of occupied.slice(0, 10)) console.log(`     · ${o}`);
    if (occupied.length > 10) console.log(`     · … and ${occupied.length - 10} more`);
  }
  for (const s of new Set(skipped)) console.warn(`     ! ${s}`);
  console.log(`  ${updates.length} cell(s) to write`);

  if (DRY) { console.log("dry run — nothing written"); return { dry: true, fy, cells: updates.length }; }
  if (!updates.length) { console.log("nothing to write"); return { fy, cells: 0 }; }

  // One batch: 12 columns x ~31 rows is a single request, well inside the payload limit.
  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SHEET_ID,
    requestBody: { valueInputOption: "RAW", data: updates },
  });
  console.log(`done — ${updates.length} cells written into FY ${fy}-${fy + 1}`);
  return { fy, cells: updates.length };
}

if (require.main === module) {
  backfillFinancialYear().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { backfillFinancialYear, fyMonths, closingByMonth };
