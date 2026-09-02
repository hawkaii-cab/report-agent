// Financial-year metric export: one CSV per metric into the Drive Finance/FY folder, plus a local
// summary CSV of the whole year.
//
//   npm run finance:fy -- 2025                 build FY 2025-26 (1 Apr 2025 -> 31 Mar 2026)
//   FINANCE_FY=2025 npm run finance:fy
//   FINANCE_FY_DRY=true npm run finance:fy -- 2025    write locally, upload nothing
//
// Output per metric file (matching the existing FY 2026-27 folder byte-for-byte in shape):
//   Date,Month,Value
//   2026-03-01,March 2026,12345.00      <- daily rows, ascending within the month
//   ,March 2026 TOTAL,456789.00         <- one TOTAL row per month, blank Date
// Month blocks run NEWEST FIRST (March 2026 ... April 2025). Full calendar months, zero-filled.
//
// ⚠ EVERY DEFINITION BELOW WAS REVERSE-ENGINEERED AND THEN VERIFIED against the existing
// FY 2026-27 CSVs over 2026-04-01..2026-07-31 (a settled window — the last few days of those files
// are stale because they were generated mid-month). Do not "improve" a formula without re-running
// that comparison; several obvious-looking definitions are wrong:
//   * Booking Collection is NOT businessDataset.TripsConfirmed (38/122 days differ) — it is the
//     WALLET BOOKING DEBIT, i.e. the same series as Booking Wallet Consumption.
//   * Suvidha Tax Collection is NOT v_collection_daily.suvidhaTax (121/122 days differ) — that
//     column also carries the wallet-side tax. It is suvidhaTaxPayments (the Payments side only).
//   * Suvidha Revenue is NOT v_suvidha_daily.net_revenue (3x too small) — it is the suvidha SERVICE
//     CHARGE collection / 1.18, consistent with every other stream.
//
// THE ONE RULE that governs revenue and GST, confirmed to the rupee on every stream:
//     Revenue = gross Collection / 1.18        GST = Revenue * 0.18
//
// ⚠ Data does not exist for the whole of FY 2025-26. Each source system started recording at a
// different time, so a zero is often "not recorded yet" rather than "nothing happened". The run
// prints per-metric coverage so this is never silent; see BUSINESS_REPORT_LOGIC.md section 31.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const { clients } = require("./sheet-export");

const DRY = process.env.FINANCE_FY_DRY === "true";
const OUT_DIR = process.env.FINANCE_FY_OUT || path.join(__dirname, "..", "out", "finance");

// Drive: Finance/<FY folder>. Names are exactly as they exist today, spacing included.
const FINANCE_FOLDER = process.env.FINANCE_FOLDER_ID || "1_j0XbrGzhGc_rQWnJTTsPJ3HKkZy78Km";
const FY_FOLDERS = {
  2024: "1SNhGmv2qrrjeIOt4ZXtayZsdA_xTmuvb", // "FY 2024 -2025"
  2025: "19gdnFav1Px0Zi5tT7ZhmKN05wxxyVtpK", // "FY 2025 - 2026"
  2026: "1pLWDlrJtavfSwiERHTHltSWF486_nn4U", // "FY 2026 -2027"
};

const MONTH_NAMES = ["January","February","March","April","May","June","July","August","September","October","November","December"];

