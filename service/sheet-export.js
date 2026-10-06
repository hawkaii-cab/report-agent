// Shared machinery for the row-level Google Sheet exports (service/b2c-trips-sheet.js,
// service/b2b-routes-sheet.js). Not used by service/b2c-sheet.js or service/gcp-sheet.js — those
// append a single aggregated row into a hand-maintained tab and have their own never-overwrite
// rules, a different problem entirely.
//
// What lives here is everything the bulk exports do identically: auth, BigQuery-value -> cell
// conversion, and the create/resize/clear/chunked-write/format sequence.
//
// ⚠ Auth is OAuth-as-user via driveClient() in service/drive.js. These exports write into MY DRIVE
// folders, and Google grants service accounts zero storage quota, so an SA cannot create a file
// there at all. That client's `drive` scope also authorises the Sheets API, so one client covers
// both. Run `node service/drive-auth.js` once if DRIVE_OAUTH_REFRESH_TOKEN is missing.
const { google } = require("googleapis");
const { driveClient } = require("./drive");

// Sheets rejects an over-large values.update payload, and the write quota is 60 requests per minute
// per user. 5,000 rows keeps each request small while staying well inside the quota.
const CHUNK_ROWS = 5000;

const MONEY_FMT = { type: "NUMBER", pattern: "#,##0.00" };
const COUNT_FMT = { type: "NUMBER", pattern: "#,##0" };
const DATETIME_FMT = { type: "DATE_TIME", pattern: "yyyy-mm-dd hh:mm" };
const DATE_FMT = { type: "DATE", pattern: "yyyy-mm-dd" };

// One Drive client and one Sheets client on the SAME identity — a spreadsheet created by that user
// is only guaranteed to be writable by that same user.
function clients() {
  const drive = driveClient();
  return { drive, sheets: google.sheets({ version: "v4", auth: drive.context._options.auth }) };
}

// BigQuery hands DATE/DATETIME/TIMESTAMP back as {value: '...'} wrappers and large INT64 as
// objects. Flatten them or every such cell lands in the sheet as '[object Object]' — same helper as
// reports/sql/analysis/export-csv.js.
const scalar = (v) => {
  if (v == null) return null;
  if (typeof v === "object") return v.value != null ? v.value : String(v);
  return v;
};

// Google Sheets serial datetime: days since 1899-12-30, time of day as the fraction. Same
// convention as dateSerial() in service/b2c-sheet.js, extended to carry a time.
// The value arrives as a BigQuery DATETIME string already shifted to IST by the SQL, so it is
// parsed as naive wall-clock components — applying a second timezone conversion here would shift
// every timestamp by another 5.5 hours.
const EPOCH = Date.UTC(1899, 11, 30);
// Whole-day serial for a bare YYYY-MM-DD. dateTimeSerial() would reject it (its regex needs a
// time part) and leave a TEXT cell that ignores its number format and sorts alphabetically.
const dateSerial = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s).trim());
  if (!m) return s;
  const [, y, mo, d] = m.map(Number);
  return (Date.UTC(y, mo - 1, d) - EPOCH) / 86400000;
};

const dateTimeSerial = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(s);
  if (!m) return s; // unparseable — keep the raw text rather than silently emptying the cell
  const [, y, mo, d, h, mi, se] = m.map(Number);
  return (Date.UTC(y, mo - 1, d, h, mi, se) - EPOCH) / 86400000;
};

// One BigQuery value -> one cell, typed per the column's `kind`. "" (not null) is what the Sheets
// API takes as "leave this cell empty".
//
// `kind` is not cosmetic: the write below is RAW, so whatever we hand Sheets is stored verbatim. A
// date passed as a string stays TEXT forever, ignores its number format and sorts alphabetically,
// so datetimes must reach the API as serial numbers and counts as real numbers.
const toCell = (raw, kind) => {
  const v = scalar(raw);
  if (v == null || v === "") return "";
  if (kind === "bool") return v ? "TRUE" : "FALSE";
  if (kind === "date") return dateSerial(v);
  if (kind === "datetime") return dateTimeSerial(String(v));
  if (kind === "num") return Number(v);
  return String(v);
};

const colLetter = (i) => {
  let s = "";
  for (let n = i + 1; n > 0; ) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

// Reuse the spreadsheet if it is already in the folder so its URL stays stable across re-runs,
// otherwise create it. Renames the first tab to `tabName` on first touch.
// Returns { id, sheetId, created }.
//
// `opts.fileId` PINS the target and skips the name lookup entirely. The default search matches
// on name AND parent, so an export whose file can legitimately end up OUTSIDE `folderId` --
// someone drags it into a subfolder -- would otherwise miss it and create an empty duplicate
// beside it instead of updating it. service/customer-data-sheet.js resolves an id and passes it
// here. `folderId` is still where the file gets created if it does not exist yet.
async function openOrCreate(drive, sheets, folderId, title, tabName, { fileId = null } = {}) {
  const found = fileId ? null : await drive.files.list({
    // Escape single quotes: an unescaped one in a title would break out of the query literal.
    q: `'${folderId}' in parents and name = '${title.replace(/'/g, "\\'")}' and trashed = false`,
    fields: "files(id, name)",
    pageSize: 10,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  let id = fileId || (found ? (found.data.files || [])[0]?.id : undefined);
  const created = !id;
  if (!id) {
    const res = await drive.files.create({
      requestBody: { name: title, mimeType: "application/vnd.google-apps.spreadsheet", parents: [folderId] },
      fields: "id",
      supportsAllDrives: true,
    });
    id = res.data.id;
  }
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: id,
    fields: "sheets(properties(title,sheetId))",
  });
  const first = meta.data.sheets[0].properties;
  if (first.title !== tabName)
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: id,
      requestBody: {
        requests: [
          { updateSheetProperties: { properties: { sheetId: first.sheetId, title: tabName }, fields: "title" } },
        ],
      },
    });
  return { id, sheetId: first.sheetId, created };
}

