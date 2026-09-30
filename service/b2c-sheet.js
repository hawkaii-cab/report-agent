// B2C daily numbers -> the "B2C Report" tab of the B2C spreadsheet, newest row first.
//
// Runs inside the 04:00 IST daily job (function.js), right after the GCP cost sheet sync.
// Each run INSERTS a fresh row directly under the header for the report day and fills it,
// so the most recent day is always the top row. Re-running is safe: if the day already has
// a row, nothing is inserted and only still-empty cells are filled.
//
//   Day                      the report date (inserted at the top, newest first)
//   Currency code            "INR"
//   Cost                     NOT WRITTEN — Google Ads spend, owned by whoever maintains the ads
//                            side. `expenses.marketingExpense` is stale (NULL since 2026-08-13)
//                            and diverges from the sheet, so it is not a usable source.
//   Cost without GST         formula, = Cost / 1.18 (the sheet's own existing convention)
//   Total Trips              trips created that IST day        v_trips_daily.created_trips
//   Phone No Exchange Count  EVERY paid exchange that day      v_booking_daily.phone_exchanges
//                            (a trip unlocked by 3 drivers = 3; NOT distinct trips — owner's
//                            decision 2026-09-21, rows before that were corrected in place)
//   Phone No Exchange        that money, PRE-GST (/1.18)       v_booking_daily.booking_revenue
//   Leads Sold Count         leads bought that day             v_lead_model_daily.lead_purchases
//   Lead Sales               that money, PRE-GST (/1.18)       v_lead_model_daily.lead_revenue
//   Total Earned             formula, = Phone No Exchange + Lead Sales
//   Profit                   formula, = Total Earned - the "Cost without GST" cell, as entered
//   Subscription Revenue     Payments category='subscription' (gateway payments), pre-GST
//   Repeat % for Leads       share of THAT DAY'S leads bought by drivers who took 2+ leads that day
//   Depositors count         active panel depositors AS OF that day (deposit paid, refund not released)
//   Total Deposit Amount     that count x Rs 5,000 = the deposit float held on that day
//   Refund Count             deposits REFUNDED OUT that day    LeadAdvanceDepositPayment
//   Refund Amount            that money returned               refundMetaData_amountReleased
//
// The two Refund columns are auto-appended to the header row if the sheet does not carry them
// yet (see ensureHeaders) — nobody has to add them by hand.
//
// >> Refund = money that actually LEFT, not a refund a driver merely asked for. `status =
// 'refunded'` in the deposit-payment ledger, bucketed on `updatedAt`. This is the pair that
// reconciles with the two Deposit columns above: a depositor leaves the float on the day the
// refund is RELEASED, so Depositors count falls on exactly the days Refund Count rises.
// Requests are a different and much larger series (23 requested vs 10 paid as of 2026-09-09) and
// are deliberately NOT what these columns show — v_lead_model_daily.refund_requests holds those.
//
// >> Bucketed on the ledger row's `updatedAt`, matching reports/lead-model.js. If a refunded row
// is ever touched again its updatedAt moves forward and the refund re-dates to the later day.
// Because filled cells are never overwritten, the original day keeps its figure and the new day
// would count it too. Not observed so far; watch for it if the ledger gains a post-refund edit.
//
// ⚠ Profit subtracts the "Cost without GST" COLUMN, whatever value that cell holds — it does
// NOT compute a GST-stripped cost of its own. The sheet used to carry both a raw "Cost" and a
// derived "Cost without GST"; on 2026-08-21 it was collapsed to the single column, which the
// owner maintains. Profit is a plain `Total Earned - <that cell>`; deriving the cost inside the
// formula was tried on 2026-08-21 and reverted — do not reintroduce it.
// The formula is blanked while the cost cell is empty, so a missing ad-spend figure shows as
// blank rather than as a full day's earnings masquerading as profit.
//
// ⚠ Lead Sales here is PRE-GST; the daily business report shows Lead Sales Revenue GROSS
// (reports/lead-model.js does not divide), so this column is deliberately 1.18x smaller.
//
// Safety rules, same as service/gcp-sheet.js:
//   - a non-empty cell is NEVER overwritten (manual edits win)
//   - only rows dated on or before yesterday IST are written (today is still incomplete)
//   - self-healing: every run refills whatever is still blank, so a missed run costs nothing
//
//   B2C_SHEET_ID / B2C_SHEET_TAB   override the target (defaults below)
//   B2C_SHEET_DRY=true             print the plan, write nothing
//   REPORT_DATE=YYYY-MM-DD         override the day (default: yesterday IST)
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { google } = require("googleapis");
const { query, yesterdayIST } = require("../reports/lib");