// One row per IST day with every metric already resolved. Kept as a single query so all 31 series
// come from one consistent read rather than 31 separately-timed ones (which is exactly why the
// existing FY 2026-27 files disagree with each other on their last few days).
const SQL = `
WITH days AS (
  SELECT d AS istDate FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@from), DATE(@to))) d
),
col AS (
  SELECT istDate,
    SUM(amount)                                        AS collection,
    SUM(IF(category='subscription', amount, 0))        AS sub_coll,
    SUM(IF(category='wallet', amount, 0))              AS wallet_coll,
    SUM(IF(category='others', amount, 0))              AS others_coll,
    SUM(IF(category='suvidha', amount, 0))             AS suvidha_coll,
    SUM(suvidhaTaxPayments)                            AS suvidha_tax_coll
  FROM \`bwi-cabswalle.reporting.v_collection_daily\`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
  GROUP BY istDate
),
wal AS (
  SELECT DATE(createdAt,'Asia/Kolkata') AS istDate,
    SUM(IF(type='debit' AND category='booking', amount, 0)) AS booking_debit,
    SUM(IF(type='debit' AND category='suvidha', amount, 0)) AS suvidha_debit,
    SUM(IF(type='debit' AND category='others',  amount, 0)) AS others_debit,
    SUM(IF(type='debit', amount, 0))                        AS all_debit,
    SUM(IF(category='walletTopUp', amount, 0))              AS topup
  FROM \`bwi-cabswalle.businessDataset.Wallet\`
  WHERE DATE(createdAt,'Asia/Kolkata') BETWEEN DATE(@from) AND DATE(@to)
  GROUP BY istDate
),
led AS (
  SELECT istDate, lead_revenue, lead_wallet_spend, lead_purchases, lead_new_deposits
  FROM \`bwi-cabswalle.reporting.v_lead_model_daily\`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
),
mkt AS (
  SELECT istDate, google_ads, influencer
  FROM \`bwi-cabswalle.reporting.v_expense_daily\`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
),
mkt_legacy AS (
  -- ⚠ TWO marketing sources, and they do NOT overlap. \`expenses.marketingExpense\` (behind
  -- v_expense_daily) only starts 2026-04-01; the legacy \`production.expenses\` ran 2025-07-24 ..
  -- 2026-01-04 and then stopped. FY 2025-26 marketing spend therefore exists ONLY here
  -- (Rs 33,12,676 ads + Rs 6,91,000 influencer), and reading the view alone reports it as zero.
  -- Because the ranges are disjoint, preferring the view and falling back to this cannot
  -- double-count. Note the legacy table holds RAW daily amounts while the view is monthly-averaged.
  SELECT
    date AS istDate,
    google_ad_expenses AS google_ads,
    IFNULL(b2b_influencer, 0) + IFNULL(b2c_influencer, 0) AS influencer
  FROM \`bwi-cabswalle.production.expenses\`
  WHERE date BETWEEN DATE(@from) AND DATE(@to)
),
tech AS (
  SELECT istDate, google_cloud, total_tech_expense
  FROM \`bwi-cabswalle.reporting.v_tech_expense_daily\`
  WHERE istDate BETWEEN DATE(@from) AND DATE(@to)
),
bal AS (
  -- The ONLY historical source for the wallet liability. production.currentDriverBalance is a live
  -- current-state table with no history (see reports/driver-wallet-balance.js), and reconstructing
  -- the balance from the wallet ledger was tested and overstates it ~2.5x, so it is not used.
  --
  -- ⚠ GROUP BY IS LOAD-BEARING, NOT COSMETIC. ReportMetrics is keyed by (reportDate, reportName,
  -- metricKey) and driver_wallet_balance is stored under TWO reportNames — 'driver_wallet_balance'
  -- and 'year_progress' — from 2026-05-17 onward. Without this aggregation the LEFT JOIN below
  -- returns two rows per date and DOUBLES every month TOTAL in every one of the 31 files. Both rows
  -- carry the same value, so MAX is a safe collapse.
  SELECT
    reportDate AS istDate,
    MAX(value) AS driver_wallet_balance,
    -- Driver Wallet LIABILITY is the same stored metric, but only from 2026-08-17, when the card was
    -- redefined to SUM(balance) WHERE balance > 0 with test drivers excluded (see
    -- reports/driver-wallet-balance.js). Before that date the redefined figure simply did not exist,
    -- so back-filling it with the old-definition balance would invent history — hence the cutoff,
    -- which also reproduces the existing Driver_Wallet_Liability.csv (10,978,013 on 2026-08-17).
    MAX(IF(reportDate >= DATE '2026-08-17', value, NULL)) AS driver_wallet_liability
  FROM \`bwi-cabswalle.reporting.ReportMetrics\`
  WHERE metricKey = 'driver_wallet_balance'
    AND reportDate BETWEEN DATE(@from) AND DATE(@to)
  GROUP BY reportDate
),
j AS (
  SELECT
    d.istDate,
    IFNULL(col.collection, 0)                                       AS collection,
    IFNULL(col.sub_coll, 0)                                         AS sub_coll,
    IFNULL(wal.booking_debit, 0)                                    AS booking_coll,
    IFNULL(col.wallet_coll, 0)                                      AS wallet_coll,
    -- ⚠ Lead panel deposits are booked into Payments category='others' (Rs 5,000 each, from
    -- 2026-08-12) AND reported separately as Lead_Deposit_Collection. Leaving them in BOTH would
    -- double-count: through 2026-08-23 raw others was Rs 2,61,446, of which Rs 2,60,000 was 52
    -- deposits, leaving the Rs 1,446 the published sheet actually shows. Netting them off here
    -- reproduces that figure exactly. GREATEST guards a day where the deposit count outruns the
    -- payments row.
    GREATEST(IFNULL(col.others_coll, 0) - IFNULL(led.lead_new_deposits, 0) * 5000, 0) AS others_coll,
    IFNULL(col.suvidha_coll, 0)                                     AS suvidha_coll,
    IFNULL(col.suvidha_tax_coll, 0)                                 AS suvidha_tax_coll,
    IFNULL(col.suvidha_coll, 0) - IFNULL(col.suvidha_tax_coll, 0)   AS suvidha_sc_coll,
    IFNULL(led.lead_revenue, 0)                                     AS lead_coll,
    IFNULL(wal.all_debit, 0)                                        AS wallet_consumption,
    IFNULL(wal.booking_debit, 0)                                    AS booking_consumption,
    IFNULL(wal.suvidha_debit, 0)                                    AS suvidha_consumption,
    IFNULL(led.lead_wallet_spend, 0)                                AS lead_consumption,
    IFNULL(wal.others_debit, 0)                                     AS misc_consumption,
    IFNULL(mkt.google_ads, IFNULL(mkt_legacy.google_ads, 0))        AS google_ads,
    IFNULL(mkt.influencer, IFNULL(mkt_legacy.influencer, 0))        AS influencer,
    IFNULL(mkt.google_ads, IFNULL(mkt_legacy.google_ads, 0))
      + IFNULL(mkt.influencer, IFNULL(mkt_legacy.influencer, 0))    AS marketing_expense,
    IFNULL(tech.google_cloud, 0)                                    AS google_cloud,
    IFNULL(tech.total_tech_expense, 0)                              AS tech_expense,
    IFNULL(wal.topup, 0)                                            AS wallet_topup,
    IFNULL(led.lead_purchases, 0)                                   AS leads_sold_count,
    IFNULL(led.lead_new_deposits, 0) * 5000                         AS lead_deposit_collection,
    IFNULL(bal.driver_wallet_balance, 0)                            AS driver_wallet_balance,
    IFNULL(bal.driver_wallet_liability, 0)                          AS driver_wallet_liability
  FROM days d
  LEFT JOIN col  ON col.istDate  = d.istDate
  LEFT JOIN wal  ON wal.istDate  = d.istDate
  LEFT JOIN led  ON led.istDate  = d.istDate
  LEFT JOIN mkt  ON mkt.istDate  = d.istDate
  LEFT JOIN mkt_legacy ON mkt_legacy.istDate = d.istDate
  LEFT JOIN tech ON tech.istDate = d.istDate
  LEFT JOIN bal  ON bal.istDate  = d.istDate
)
SELECT
  CAST(istDate AS STRING) AS istDate,
  collection, sub_coll, booking_coll, wallet_coll, others_coll,
  suvidha_coll, suvidha_tax_coll, suvidha_sc_coll,
  -- Revenue = gross / 1.18 on every stream; Total is the sum of the four revenue-bearing streams
  -- (subscription, booking, suvidha SERVICE CHARGE, lead). Wallet top-ups and the suvidha tax
  -- pass-through are NOT revenue and are excluded.
  (sub_coll + booking_coll + suvidha_sc_coll + lead_coll) / 1.18 AS total_revenue,
  sub_coll        / 1.18 AS sub_revenue,
  booking_coll    / 1.18 AS booking_revenue,
  suvidha_sc_coll / 1.18 AS suvidha_revenue,
  lead_coll       / 1.18 AS lead_revenue,
  (sub_coll + booking_coll + suvidha_sc_coll + lead_coll) / 1.18 * 0.18 AS total_gst,
  sub_coll        / 1.18 * 0.18 AS sub_gst,
  booking_coll    / 1.18 * 0.18 AS booking_gst,
  suvidha_sc_coll / 1.18 * 0.18 AS suvidha_gst,
  lead_coll       / 1.18 * 0.18 AS lead_gst,
  wallet_consumption, booking_consumption, suvidha_consumption, lead_consumption, misc_consumption,
  marketing_expense + tech_expense AS total_expenses,
  marketing_expense, google_ads, influencer,
  tech_expense, google_cloud,
  tech_expense - google_cloud AS tools_platform,
  driver_wallet_balance,
  -- The 5 metrics the Drive FY folders carry beyond the core matrix.
  wallet_topup, leads_sold_count, lead_deposit_collection, driver_wallet_liability,
  lead_coll AS lead_collection
FROM j
ORDER BY istDate`;