// Full rewrite of one tab: banner row, header row, then the data. `columns` is
// [{ key, header, kind, fmt }]; `rows` are raw BigQuery rows keyed by `column.key`.
async function writeGrid(sheets, id, sheetId, tabName, columns, rows, banner) {
  const lastCol = colLetter(columns.length - 1);

  // The grid must be sized BEFORE the write — a new sheet defaults to 1000 rows x 26 columns and any
  // write past that is rejected outright. +2 for the banner and header rows.
  const wantRows = Math.max(rows.length + 2, 2);
  const wantCols = columns.length;

  // ⚠ Resize in TWO steps, shrinking before growing. Sheets enforces its 10,000,000-cell cap against
  // the INTERMEDIATE grid, not just the final one, so asking for 387,186 rows while the sheet still
  // has the default 26 columns is rejected at 10.07M even though the target (387,186 x 13) is 5.03M.
  // Shrink-then-grow guarantees the intermediate never exceeds either endpoint.
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: id,
    fields: "sheets(properties(sheetId,gridProperties(rowCount,columnCount)))",
  });
  const cur = meta.data.sheets.find((s) => s.properties.sheetId === sheetId).properties.gridProperties;
  const resize = (r, c, extra) => ({
    updateSheetProperties: {
      properties: { sheetId, gridProperties: { rowCount: r, columnCount: c, ...extra } },
      fields: `gridProperties(rowCount,columnCount${extra ? ",frozenRowCount" : ""})`,
    },
  });
  const shrinkRows = Math.min(cur.rowCount || wantRows, wantRows);
  const shrinkCols = Math.min(cur.columnCount || wantCols, wantCols);
  const sizing = [];
  if (shrinkRows !== cur.rowCount || shrinkCols !== cur.columnCount)
    sizing.push(resize(shrinkRows, shrinkCols));
  sizing.push(resize(wantRows, wantCols, { frozenRowCount: 2 }));
  for (const req of sizing)
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [req] } });
  // Clear first so a result set that shrank cannot leave a tail of stale rows behind.
  await sheets.spreadsheets.values.clear({ spreadsheetId: id, range: `'${tabName}'` });

  const values = [
    [banner],
    columns.map((c) => c.header),
    ...rows.map((r) => columns.map((c) => toCell(r[c.key], c.kind))),
  ];
  // RAW, not USER_ENTERED: these are data, not formulas. USER_ENTERED would coerce ids that look
  // numeric and mangle any value starting with '='. toCell() has already produced real numbers and
  // date serials, which is what RAW needs to store them as values rather than text.
  for (let i = 0; i < values.length; i += CHUNK_ROWS) {
    const chunk = values.slice(i, i + CHUNK_ROWS);
    await sheets.spreadsheets.values.update({
      spreadsheetId: id,
      range: `'${tabName}'!A${i + 1}:${lastCol}${i + chunk.length}`,
      valueInputOption: "RAW",
      requestBody: { values: chunk },
    });
  }

  const requests = [
    {
      repeatCell: {
        range: { sheetId, startRowIndex: 1, endRowIndex: 2 },
        cell: { userEnteredFormat: { textFormat: { bold: true } } },
        fields: "userEnteredFormat.textFormat.bold",
      },
    },
  ];
  columns.forEach((c, i) => {
    if (!c.fmt || !rows.length) return;
    requests.push({
      repeatCell: {
        range: { sheetId, startRowIndex: 2, endRowIndex: rows.length + 2, startColumnIndex: i, endColumnIndex: i + 1 },
        cell: { userEnteredFormat: { numberFormat: c.fmt } },
        fields: "userEnteredFormat.numberFormat",
      },
    });
  });
  if (rows.length)
    requests.push({
      setBasicFilter: {
        filter: {
          range: { sheetId, startRowIndex: 1, endRowIndex: rows.length + 2, startColumnIndex: 0, endColumnIndex: columns.length },
        },
      },
    });
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests } });
}

const sheetUrl = (id) => `https://docs.google.com/spreadsheets/d/${id}`;

module.exports = {
  clients,
  scalar,
  dateTimeSerial,
  dateSerial,
  toCell,
  colLetter,
  openOrCreate,
  writeGrid,
  sheetUrl,
  MONEY_FMT,
  COUNT_FMT,
  DATETIME_FMT,
  DATE_FMT,
  CHUNK_ROWS,
};