const SPREADSHEET_ID = process.env.B2C_SHEET_ID || "1GvhA2qWGziHoGeVvTIfh30nM0DXlGt8Do0dXssKjhoY";
const TAB = process.env.B2C_SHEET_TAB || "B2C Report";
const HEADER_ROW = Number(process.env.B2C_SHEET_HEADER_ROW || 3);
const TITLE_RANGE_ROW = Number(process.env.B2C_SHEET_TITLE_ROW || 2); // "1 August 2026 - 19 August 2026"
const DRY = process.env.B2C_SHEET_DRY === "true";
const KEY_FILE = path.join(__dirname, "..", "partnersdb-service-account.json");
const GST = 1.18;
const DEPOSIT_AMOUNT = 5000; // one panel deposit, same constant as reports/lead-model.js
const CURRENCY = "INR";
const MONEY_FMT = { type: "NUMBER", pattern: "#,##0.00" }; // matches the existing "Cost without GST" column
const COUNT_FMT = { type: "NUMBER", pattern: "#,##0" };
// Stored as the percentage itself (84.21, not 0.8421); the pattern only appends the sign.
const PCT_FMT = { type: "NUMBER", pattern: '#,##0.0"%"' };
const DATE_FMT = { type: "DATE", pattern: "yyyy-mm-dd" }; // matches the existing Day column

