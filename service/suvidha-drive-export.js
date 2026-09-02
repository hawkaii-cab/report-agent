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
// Layout, mirroring Finance exactly:
//   Suvidha / FY 2026 - 2027 / April / Border_Tax.csv
//
// One CSV per SERVICE, with every metric as a column:
//   Date,Month,Requests,Collection,Govt_Tax,Service_Charge,Revenue,Refund_Requests,Refund_Amount
//   2026-06-01,June 2026,412,285340.00,241900.00,43440.00,36813.56,18,4210.00
//   ,June 2026 TOTAL,11840,8134500.00,6892000.00,1242400.00,1052881.36,540,128300.00
// Full calendar months, zero-filled, ascending within the month.
//
// ⚠ A NEW MONTH NEEDS NO HUMAN, exactly as in finance-daily: the month folder is created on the
// 1st, and the FY folder each 1 April (see fyFolderFor). Runs inside the 04:00 IST job.
//
// ⚠ DATA GOES UP TO YESTERDAY IST, NEVER TODAY. Today is still accumulating, so including it would
// make figures fall as often as they rise. Days after yesterday are written as 0.00 so each file
// still spans the full calendar month.
//
// ⚠ TWO OF THE SIX SERVICES CANNOT CARRY DATA, and their files are written as all-zero on purpose
// rather than omitted, so the folder always holds the same six names. Verified 2026-09-02:
// businessDataset.SuvidhaStateTaxCheck (7,194 rows) and SuvidhaChallanCheck (7,123 rows) have
// `completedAt` NULL on EVERY row, and v_suvidha_per_service_daily filters on
// `completedAt IS NOT NULL`, so neither service has ever produced a single day of data. A zero in
// State_Tax_Check.csv or Challan_Check.csv therefore means "this service records no completions",
// NOT "nothing happened". Their revenue is still visible in the Suvidha report's Direct Challan
// Check bucket, which reads businessDataset.Payments instead.
//
// ⚠ REFUND COLUMNS ARE BLANK-ZERO FOR THE TWO CHECK SERVICES for the same class of reason:
// v_suvidha_refund_daily covers the four PAYABLE services only (Border Tax, Challan, State Tax,
// PUC). See SUVIDHA_LOGIC.md §10.
//
// ⚠ COMPLETIONS ONLY EXIST FROM 2026-05-13. Every Suvidha completion source starts then — even
// production.borderTaxRequests, whose rows go back to 2026-02-06, has completedAt populated only
// from 2026-05-13. Refunds go back further (border tax from 2026-02-10) because they read Wallet
// and paymentsV2, not the Suvidha* mirrors. So a month before May 2026 is genuinely empty apart
// from refunds; the run prints per-service coverage so this is never silent.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const { query } = require("../reports/lib");
const { clients } = require("./sheet-export");

const DRY = process.env.SUVIDHA_DRIVE_DRY === "true";
const SUVIDHA_FOLDER = process.env.SUVIDHA_DRIVE_FOLDER_ID || "1QOtTHUwlRPAh0E2IVVWATlHSEMc9tURL";

const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];

// Cache of FY folder ids discovered at runtime. Empty on purpose — nothing exists in the Suvidha
// folder yet, so every FY is resolved by name or created. Same year-pair matching as finance-daily,
// so a hand-made folder spelt "FY 2026 -2027" is reused rather than duplicated.
const FY_FOLDERS = {};

// The six services, in file order. `refundTag` maps to v_suvidha_refund_daily's own service tag
// (it calls challan_requests "challan"); null means the service has no refund rail.
const SERVICES = [
  { tag: "border_tax",       file: "Border_Tax.csv",       label: "Border Tax",       refundTag: "border_tax" },
  { tag: "challan_requests", file: "Challan_Requests.csv", label: "Challan Requests", refundTag: "challan" },
  { tag: "state_tax",        file: "State_Tax.csv",        label: "State Tax",        refundTag: "state_tax" },
  { tag: "puc",              file: "PUC.csv",              label: "PUC",              refundTag: "puc" },
  { tag: "state_tax_check",  file: "State_Tax_Check.csv",  label: "State Tax Check",  refundTag: null },
  { tag: "challan_check",    file: "Challan_Check.csv",    label: "Challan Check",    refundTag: null },
];

// Column order inside each service CSV. `int` columns are whole counts, the rest money to 2dp.
const COLUMNS = [
  { key: "requests",        header: "Requests",        int: true },
  { key: "collection",      header: "Collection" },
  { key: "govt_tax",        header: "Govt_Tax" },
  { key: "service_charge",  header: "Service_Charge" },
  { key: "revenue",         header: "Revenue" },
  { key: "refund_requests", header: "Refund_Requests", int: true },
  { key: "refund_amount",   header: "Refund_Amount" },
];

