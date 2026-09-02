// Split a Drive FY finance folder's whole-year metric CSVs into per-month subfolders.
//
//   npm run finance:split                      split the FY 2026-27 folder
//   npm run finance:split -- <folderId>        split a different FY folder
//   FINANCE_SPLIT_DRY=true npm run finance:split      print the plan, write nothing
//
// Before:  FY 2026 -2027/  Collection.csv, Total_Revenue.csv, … (36 whole-year files)
// After:   FY 2026 -2027/  Collection.csv, … (UNTOUCHED)
//                          April/   Collection.csv, … (April rows only)
//                          May/ June/ July/ August/
//
// ⚠ THIS SPLITS THE EXISTING FILES — it does not recompute anything from BigQuery. That is
// deliberate: the folder holds 36 metrics but service/finance-fy-export.js only derives 31, and one
// of the other five (Driver_Wallet_Liability) has just 4 days of stored data and cannot be
// reconstructed for earlier months. Splitting keeps all 36 byte-identical to what is already there,
// so no number can silently change. Use finance-fy-export.js when you want fresh figures instead.
//
// ⚠ The source files are already grouped into month blocks, each ending in a `,<Month> TOTAL,<sum>`
// row (see BUSINESS_REPORT_LOGIC.md §31). This reads those blocks rather than re-deriving months
// from the Date column, so each month file keeps the exact TOTAL the year file published — including
// any staleness. Re-running overwrites the month files in place, so it is idempotent.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const path = require("path");
const { clients } = require("./sheet-export");

const DEFAULT_FY_FOLDER = "1pLWDlrJtavfSwiERHTHltSWF486_nn4U"; // "FY 2026 -2027"
const DRY = process.env.FINANCE_SPLIT_DRY === "true";
const HEADER = "Date,Month,Value";

// "April 2026" / "April 2026 TOTAL" / "April 2026 MONTH-END" -> "April 2026".
//
// ⚠ Two suffixes, not one. Flow metrics close each month block with `<Month> TOTAL` (the month's
// sum), but the two STOCK metrics — Driver_Wallet_Balance and Driver_Wallet_Liability — close with
// `<Month> MONTH-END` instead, because summing a daily balance would be meaningless. Stripping only
// TOTAL would treat those closing rows as a separate month and scatter them into bogus folders.
const monthKey = (label) => String(label).replace(/\s+(TOTAL|MONTH-END)$/, "").trim();
const folderName = (key) => key.split(" ")[0];

// Split one whole-year CSV into { "April 2026": "<csv text>", … }, preserving row order and the
// trailing TOTAL row of each block.
function splitByMonth(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines[0].trim() !== HEADER) throw new Error(`unexpected header: "${lines[0]}"`);
  const out = new Map();
  for (const line of lines.slice(1)) {
    const parts = line.split(",");
    if (parts.length < 3) continue;
    const key = monthKey(parts[1]);
    if (!key) continue;
    if (!out.has(key)) out.set(key, [HEADER]);
    out.get(key).push(line);
  }
  for (const [k, arr] of out) out.set(k, arr.join("\n") + "\n");
  return out;
}

async function findOrCreateFolder(drive, parentId, name) {
  const q =
    `'${parentId}' in parents and name = '${name.replace(/'/g, "\\'")}' ` +
    `and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const found = await drive.files.list({
    q, fields: "files(id,name)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (found.data.files || [])[0]?.id;
  if (id) return { id, created: false };
  const res = await drive.files.create({
    requestBody: { name, parents: [parentId], mimeType: "application/vnd.google-apps.folder" },
    fields: "id", supportsAllDrives: true,
  });
  return { id: res.data.id, created: true };
}

async function upsertCsv(drive, folderId, name, text) {
  const found = await drive.files.list({
    q: `'${folderId}' in parents and name = '${name.replace(/'/g, "\\'")}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (found.data.files || [])[0]?.id;
  const media = { mimeType: "text/csv", body: text };
  if (id) {
    await drive.files.update({ fileId: id, media, supportsAllDrives: true });
    return "updated";
  }
  await drive.files.create({
    requestBody: { name, parents: [folderId], mimeType: "text/csv" },
    media, fields: "id", supportsAllDrives: true,
  });
  return "created";
}

async function splitFinanceMonths(folderId) {
  const fyFolder = folderId || process.argv[2] || process.env.FINANCE_SPLIT_FOLDER || DEFAULT_FY_FOLDER;
  const { drive } = clients();

  const list = await drive.files.list({
    q: `'${fyFolder}' in parents and trashed = false`,
    fields: "files(id,name,mimeType)", pageSize: 200, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const csvs = (list.data.files || [])
    .filter((f) => !f.mimeType.includes("folder") && /\.csv$/i.test(f.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!csvs.length) throw new Error(`no CSVs found in folder ${fyFolder}`);
  console.log(`FY folder ${fyFolder}: ${csvs.length} whole-year files`);

  // Download and split everything first, so a bad file fails before anything is written.
  const perMonth = new Map(); // monthKey -> Map(fileName -> text)
  for (const f of csvs) {
    const res = await drive.files.get({ fileId: f.id, alt: "media", supportsAllDrives: true }, { responseType: "text" });
    let months;
    try { months = splitByMonth(String(res.data)); }
    catch (e) { throw new Error(`${f.name}: ${e.message}`); }
    for (const [key, text] of months) {
      if (!perMonth.has(key)) perMonth.set(key, new Map());
      perMonth.get(key).set(f.name, text);
    }
  }

  // Chronological: the year files run newest-month-first, so reverse to get April … August.
  const keys = [...perMonth.keys()].reverse();
  console.log(`${keys.length} month(s): ${keys.map(folderName).join(", ")}`);
  for (const k of keys) {
    const files = perMonth.get(k);
    const rows = [...files.values()].reduce((s, t) => s + t.split("\n").filter(Boolean).length - 1, 0);
    const missing = csvs.length - files.size;
    console.log(
      `  ${folderName(k).padEnd(10)} ${String(files.size).padStart(2)} files, ${String(rows).padStart(5)} data rows` +
        (missing ? `  (${missing} metric(s) absent from this month)` : "")
    );
  }

  if (DRY) {
    console.log("dry run — nothing written");
    return { dry: true, months: keys.map(folderName) };
  }

  let created = 0, updated = 0, newFolders = 0;
  for (const k of keys) {
    const name = folderName(k);
    const { id, created: madeFolder } = await findOrCreateFolder(drive, fyFolder, name);
    if (madeFolder) newFolders++;
    for (const [fileName, text] of perMonth.get(k)) {
      const what = await upsertCsv(drive, id, fileName, text);
      what === "created" ? created++ : updated++;
    }
    console.log(`  ${name} done`);
  }
  console.log(
    `done — ${newFolders} folder(s) created, ${created} file(s) created, ${updated} updated ` +
      `in https://drive.google.com/drive/folders/${fyFolder}`
  );
  return { months: keys.map(folderName), created, updated };
}

if (require.main === module) {
  splitFinanceMonths().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { splitFinanceMonths, splitByMonth };