// Per-day source numbers. Every column is event-bucketed in IST by its own view; the depositor
// count is a LEVEL reconstructed as of each day (deposit paid on/before it, refund not yet
// released), never the live `active` flag — that flag cannot rebuild a past day.
const METRICS_SQL = `
WITH days AS (
  SELECT d AS istDate FROM UNNEST(GENERATE_DATE_ARRAY(DATE(@from), DATE(@to))) d
),
-- Repeat buying, WITHIN each day. The unit is LEADS, not drivers: of all the leads sold that
-- day, what share went to a driver who bought more than one that day. A driver who takes two
-- leads on the 18th is a repeat buyer on the 18th, and BOTH of those leads count toward the
-- numerator. Denominator is the day's total lead purchases — the same number the "Leads Sold
-- Count" column carries — so the two columns always reconcile.
--
-- ⚠ NOT the same as lead_repeat_rate in reports/lead-model.js, which is a cumulative
-- driver-level ratio (share of all buyers ever who bought 2+ times, 84.85% on 2026-08-19).
-- This one is same-day and lead-weighted (84.21% on the same date: 32 of 38 leads). Different
-- questions; do not reconcile them.
day_buys AS (
  SELECT DATE(paymentDetails_at, 'Asia/Kolkata') AS istDate,
         driverDetails_id                        AS driverId,
         COUNT(*)                                AS n
  FROM \`bwi-cabswalle.businessDataset.LeadPayments\`
  WHERE paymentDetails_status = TRUE AND paymentDetails_at IS NOT NULL
  GROUP BY 1, 2
),
repeat_stats AS (
  SELECT istDate,
         SUM(n)                 AS leads_total,
         SUM(IF(n >= 2, n, 0))  AS leads_by_repeat
  FROM day_buys
  GROUP BY istDate
),
-- Deposits REFUNDED OUT on the day, from the deposit-payment ledger. Amount is the ledger's own
-- released figure, never count x 5,000 — a partial release would otherwise be reported as whole.
refunds AS (
  SELECT DATE(updatedAt, 'Asia/Kolkata')              AS istDate,
         COUNT(*)                                     AS refund_count,
         IFNULL(SUM(refundMetaData_amountReleased), 0) AS refund_amount
  FROM \`bwi-cabswalle.businessDataset.LeadAdvanceDepositPayment\`
  WHERE status = 'refunded' AND updatedAt IS NOT NULL
  GROUP BY istDate
),
dep AS (
  SELECT day.istDate,
    (SELECT COUNT(DISTINCT x.driverDetails_id)
     FROM \`bwi-cabswalle.businessDataset.LeadAdvanceDeposit\` x
     WHERE x.paymentDetails_status = TRUE
       AND DATE(x.createdAt, 'Asia/Kolkata') <= day.istDate
       AND NOT IFNULL(
             x.refundRequestDetails_refundRequestId IS NOT NULL
             AND LOWER(x.refundRequestDetails_payment) = 'completed'
             AND DATE(COALESCE(x.refundRequestDetails_updatedAt, x.refundRequestDetails_at),
                      'Asia/Kolkata') <= day.istDate, FALSE)
    ) AS active_depositors
  FROM days day
)
SELECT
  CAST(d.istDate AS STRING)                           AS istDate,
  IFNULL(t.created_trips, 0)                          AS total_trips,
  IFNULL(b.phone_exchanges, 0)                        AS px_count,
  IFNULL(b.booking_revenue, 0) / ${GST}               AS px_revenue,
  IFNULL(l.lead_purchases, 0)                         AS leads_sold,
  IFNULL(l.lead_revenue, 0) / ${GST}                  AS lead_revenue,
  IFNULL(s.subscription_revenue, 0) / ${GST}          AS subscription_revenue,
  IFNULL(dp.active_depositors, 0)                     AS depositors,
  IFNULL(dp.active_depositors, 0) * ${DEPOSIT_AMOUNT} AS deposit_amount,
  IFNULL(SAFE_DIVIDE(rs.leads_by_repeat, rs.leads_total) * 100, 0) AS repeat_pct,
  IFNULL(rf.refund_count, 0)                          AS refund_count,
  IFNULL(rf.refund_amount, 0)                         AS refund_amount
FROM days d
LEFT JOIN \`bwi-cabswalle.reporting.v_trips_daily\`      t  ON t.istDate = d.istDate
LEFT JOIN \`bwi-cabswalle.reporting.v_booking_daily\`    b  ON b.istDate = d.istDate
LEFT JOIN \`bwi-cabswalle.reporting.v_lead_model_daily\` l  ON l.istDate = d.istDate
LEFT JOIN (
  SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, SUM(amount) AS subscription_revenue
  FROM \`bwi-cabswalle.businessDataset.Payments\`
  WHERE category = 'subscription'
  GROUP BY istDate
) s ON s.istDate = d.istDate
LEFT JOIN dep dp ON dp.istDate = d.istDate
LEFT JOIN repeat_stats rs ON rs.istDate = d.istDate
LEFT JOIN refunds rf ON rf.istDate = d.istDate`;

const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;

// Google Sheets serial date: whole days since 1899-12-30. Written as a number (not a string) so
// the value never depends on the spreadsheet's locale parsing.
const dateSerial = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
};

