// Suvidha refunds + completions, last 30 IST days — one CSV in out/ and one Google Sheet in Drive.
//
//   npm run sheet:refunds                       last 30 complete IST days (through yesterday)
//   REFUND_DAYS=60 npm run sheet:refunds        a longer window
//   REFUND_FROM=2026-08-02 REFUND_TO=2026-08-31 npm run sheet:refunds     an explicit window
//   REFUND_DRY=true npm run sheet:refunds       print + write the CSV, create no Sheet
//
// Layout: a daily block (refund ₹ and completed count per service), then a category-wise refund
// summary, then a category-wise completed summary.
//
// ⚠ THREE REFUND RAILS, AND CHALLAN DOES NOT USE THE OTHERS. Verified 2026-09-01:
//   1. WALLET  — businessDataset.Wallet, category='suvidha', type='credit', refund=TRUE. Money put
//      back into the driver's wallet. Carries an exact refund timestamp, so it is dated by that.
//   2. GATEWAY — production.paymentsV2, referenceSource='suvidha', refundedAmount>0 (PAISE, /100).
//      Money returned to the original UPI/card. Has NO refund timestamp, so each refund is dated by
//      its request's updatedAt (when status became 'refunded'), falling back to the payment date.
//   3. CHALLAN — businessDataset.SubChallanRequests, subStatus='refunded', by updatedAt.
//
// ⚠ CHALLAN MUST NOT BE TAKEN FROM paymentsV2 — that column is wrong for it. A challan request pays
// for MANY sub-challans at once, and refundedAmount was written as the FULL payment amount once per
// refunded sub-challan. Worked example (2026-08-18, vehicle HR55AC0985): one ₹34,028 payment covering
// 18 challans, of which 13 completed, 1 stayed processing and 4 were refunded. The driver got back
// ₹8,926 — but paymentsV2 recorded ₹1,36,112, exactly 4 × ₹34,028. Reading the sub-challan rows
// instead gives ₹38,599 for the month against ₹1,75,767 raw / ₹69,757 even after capping each row at
// the amount paid. The payment's `amount` IS trustworthy: it equals the sum of its sub-challans'
// amountBreakdown_totalAmount on all 15 refunded requests, which is how the bug was proved.
//
// ⚠ The other three services are safe on paymentsV2 — zero rows there refund more than was paid —
// and the two rails do not overlap: every driver+day+service+amount collision (55 of them) was a
// driver with 2+ refunded requests that day, never the same refund counted twice. PUC reconciles
// exactly: 162 refunded requests = 86 wallet + 76 gateway.
//
// ⚠ businessDataset.Suvidha* CANNOT be used here. Those tables hold COMPLETED rows only (no refund,
// status or cancellation column; every row has a non-NULL completedAt), and SuvidhaChallanRequests /
// SuvidhaChallanCheck are dead besides — the former stops at 2026-07-17, the latter has completedAt
// NULL on all 7,123 rows. Completions therefore come from the production request tables, and challan
// completions from SubChallanRequests.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const { clients } = require("./sheet-export");

const DRY = process.env.REFUND_DRY === "true";
const DAYS = Number(process.env.REFUND_DAYS || 30);
const FOLDER_ID = process.env.REFUND_FOLDER_ID || "1V9yZpBF8T7oXsFg-diHENd5xYYOPW7Cm";

// Display name -> the key each source uses for that service.
const SERVICES = [
  { label: "Border Tax", key: "borderTaxRequests" },
  { label: "Challan", key: "challanRequestsV2" },
  { label: "State Tax", key: "stateTaxRequests" },
  { label: "PUC", key: "pucRequests" },
];

const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const val = (v) => (v && v.value !== undefined ? v.value : v);