// filename -> row field. Order mirrors how the metrics were requested.
const METRICS = [
  ["Collection", "collection"],
  ["Subscription_Collection", "sub_coll"],
  ["Booking_Collection", "booking_coll"],
  ["Wallet_Collection", "wallet_coll"],
  ["Others_Collection", "others_coll"],
  ["Suvidha_Collection", "suvidha_coll"],
  ["Suvidha_Tax_Collection", "suvidha_tax_coll"],
  ["Suvidha_Service_Charge_Collection", "suvidha_sc_coll"],
  ["Total_Revenue", "total_revenue"],
  ["Subscription_Revenue", "sub_revenue"],
  ["Booking_Revenue", "booking_revenue"],
  ["Suvidha_Revenue", "suvidha_revenue"],
  ["Lead_Revenue", "lead_revenue"],
  ["Total_GST", "total_gst"],
  ["Subscription_GST", "sub_gst"],
  ["Booking_GST", "booking_gst"],
  ["Suvidha_GST", "suvidha_gst"],
  ["Lead_GST", "lead_gst"],
  ["Wallet_Consumption", "wallet_consumption"],
  ["Booking_Wallet_Consumption", "booking_consumption"],
  ["Suvidha_Wallet_Consumption", "suvidha_consumption"],
  ["Lead_Wallet_Consumption", "lead_consumption"],
  ["Misc_Wallet_Consumption", "misc_consumption"],
  ["Total_Expenses", "total_expenses"],
  ["Marketing_Expenses", "marketing_expense"],
  ["Google_Ads_Expenses", "google_ads"],
  ["Influencer_Marketing_Expenses", "influencer"],
  ["Tech_Expenses", "tech_expense"],
  ["Google_Cloud_Expenses", "google_cloud"],
  ["Tools_Platform_Expenses", "tools_platform"],
  ["Driver_Wallet_Balance", "driver_wallet_balance"],
  // Present in the Drive FY folders but outside the core matrix; definitions verified against the
  // existing FY 2026-27 files (see BUSINESS_REPORT_LOGIC.md section 31).
  ["Wallet_Top_up", "wallet_topup"],
  ["Leads_Sold_count", "leads_sold_count"],
  ["Lead_Collection", "lead_collection"],
  ["Lead_Deposit_Collection", "lead_deposit_collection"],
  ["Driver_Wallet_Liability", "driver_wallet_liability"],
];