// "2026-08-20" -> "20 August 2026", the style row 2 already uses.
const longDate = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${new Date(Date.UTC(y, m - 1, d)).toLocaleString("en-GB", { month: "long", timeZone: "UTC" })} ${y}`;
};

// Columns this script owns. `value` reads the metrics row; `formula` builds an A1 expression
// from the row number and the resolved column letters. `scaffold: true` marks the cells that
// only make sense on a brand-new row (identity + the sheet's own cost formula).
const COLUMNS = [
  { header: "Day", scaffold: true, fmt: DATE_FMT, value: (m) => dateSerial(m.istDate) },
  { header: "Currency code", scaffold: true, value: () => CURRENCY },
  // Only derived when the sheet carries BOTH cost columns. Since 2026-08-21 it carries just
  // one ("Cost without GST"), which is then an INPUT owned by the ads side, not ours to write.
  {
    header: "Cost without GST",
    scaffold: true,
    fmt: MONEY_FMT,
    onlyIf: (idx) => "Cost" in idx,
    formula: (r, C) => `=${C["Cost"]}${r}/${GST}`,
  },
  { header: "Total Trips", fmt: COUNT_FMT, value: (m) => Number(m.total_trips) },
  { header: "Phone No Exchange Count", fmt: COUNT_FMT, value: (m) => Number(m.px_count) },
  { header: "Phone No Exchange", fmt: MONEY_FMT, value: (m) => round2(m.px_revenue) },
  { header: "Leads Sold Count", fmt: COUNT_FMT, value: (m) => Number(m.leads_sold) },
  { header: "Lead Sales", fmt: MONEY_FMT, value: (m) => round2(m.lead_revenue) },
  {
    header: "Total Earned",
    fmt: MONEY_FMT,
    formula: (r, C) => `=${C["Phone No Exchange"]}${r}+${C["Lead Sales"]}${r}`,
  },
  {
    // Total Earned minus the "Cost without GST" cell EXACTLY AS ENTERED. No arithmetic on the
    // cost: the sheet owner enters that column, and Profit just subtracts it. Do not divide it
    // by 1.18 here — that was tried on 2026-08-21 and reverted the same day.
    // Blank until the ad spend is entered — an empty cost cell would otherwise read as zero
    // cost and report the whole day's earnings as profit.
    header: "Profit",
    fmt: MONEY_FMT,
    formula: (r, C) => `=IF(${C.__cost}${r}="","",${C["Total Earned"]}${r}-${C.__cost}${r})`,
  },
  { header: "Subscription Revenue", fmt: MONEY_FMT, value: (m) => round2(m.subscription_revenue) },
  { header: "Repeat % for Leads", fmt: PCT_FMT, value: (m) => round2(m.repeat_pct) },
  { header: "Depositors count", fmt: COUNT_FMT, value: (m) => Number(m.depositors) },
  { header: "Total Deposit Amount", fmt: MONEY_FMT, value: (m) => Number(m.deposit_amount) },
  // Guarded on the header existing so a DRY run against a sheet that predates these columns
  // reports a plan instead of throwing; a live run creates them first (ensureHeaders).
  {
    header: "Refund Count",
    fmt: COUNT_FMT,
    onlyIf: (idx) => "Refund Count" in idx,
    value: (m) => Number(m.refund_count),
  },
  {
    header: "Refund Amount",
    fmt: MONEY_FMT,
    onlyIf: (idx) => "Refund Amount" in idx,
    value: (m) => round2(m.refund_amount),
  },
];

// Headers this script will create if the sheet does not already carry them, in this order.
const ADDABLE = ["Refund Count", "Refund Amount"];

const colLetter = (i) => {
  if (i > 25) throw new Error(`column index ${i} beyond Z is not supported`);
  return String.fromCharCode(65 + i);
};

function sheetsClient() {
  // Local key file in dev, ADC in prod — same resolution order as reports/lib.js and gcp-sheet.js.
  // Either identity needs edit access on the spreadsheet (share it with the service account).
  const opts = { scopes: ["https://www.googleapis.com/auth/spreadsheets"] };
  if (fs.existsSync(KEY_FILE)) opts.keyFile = KEY_FILE;
  return google.sheets({ version: "v4", auth: new google.auth.GoogleAuth(opts) });
}

// Create any owned header the sheet does not carry yet, immediately right of the last used header
// cell, and copy the neighbouring header's formatting so it looks like it was always there.
// Idempotent — an existing header is left alone. Must run BEFORE readSheet, whose strict
// column check would otherwise throw on a sheet that predates these columns.
async function ensureHeaders(sheets) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId: SPREADSHEET_ID,
    range: `'${TAB}'!A${HEADER_ROW}:Z${HEADER_ROW}`,
  });
  const header = (res.data.values || [[]])[0] || [];
  const have = new Set(header.map((h) => String(h).trim()).filter(Boolean));
  const missing = ADDABLE.filter((h) => !have.has(h));
  if (!missing.length) return [];

  // Anchor on the last NON-EMPTY cell, not header.length — a trailing blank would otherwise
  // leave an unnamed gap column between the existing data and the new ones.
  let last = -1;
  header.forEach((h, i) => {
    if (String(h).trim()) last = i;
  });
  const startCol = last + 1;
  if (startCol + missing.length > 26) {
    throw new Error(`no room for ${missing.join(", ")} before column Z`);
  }
  const at = missing.map((h, i) => `${colLetter(startCol + i)}${HEADER_ROW}`).join(", ");

  if (DRY) {
    console.log(`DRY RUN — would add header(s) ${missing.join(", ")} at ${at}`);
    return []; // the COLUMNS entries are onlyIf-guarded, so the fill pass just skips them
  }

  const meta = await sheets.spreadsheets.get({
    spreadsheetId: SPREADSHEET_ID,
    fields: "sheets(properties(title,sheetId))",
  });
  const sh = (meta.data.sheets || []).find((x) => x.properties.title === TAB);
  if (!sh) throw new Error(`tab "${TAB}" not found in ${SPREADSHEET_ID}`);

  await sheets.spreadsheets.values.update({
    spreadsheetId: SPREADSHEET_ID,
    range: `'${TAB}'!${colLetter(startCol)}${HEADER_ROW}:${colLetter(startCol + missing.length - 1)}${HEADER_ROW}`,
    valueInputOption: "RAW", // a label, never a formula
    requestBody: { values: [missing] },
  });

  // Formatting only, and only after the text is in place, so the labels survive the paste.
  if (last >= 0) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: {
        requests: [
          {
            copyPaste: {
              source: {
                sheetId: sh.properties.sheetId,
                startRowIndex: HEADER_ROW - 1, endRowIndex: HEADER_ROW,
                startColumnIndex: last, endColumnIndex: last + 1,
              },
              destination: {
                sheetId: sh.properties.sheetId,
                startRowIndex: HEADER_ROW - 1, endRowIndex: HEADER_ROW,
                startColumnIndex: startCol, endColumnIndex: startCol + missing.length,
              },
              pasteType: "PASTE_FORMAT",
            },
          },
        ],
      },
    });
  }
  console.log(`added header(s) ${missing.join(", ")} at ${at}`);
  return missing;
}

// The Day column renders as yyyy-mm-dd here, but accept M/D/YYYY too so a re-formatted sheet
// keeps matching. Anything else (blank, a note, the title rows) yields null and is skipped.
function parseSheetDate(s) {
  if (s == null) return null;
  const v = String(s).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${String(m[1]).padStart(2, "0")}-${String(m[2]).padStart(2, "0")}`;
  return null;
}