const SQL = `
WITH
-- rail 1: wallet refund credits (exact refund timestamp)
wallet AS (
  SELECT subcategory AS svc, DATE(createdAt,'Asia/Kolkata') AS d, amount AS amt
  FROM \`bwi-cabswalle.businessDataset.Wallet\`
  WHERE category = 'suvidha' AND type = 'credit' AND refund = TRUE
    AND driverId NOT IN (SELECT driverId FROM \`bwi-cabswalle.businessDataset.TestingDriverId\`)),
-- refunded requests, used only to DATE a gateway refund (paymentsV2 has no refund timestamp)
req AS (
  SELECT 'borderTaxRequests' AS svc, docId, updatedAt FROM \`bwi-cabswalle.production.borderTaxRequests\` WHERE LOWER(status) = 'refunded'
  UNION ALL SELECT 'stateTaxRequests', docId, updatedAt FROM \`bwi-cabswalle.production.stateTaxRequests\` WHERE LOWER(status) = 'refunded'
  UNION ALL SELECT 'pucRequests', docId, updatedAt FROM \`bwi-cabswalle.production.pucRequests\` WHERE LOWER(status) = 'refunded'),
-- rail 2: gateway refunds. Challan is EXCLUDED here on purpose — see the header note.
gateway AS (
  SELECT JSON_VALUE(p.notes,'$.subType') AS svc,
         DATE(COALESCE(r.updatedAt, p.createdAt),'Asia/Kolkata') AS d,
         p.refundedAmount / 100 AS amt
  FROM \`bwi-cabswalle.production.paymentsV2\` p
  LEFT JOIN req r ON r.docId = JSON_VALUE(p.notes,'$.driverUtilityDocId') AND r.svc = JSON_VALUE(p.notes,'$.subType')
  WHERE p.referenceSource = 'suvidha' AND p.refundedAmount > 0
    AND JSON_VALUE(p.notes,'$.subType') != 'challanRequestsV2'),
-- rail 3: challan, from the sub-challan ledger
challan AS (
  SELECT 'challanRequestsV2' AS svc, DATE(updatedAt,'Asia/Kolkata') AS d, amountBreakdown_totalAmount AS amt
  FROM \`bwi-cabswalle.businessDataset.SubChallanRequests\`
  WHERE LOWER(subStatus) = 'refunded'),
refunds AS (SELECT * FROM wallet UNION ALL SELECT * FROM gateway UNION ALL SELECT * FROM challan),
-- completions: production tables by completedAt; challan from the sub-challan ledger by updatedAt
completions AS (
  SELECT 'borderTaxRequests' AS svc, DATE(completedAt,'Asia/Kolkata') AS d FROM \`bwi-cabswalle.production.borderTaxRequests\` WHERE LOWER(status) = 'completed' AND completedAt IS NOT NULL
  UNION ALL SELECT 'stateTaxRequests', DATE(completedAt,'Asia/Kolkata') FROM \`bwi-cabswalle.production.stateTaxRequests\` WHERE LOWER(status) = 'completed' AND completedAt IS NOT NULL
  UNION ALL SELECT 'pucRequests', DATE(completedAt,'Asia/Kolkata') FROM \`bwi-cabswalle.production.pucRequests\` WHERE LOWER(status) = 'completed' AND completedAt IS NOT NULL
  UNION ALL SELECT 'challanRequestsV2', DATE(updatedAt,'Asia/Kolkata') FROM \`bwi-cabswalle.businessDataset.SubChallanRequests\` WHERE LOWER(subStatus) = 'completed'),
r AS (SELECT d, svc, ROUND(SUM(amt), 2) AS refund_amt, COUNT(*) AS refund_n FROM refunds WHERE d BETWEEN @from AND @to GROUP BY 1, 2),
c AS (SELECT d, svc, COUNT(*) AS completed_n FROM completions WHERE d BETWEEN @from AND @to GROUP BY 1, 2)
SELECT COALESCE(r.d, c.d) AS d, COALESCE(r.svc, c.svc) AS svc,
       IFNULL(r.refund_amt, 0) AS refund_amt, IFNULL(r.refund_n, 0) AS refund_n, IFNULL(c.completed_n, 0) AS completed_n
FROM r FULL OUTER JOIN c ON c.d = r.d AND c.svc = r.svc
ORDER BY d, svc`;