// One row per IST day per service for the whole month, zero-filled from a day x service grid so a
// service with no activity still gets a full set of dated rows.
//
// The two views are joined, never unioned: v_suvidha_per_service_daily buckets a COMPLETION by
// completedAt, v_suvidha_refund_daily buckets a REFUND by its refund event. They are different
// bases on purpose (SUVIDHA_LOGIC.md §10.2b) and cannot describe the same request, because the
// refund view drops any refund whose request also completed.
const SQL = `
WITH days AS (
  SELECT d AS istDate FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@from), DATE(@to))) d
),
svc AS (
  SELECT s AS service, r AS refund_service FROM UNNEST([
    STRUCT('border_tax' AS s, 'border_tax' AS r),
    STRUCT('challan_requests', 'challan'),
    STRUCT('state_tax', 'state_tax'),
    STRUCT('puc', 'puc'),
    STRUCT('state_tax_check', CAST(NULL AS STRING)),
    STRUCT('challan_check', CAST(NULL AS STRING))
  ])
),
grid AS (SELECT d.istDate, s.service, s.refund_service FROM days d CROSS JOIN svc s),
ps AS (
  SELECT istDate, service, request_count, amount, tax, serviceCharge, net_revenue
  FROM \`bwi-cabswalle.reporting.v_suvidha_per_service_daily\`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
),
rf AS (
  SELECT istDate, service, refund_count, refund_amount
  FROM \`bwi-cabswalle.reporting.v_suvidha_refund_daily\`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
)
SELECT
  CAST(g.istDate AS STRING)             AS istDate,
  g.service                             AS service,
  IFNULL(ps.request_count, 0)           AS requests,
  IFNULL(ps.amount, 0)                  AS collection,
  IFNULL(ps.tax, 0)                     AS govt_tax,
  IFNULL(ps.serviceCharge, 0)           AS service_charge,
  IFNULL(ps.net_revenue, 0)             AS revenue,
  IFNULL(rf.refund_count, 0)            AS refund_requests,
  IFNULL(rf.refund_amount, 0)           AS refund_amount
FROM grid g
LEFT JOIN ps ON ps.istDate = g.istDate AND ps.service = g.service
LEFT JOIN rf ON rf.istDate = g.istDate AND rf.service = g.refund_service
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

// One service's CSV for a single month: daily rows then the closing TOTAL row.
// Every column is a FLOW (a per-day count or amount), so the closing row is always a sum —
// unlike the Finance export, which carries stock metrics needing a MONTH-END row instead.
function csvFor(rows, month) {
  const label = monthLabel(month);
  const out = [["Date", "Month", ...COLUMNS.map((c) => c.header)].join(",")];
  const totals = Object.fromEntries(COLUMNS.map((c) => [c.key, 0]));
  for (const r of rows) {
    const cells = COLUMNS.map((c) => {
      const v = num(r[c.key]);
      totals[c.key] += v;
      return c.int ? String(Math.round(v)) : v.toFixed(2);
    });
    out.push([r.istDate, label, ...cells].join(","));
  }
  out.push(["", `${label} TOTAL`,
    ...COLUMNS.map((c) => (c.int ? String(Math.round(totals[c.key])) : totals[c.key].toFixed(2)))].join(","));
  return { text: out.join("\n") + "\n", totals };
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

// Create the file or overwrite it in place. Overwriting keeps the file id, so a link someone
// saved to Border_Tax.csv keeps working across every refresh.
async function upsertCsv(drive, folderId, name, text) {
  const r = await drive.files.list({
    q: `'${folderId}' in parents and name = '${name}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (r.data.files || [])[0]?.id;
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

// Refresh one month: 6 CSVs into Suvidha/FY <y> - <y+1>/<Month>/.
async function refreshMonth(month, drive) {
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
    const { text, totals } = csvFor(byService.get(s.tag), month);
    summary.push({ service: s.label, requests: Math.round(totals.requests),
      collection: totals.collection, revenue: totals.revenue,
      refunds: Math.round(totals.refund_requests), refunded: totals.refund_amount });
    if (DRY) continue;
    ((await upsertCsv(drive, monthFolder, s.file, text)) === "created" ? created++ : updated++);
  }

  console.log(`\n  ${monthLabel(month)}  (${from} .. ${cutoff >= from ? cutoff : "no complete day yet"})`);
  for (const r of summary) {
    console.log(`    ${r.service.padEnd(18)} req ${String(r.requests).padStart(6)}` +
      `  collection ${r.collection.toFixed(0).padStart(10)}` +
      `  revenue ${r.revenue.toFixed(0).padStart(9)}` +
      `  refunds ${String(r.refunds).padStart(5)} / ${r.refunded.toFixed(0).padStart(8)}`);
  }
  if (!DRY) console.log(`    -> ${created} created, ${updated} updated`);
  return { month, created, updated, summary };
}

// Months the daily job refreshes: the current IST month, plus the previous one for its first
// CARRY_DAYS days (a month's last days can still settle just after it ends).
const CARRY_DAYS = 3;
function monthsInScope(today = istToday()) {
  const month = today.slice(0, 7);
  const months = [month];
  if (Number(today.slice(8, 10)) <= CARRY_DAYS) months.push(prevMonth(month));
  return months;
}

async function refreshSuvidhaDrive(monthArg) {
  const months = monthArg ? [monthArg] : monthsInScope();
  console.log(`suvidha drive export — ${months.join(", ")}${DRY ? "  [DRY]" : ""}`);
  const { drive } = DRY ? { drive: null } : clients();
  const out = [];
  for (const m of months) out.push(await refreshMonth(m, drive));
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
  const { drive } = DRY ? { drive: null } : clients();
  const out = [];
  for (const m of months) out.push(await refreshMonth(m, drive));

  const empty = out.filter((r) => r.summary.every((s) => !s.requests && !s.refunds)).map((r) => r.month);
  console.log(`\ndone — ${out.length} month(s).`);
  if (empty.length) {
    console.log(`⚠ ${empty.length} month(s) hold no data at all: ${empty.join(", ")}`);
    console.log('  Suvidha completions only exist from 2026-05-13 and refunds from 2026-02-10.');
  }
  return out;
}

if (require.main === module) {
  const arg = process.argv[2] || "";
  const run = /^\d{4}$/.test(arg) ? backfillFY(arg)
    : refreshSuvidhaDrive(/^\d{4}-\d{2}$/.test(arg) ? arg : undefined);
  run.catch((e) => { console.error("FATAL:", e.stack || e.message || e); process.exit(1); });
}

module.exports = { refreshSuvidhaDrive, backfillFY, SQL, SERVICES, COLUMNS, csvFor, monthsInScope };