// Header row + every row below it, plus the tab's numeric sheetId (needed for row inserts and
// cell-format writes).
async function readSheet(sheets) {
  const meta = await sheets.spreadsheets.get({
    spreadsheetId: SPREADSHEET_ID,
    fields: "sheets(properties(title,sheetId,gridProperties(rowCount)))",
  });
  const sh = (meta.data.sheets || []).find((s) => s.properties.title === TAB);
  if (!sh) throw new Error(`tab "${TAB}" not found in ${SPREADSHEET_ID}`);
  const { sheetId, gridProperties } = sh.properties;

  // Both renders: a cell counts as "already filled" if EITHER has content. The Profit formula
  // renders blank until the ad spend is entered, and a blank render must not be mistaken for an
  // empty cell — that would rewrite it (or clobber a manual formula) on every run.
  const range = `'${TAB}'!A${HEADER_ROW}:Z${gridProperties.rowCount}`;
  const [grid, formulaGrid] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range, valueRenderOption: "FORMATTED_VALUE" }),
    sheets.spreadsheets.values.get({ spreadsheetId: SPREADSHEET_ID, range, valueRenderOption: "FORMULA" }),
  ]);
  const rows = grid.data.values || [];
  const formulaRows = formulaGrid.data.values || [];
  const idx = {};
  (rows[0] || []).forEach((h, i) => {
    if (String(h).trim()) idx[String(h).trim()] = i;
  });
  const letters = {};
  Object.entries(idx).forEach(([h, i]) => {
    letters[h] = colLetter(i);
  });

  // Whichever cost column the sheet currently carries is what Profit subtracts. The sheet had
  // both "Cost" and a derived "Cost without GST" until 2026-08-21, when it was collapsed to the
  // single "Cost without GST" column (holding the same GST-inclusive ad spend). Resolve rather
  // than hard-require, so either shape works.
  letters.__cost = letters["Cost"] || letters["Cost without GST"];
  if (!letters.__cost) {
    throw new Error(`no cost column in row ${HEADER_ROW} — expected "Cost" or "Cost without GST"`);
  }

  const missing = COLUMNS.filter((c) => !c.onlyIf || c.onlyIf(idx))
    .map((c) => c.header)
    .filter((h) => !(h in idx));
  if (missing.length) throw new Error(`column(s) not found in row ${HEADER_ROW}: ${missing.join(", ")}`);

  // Dated rows, in sheet order (the sheet is newest-first, so index 0 is the newest).
  const dated = [];
  for (let r = 1; r < rows.length; r++) {
    const d = parseSheetDate((rows[r] || [])[0]);
    if (d) dated.push({ rowNo: HEADER_ROW + r, date: d, cells: rows[r] || [], formulas: formulaRows[r] || [] });
  }
  return { sheetId, idx, letters, dated };
}