const csvCell = (v) => {
  const s = String(v == null ? "" : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function buildRefundSheet() {
  const to = process.env.REFUND_TO || addDays(istToday(), -1);
  const from = process.env.REFUND_FROM || addDays(to, -(DAYS - 1));
  console.log(`Suvidha refunds + completions — ${from} .. ${to} (${DAYS} IST days)`);

  const rows = await query(SQL, { from, to });
  const byDay = new Map();
  for (const x of rows) {
    const d = val(x.d);
    if (!byDay.has(d)) byDay.set(d, {});
    byDay.get(d)[x.svc] = { amt: Number(x.refund_amt), n: Number(x.refund_n), done: Number(x.completed_n) };
  }

  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);

  // ── daily block ──
  const header = ["Date"];
  for (const s of SERVICES) header.push(`${s.label} Refund`, `${s.label} Refunds`, `${s.label} Completed`);
  header.push("Total Refund", "Total Refunds", "Total Completed");

  const grid = [header];
  const totals = Object.fromEntries(SERVICES.map((s) => [s.key, { amt: 0, n: 0, done: 0 }]));
  for (const d of days) {
    const day = byDay.get(d) || {};
    const line = [d];
    let tAmt = 0, tN = 0, tDone = 0;
    for (const s of SERVICES) {
      const cell = day[s.key] || { amt: 0, n: 0, done: 0 };
      line.push(cell.amt, cell.n, cell.done);
      tAmt += cell.amt; tN += cell.n; tDone += cell.done;
      totals[s.key].amt += cell.amt; totals[s.key].n += cell.n; totals[s.key].done += cell.done;
    }
    line.push(Number(tAmt.toFixed(2)), tN, tDone);
    grid.push(line);
  }
  const grand = { amt: 0, n: 0, done: 0 };
  for (const s of SERVICES) { grand.amt += totals[s.key].amt; grand.n += totals[s.key].n; grand.done += totals[s.key].done; }
  const totalRow = ["TOTAL"];
  for (const s of SERVICES) totalRow.push(Number(totals[s.key].amt.toFixed(2)), totals[s.key].n, totals[s.key].done);
  totalRow.push(Number(grand.amt.toFixed(2)), grand.n, grand.done);
  grid.push(totalRow);

  // ── category-wise refund ──
  grid.push([], ["CATEGORY-WISE REFUND"], ["Category", "Refunds", "Amount", "Share %", "Avg per refund"]);
  const ranked = [...SERVICES].sort((a, b) => totals[b.key].amt - totals[a.key].amt);
  for (const s of ranked) {
    const t = totals[s.key];
    grid.push([s.label, t.n, Number(t.amt.toFixed(2)),
      Number(((grand.amt ? (100 * t.amt) / grand.amt : 0)).toFixed(1)),
      t.n ? Number((t.amt / t.n).toFixed(2)) : 0]);
  }
  grid.push(["TOTAL", grand.n, Number(grand.amt.toFixed(2)), 100, grand.n ? Number((grand.amt / grand.n).toFixed(2)) : 0]);

  // ── category-wise completed ──
  grid.push([], ["CATEGORY-WISE COMPLETED"], ["Category", "Completed Requests", "Share %", "Refunds", "Refunds per 100 completed"]);
  for (const s of [...SERVICES].sort((a, b) => totals[b.key].done - totals[a.key].done)) {
    const t = totals[s.key];
    grid.push([s.label, t.done,
      Number(((grand.done ? (100 * t.done) / grand.done : 0)).toFixed(1)), t.n,
      t.done ? Number(((100 * t.n) / t.done).toFixed(1)) : ""]);
  }
  grid.push(["TOTAL", grand.done, 100, grand.n, grand.done ? Number(((100 * grand.n) / grand.done).toFixed(1)) : ""]);

  // ── CSV ──
  const outDir = path.join(__dirname, "..", "out");
  fs.mkdirSync(outDir, { recursive: true });
  const csvPath = path.join(outDir, `suvidha-refunds-${from}_to_${to}.csv`);
  fs.writeFileSync(csvPath, grid.map((r) => r.map(csvCell).join(",")).join("\n") + "\n");
  console.log(`  CSV -> ${csvPath}`);

  for (const s of ranked)
    console.log(`     ${s.label.padEnd(12)} refund ${String(totals[s.key].amt.toFixed(0)).padStart(9)}  (${String(totals[s.key].n).padStart(4)} refunds)   completed ${totals[s.key].done}`);
  console.log(`     ${"TOTAL".padEnd(12)} refund ${String(grand.amt.toFixed(0)).padStart(9)}  (${String(grand.n).padStart(4)} refunds)   completed ${grand.done}`);

  if (DRY) { console.log("dry run — CSV written, no Google Sheet created"); return { csvPath, dry: true }; }

  // ── Google Sheet ──
  const { drive, sheets } = clients();
  const title = `Suvidha Refunds ${from} to ${to}`;
  const found = await drive.files.list({
    q: `'${FOLDER_ID}' in parents and name = '${title.replace(/'/g, "\\'")}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  let id = (found.data.files || [])[0]?.id;
  const created = !id;
  if (!id) {
    const res = await drive.files.create({
      requestBody: { name: title, mimeType: "application/vnd.google-apps.spreadsheet", parents: [FOLDER_ID] },
      fields: "id", supportsAllDrives: true,
    });
    id = res.data.id;
  }
  const meta = await sheets.spreadsheets.get({ spreadsheetId: id, fields: "sheets(properties(sheetId,title,gridProperties))" });
  const first = meta.data.sheets[0].properties;

  // Size the grid BEFORE writing — a new sheet is 1000x26 and any write past that is rejected.
  const wantRows = grid.length + 5, wantCols = header.length + 2;
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [
        { updateSheetProperties: { properties: { sheetId: first.sheetId, title: "Refunds", gridProperties: { rowCount: Math.max(wantRows, first.gridProperties.rowCount), columnCount: Math.max(wantCols, first.gridProperties.columnCount) } }, fields: "title,gridProperties.rowCount,gridProperties.columnCount" } },
        { updateCells: { range: { sheetId: first.sheetId }, fields: "userEnteredValue" } }, // clear, so a re-run never leaves stale rows
      ],
    },
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId: id, range: "'Refunds'!A1", valueInputOption: "RAW", requestBody: { values: grid },
  });
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: id,
    requestBody: {
      requests: [
        { repeatCell: { range: { sheetId: first.sheetId, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: "userEnteredFormat.textFormat.bold" } },
        { repeatCell: { range: { sheetId: first.sheetId, startRowIndex: days.length + 1, endRowIndex: days.length + 2 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: "userEnteredFormat.textFormat.bold" } },
        { updateSheetProperties: { properties: { sheetId: first.sheetId, gridProperties: { frozenRowCount: 1, frozenColumnCount: 1 } }, fields: "gridProperties.frozenRowCount,gridProperties.frozenColumnCount" } },
        { autoResizeDimensions: { dimensions: { sheetId: first.sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: header.length } } },
      ],
    },
  });
  const url = `https://docs.google.com/spreadsheets/d/${id}`;
  console.log(`  Sheet ${created ? "created" : "updated"} -> ${url}`);
  return { csvPath, url, id, rows: grid.length };
}

if (require.main === module) {
  buildRefundSheet().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { buildRefundSheet };