const num = (v) => {
  if (v == null) return 0;
  const n = Number(typeof v === "object" && v.value != null ? v.value : v);
  return Number.isFinite(n) ? n : 0;
};
const monthLabel = (ym) => `${MONTH_NAMES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

// Build one metric's CSV text: month blocks newest-first, days ascending inside each, TOTAL row
// after each block.
function csvFor(rows, field, monthsDesc, byMonth) {
  const out = ["Date,Month,Value"];
  for (const ym of monthsDesc) {
    const label = monthLabel(ym);
    let total = 0;
    for (const r of byMonth.get(ym)) {
      const v = num(r[field]);
      total += v;
      out.push(`${r.istDate},${label},${v.toFixed(2)}`);
    }
    out.push(`,${label} TOTAL,${total.toFixed(2)}`);
  }
  return out.join("\n") + "\n";
}

async function uploadCsv(drive, folderId, name, text) {
  const found = await drive.files.list({
    q: `'${folderId}' in parents and name = '${name}' and trashed = false`,
    fields: "files(id)", pageSize: 5, supportsAllDrives: true, includeItemsFromAllDrives: true,
  });
  const id = (found.data.files || [])[0]?.id;
  const media = { mimeType: "text/csv", body: text };
  if (id) {
    // Update in place so the file keeps its URL across re-runs.
    await drive.files.update({ fileId: id, media, supportsAllDrives: true });
    return "updated";
  }
  await drive.files.create({
    requestBody: { name, parents: [folderId], mimeType: "text/csv" },
    media, fields: "id", supportsAllDrives: true,
  });
  return "created";
}

async function exportFinancialYear(fyStartYear) {
  const fy = Number(fyStartYear || process.env.FINANCE_FY || process.argv[2]);
  if (!Number.isInteger(fy)) throw new Error("usage: npm run finance:fy -- <FY start year, e.g. 2025>");
  const from = `${fy}-04-01`;
  const to = `${fy + 1}-03-31`;
  const folderId = FY_FOLDERS[fy];
  if (!folderId) throw new Error(`no Drive folder mapped for FY ${fy}-${fy + 1}; add it to FY_FOLDERS`);

  console.log(`Financial year ${fy}-${String(fy + 1).slice(2)}  (${from} .. ${to})`);
  const rows = await query(SQL, { from, to });
  console.log(`  ${rows.length} days`);

  // Group by month, newest month first.
  const byMonth = new Map();
  for (const r of rows) {
    const ym = r.istDate.slice(0, 7);
    if (!byMonth.has(ym)) byMonth.set(ym, []);
    byMonth.get(ym).push(r);
  }
  const monthsDesc = [...byMonth.keys()].sort().reverse();

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const fyDir = path.join(OUT_DIR, `FY${fy}-${String(fy + 1).slice(2)}`);
  fs.mkdirSync(fyDir, { recursive: true });

  // Per-metric CSVs + coverage report. `days with data` is the honest signal: a metric reading 0 on
  // every day of the year is a source that had not started recording, not a real zero.
  console.log("  metric                              FY total        days>0");
  const summary = [];
  const files = [];
  for (const [name, field] of METRICS) {
    const text = csvFor(rows, field, monthsDesc, byMonth);
    fs.writeFileSync(path.join(fyDir, `${name}.csv`), text);
    files.push([name, text]);
    const vals = rows.map((r) => num(r[field]));
    const total = vals.reduce((a, b) => a + b, 0);
    const nonZero = vals.filter((v) => v !== 0).length;
    console.log(`  ${name.padEnd(34)} ${total.toFixed(2).padStart(16)}  ${String(nonZero).padStart(4)}/${rows.length}`);
    summary.push({ name, field, total, nonZero, monthly: monthsDesc.map((ym) =>
      byMonth.get(ym).reduce((a, r) => a + num(r[field]), 0)) });
  }

  // Local summary CSV: one row per metric, one column per month (chronological), then the FY total
  // and the coverage count.
  const monthsAsc = [...monthsDesc].reverse();
  const head = ["Metric", ...monthsAsc.map(monthLabel), "FY Total", "Days With Data"];
  const lines = [head.join(",")];
  for (const s of summary) {
    const monthlyAsc = [...s.monthly].reverse();
    lines.push([s.name, ...monthlyAsc.map((v) => v.toFixed(2)), s.total.toFixed(2), `${s.nonZero}/${rows.length}`].join(","));
  }
  const summaryPath = path.join(OUT_DIR, `FY${fy}-${String(fy + 1).slice(2)}_summary.csv`);
  fs.writeFileSync(summaryPath, lines.join("\n") + "\n");
  console.log(`  local files -> ${fyDir}`);
  console.log(`  summary     -> ${summaryPath}`);

  if (DRY) {
    console.log("dry run — nothing uploaded to Drive");
    return { fy, days: rows.length, summaryPath, dry: true };
  }

  const { drive } = clients();
  let created = 0, updated = 0;
  for (const [name, text] of files) {
    const what = await uploadCsv(drive, folderId, `${name}.csv`, text);
    what === "created" ? created++ : updated++;
  }
  console.log(`done — ${created} created, ${updated} updated in https://drive.google.com/drive/folders/${folderId}`);
  return { fy, days: rows.length, created, updated, summaryPath };
}

if (require.main === module) {
  exportFinancialYear().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { exportFinancialYear, SQL, METRICS, num };