async function syncB2cSheet(reportDate) {
  const sheets = sheetsClient();
  await ensureHeaders(sheets); // create Refund Count / Refund Amount if this sheet predates them
  const cutoff = yesterdayIST();
  const target = reportDate || process.env.REPORT_DATE || cutoff;

  let sheet = await readSheet(sheets);
  let inserted = null;

  // ── 1. Make sure the report day has a row, at the TOP ──────────────────────────────────
  // Only for a day that is actually complete, and only if it isn't already there (so a
  // re-run never duplicates the row).
  if (target <= cutoff && !sheet.dated.some((t) => t.date === target)) {
    if (DRY) {
      console.log(`DRY RUN — would insert a new row for ${target} at row ${HEADER_ROW + 1}`);
    } else {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: SPREADSHEET_ID,
        requestBody: {
          requests: [
            {
              insertDimension: {
                range: { sheetId: sheet.sheetId, dimension: "ROWS", startIndex: HEADER_ROW, endIndex: HEADER_ROW + 1 },
                inheritFromBefore: false, // take formatting from the data row below, not the header
              },
            },
          ],
        },
      });
      // The new row must carry its date before the fill pass can recognise it as a dated row.
      const rowNo = HEADER_ROW + 1;
      await sheets.spreadsheets.values.update({
        spreadsheetId: SPREADSHEET_ID,
        range: `'${TAB}'!${sheet.letters["Day"]}${rowNo}`,
        valueInputOption: "USER_ENTERED",
        requestBody: { values: [[dateSerial(target)]] },
      });
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: SPREADSHEET_ID,
        requestBody: {
          requests: [
            {
              repeatCell: {
                range: {
                  sheetId: sheet.sheetId,
                  startRowIndex: rowNo - 1,
                  endRowIndex: rowNo,
                  startColumnIndex: sheet.idx["Day"],
                  endColumnIndex: sheet.idx["Day"] + 1,
                },
                cell: { userEnteredFormat: { numberFormat: DATE_FMT } },
                fields: "userEnteredFormat.numberFormat",
              },
            },
          ],
        },
      });
      inserted = target;
      sheet = await readSheet(sheets); // row numbers below have all shifted by one
      console.log(`inserted row ${rowNo} for ${target}`);
    }
  }

  // ── 2. Fill every still-empty cell on every complete day ───────────────────────────────
  const targets = sheet.dated.filter((t) => t.date <= cutoff);
  if (!targets.length) {
    console.log(`no dated rows on or before ${cutoff} — nothing to do`);
    return { inserted, written: 0, skipped: 0, days: 0 };
  }
  const from = targets.reduce((a, t) => (t.date < a ? t.date : a), targets[0].date);
  const to = targets.reduce((a, t) => (t.date > a ? t.date : a), targets[0].date);
  const metricRows = await query(METRICS_SQL, { from, to });
  const byDate = new Map(metricRows.map((m) => [m.istDate, m]));

  const data = []; // values.batchUpdate payload
  const touched = {}; // header -> [minRow, maxRow], for the number-format pass
  let skipped = 0;
  for (const t of targets) {
    const m = byDate.get(t.date);
    if (!m) {
      skipped++;
      continue;
    }
    for (const col of COLUMNS) {
      if (col.onlyIf && !col.onlyIf(sheet.idx)) continue; // e.g. the derived cost column, once dropped
      const i = sheet.idx[col.header];
      const existing = [t.cells[i], t.formulas[i]].find((v) => v != null && String(v).trim() !== "");
      if (existing != null) {
        skipped++; // never overwrite a filled cell
        continue;
      }
      const cell = col.formula ? col.formula(t.rowNo, sheet.letters) : col.value(m);
      data.push({ range: `'${TAB}'!${sheet.letters[col.header]}${t.rowNo}`, values: [[cell]] });
      const cur = touched[col.header];
      touched[col.header] = cur
        ? [Math.min(cur[0], t.rowNo), Math.max(cur[1], t.rowNo)]
        : [t.rowNo, t.rowNo];
    }
  }

  if (DRY) {
    console.log(`DRY RUN — would write ${data.length} cell(s) across ${targets.length} day(s):`);
    for (const d of data) console.log(`  ${d.range} = ${d.values[0][0]}`);
    return { inserted, written: 0, skipped, days: targets.length, dry: true };
  }
  if (!data.length) {
    console.log(`nothing to fill — every target cell up to ${cutoff} already has a value`);
    await refreshTitleRange(sheets, targets);
    return { inserted, written: 0, skipped, days: targets.length };
  }

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId: SPREADSHEET_ID,
    requestBody: { valueInputOption: "USER_ENTERED", data }, // USER_ENTERED so the formulas evaluate
  });

  // Match the number formatting the cost columns already use, so the fill looks hand-entered.
  const requests = Object.entries(touched)
    .filter(([h]) => COLUMNS.find((c) => c.header === h).fmt)
    .map(([h, [r1, r2]]) => ({
      repeatCell: {
        range: {
          sheetId: sheet.sheetId,
          startRowIndex: r1 - 1,
          endRowIndex: r2,
          startColumnIndex: sheet.idx[h],
          endColumnIndex: sheet.idx[h] + 1,
        },
        cell: { userEnteredFormat: { numberFormat: COLUMNS.find((c) => c.header === h).fmt } },
        fields: "userEnteredFormat.numberFormat",
      },
    }));
  if (requests.length) {
    await sheets.spreadsheets.batchUpdate({ spreadsheetId: SPREADSHEET_ID, requestBody: { requests } });
  }
  await refreshTitleRange(sheets, targets);

  console.log(
    `wrote ${data.length} cell(s) across ${targets.length} day(s) (${from} → ${to}); left ${skipped} non-empty cell(s) alone`,
  );
  return { inserted, written: data.length, skipped, days: targets.length };
}

// Row 2 carries a "1 August 2026 - 19 August 2026" caption. Keep its end date in step with the
// newest row; left alone if someone has rewritten it into a different shape.
async function refreshTitleRange(sheets, targets) {
  try {
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: `'${TAB}'!A${TITLE_RANGE_ROW}`,
    });
    const cur = ((res.data.values || [[]])[0] || [])[0];
    if (!cur) return;
    const m = String(cur).match(/^(.+?)\s*-\s*(.+)$/);
    if (!m) return;
    const newest = targets.reduce((a, t) => (t.date > a ? t.date : a), targets[0].date);
    const want = `${m[1]} - ${longDate(newest)}`;
    if (want === String(cur)) return;
    await sheets.spreadsheets.values.update({
      spreadsheetId: SPREADSHEET_ID,
      range: `'${TAB}'!A${TITLE_RANGE_ROW}`,
      valueInputOption: "RAW", // a caption, never a formula
      requestBody: { values: [[want]] },
    });
    console.log(`title range -> "${want}"`);
  } catch (e) {
    console.error("title range update failed (non-fatal):", e.message || e);
  }
}

if (require.main === module) {
  syncB2cSheet().catch((e) => {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  });
}

module.exports = { syncB2cSheet };
