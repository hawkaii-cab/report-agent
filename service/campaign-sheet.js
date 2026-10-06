// Wallet-reactivation campaign tracker — writes conversion status back into the campaign
// Google Sheet ("reactivate membershipo from wallet"), one row per targeted driver.
//
//   npm run sheet:campaign                  refresh every tab
//   CAMPAIGN_DRY=true npm run sheet:campaign   print the plan, write nothing
//   CAMPAIGN_TABS="450-549(26 aug)" npm run sheet:campaign   limit to named tabs
//
// Also runs inside the 04:00 IST daily job (function.js), so the sheet refreshes itself.
//
// ── WHAT THE CAMPAIGN IS ──
// Drivers sitting on an idle wallet balance are contacted and asked to spend it on a
// membership. So the conversion is a wallet DEBIT, not a recharge: these drivers do not top
// up (the 1,500-driver tab had ZERO wallet recharges in the 14 days around its campaign).
// Tracking `msg = 'Wallet recharge'` here would report a permanent zero — the money moves
// from balance to membership without ever entering the wallet.
//
// ── THE THREE COLUMNS THIS SCRIPT OWNS ──
//   driverName        production.drivers.name for the row's driverId
//   membership_bought TRUE if ANY membership debit landed on/after the campaign date — the in-app
//                     flow, a pro-rata '(N days)' plan, or a back-office agent conversion
//   app_active        TRUE if the driver used the app or made/received a call on/after it
// It writes ONLY these three (matched by header name) plus a driverId column it filled in
// itself on a phone-only tab. Every other cell is left untouched, and a re-run overwrites its
// own columns in place — idempotent, so the daily job can hammer it without duplicating.
//
// ⚠ app_active deliberately EXCLUDES driverLocation pings and DriverRoutesCurrent edits.
// A location ping is background GPS from an installed app — it fires with no human involved,
// and on an earlier cohort it made 13 of 41 dormant drivers look "active within 7 days" when
// none of them had made a single call in 30 days. Route rows carry a `lastUpdatedAt` that
// moves on sync, not only on a real edit. Both would inflate this flag into meaninglessness.
//
// ⚠ Campaign date is per TAB, not global — a driver targeted on 26 Aug who converts on
// 29 Aug still counts. It comes from the tab's own `campaignDate` column when there is one,
// otherwise it is parsed out of the tab title ("450-549(26 aug)" -> 26 Aug). A tab whose date
// cannot be resolved is SKIPPED rather than silently measured against today, which would
// report every driver as unconverted.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const { google } = require("googleapis");
const { driveClient } = require("./drive");
const { query, yesterdayIST } = require("../reports/lib");

const SPREADSHEET_ID =
  process.env.CAMPAIGN_SHEET_ID || "1GCMloP5KL6TktT8eFhfTm4njWka8y09w_duseROsXjA";

// Headers this script owns. Anything else in the tab is read-only to us.
const COL_NAME = "driverName";
const COL_BOUGHT = "membership_bought";
const COL_ACTIVE = "app_active";
const COL_ID = "driverId";
// Superseded by membership_bought (which counts the whole campaign, not just today). Cleared
// on sight so the tab does not carry two columns that disagree.
const LEGACY = ["membership_purchased_today", "membership_amount_today"];

// The sheet's own spelling of the name column on the oldest tab. Matched so we fill the
// column that is already there instead of appending a second, near-identically named one.
const NAME_ALIASES = [COL_NAME.toLowerCase(), "drviername", "driver name", "drivername"];

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// "450-549(2nd 27 aug)500-1200" -> 2026-08-27. Requires the day digits to sit immediately
// before the month word, so the "2nd" in that title cannot be mistaken for the day.
function parseCampaignDate(text, fallbackYear) {
  if (!text) return null;
  const m = /(\d{1,2})\s*(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.exec(String(text));
  if (!m) return null;
  const day = Number(m[1]);
  const mon = MONTHS[m[2].toLowerCase()];
  if (!day || day > 31) return null;
  const yr = /\b(20\d{2})\b/.exec(String(text));
  const year = yr ? Number(yr[1]) : fallbackYear;
  return `${year}-${String(mon).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const colLetter = (i) => {
  let s = "";
  for (let n = i + 1; n > 0; ) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

// Firebase-style push ids: 28 chars, no separators. Used to spot the unheaded driverId column
// that two tabs carry in column B.
const looksLikeDriverId = (v) => /^[A-Za-z0-9]{20,36}$/.test(String(v || "").trim());
const normPhone = (v) => String(v || "").trim().replace(/[^\d]/g, "").replace(/^0+/, "");

// Where each of our columns lives in this tab: reuse the existing header if present,
// reclaim a superseded column of ours, otherwise claim the first genuinely free column.
//
// ⚠ "Free" is measured against the BODY, not the header row. Two tabs carry an UNHEADED
// driverId column B under a one-cell header row, so trusting header.length would have parked
// driverName straight on top of 2,000 driver ids.
function planColumns(header, body, wanted) {
  const lower = header.map((h) => String(h || "").trim().toLowerCase());
  const occupied = Math.max(
    header.length,
    ...body.map((r) => {
      let last = 0;
      r.forEach((v, i) => { if (String(v || "").trim() !== "") last = i + 1; });
      return last;
    })
  );
  // Columns we ourselves wrote on an earlier run and no longer need — reusable, in order.
  const reclaimable = lower
    .map((h, i) => (LEGACY.includes(h) ? i : -1))
    .filter((i) => i >= 0);

  const plan = {};
  let next = occupied;
  for (const { key, aliases, fixed } of wanted) {
    if (fixed != null) { plan[key] = fixed; continue; }
    const at = lower.findIndex((h) => h && (aliases || [key.toLowerCase()]).includes(h));
    plan[key] = at >= 0 ? at : reclaimable.length ? reclaimable.shift() : next++;
  }
  return { plan, width: next };
}

// One round trip per tab: did each driver convert, and did they come back to the app.
// Both windows open on the tab's campaign date and stay open — cumulative, never a single day.
async function fetchStatus(ids, campaignDate) {
  if (!ids.length) return new Map();
  const rows = await query(
    `
    WITH ids AS (SELECT id FROM UNNEST(@ids) id),
    bought AS (
      SELECT DISTINCT partnerId AS id
      FROM \`bwi-cabswalle.production.driverWalletTransactions\`
      WHERE partnerId IN (SELECT id FROM ids)
        AND type = 'debit'
        -- ⚠ THE SAME PREDICATE AS reports/sql/v_membership_wallet_daily.sql — keep the two in sync.
        -- Duplicated rather than shared because this query needs the rows PER DRIVER while the view
        -- is aggregated per day; that view's header carries the full reasoning.
        -- Widened 2026-09-17: it was msg = 'Membership purchase' alone, which reported 66 drivers
        -- as a miss who had in fact converted — through a back-office agent, or on a pro-rata plan
        -- ('Membership purchase (27 days)') the exact match could not see.
        AND (
          -- (a) the new flow's own fixed message, from 2026-09-16 — 'Membership purchase',
          -- 'Membership purchase (27 days)' (any day count) or the bare 'membership'.
          REGEXP_CONTAINS(TRIM(msg), r'(?i)^membership(\\s+purchase)?(\\s+\\(\\s*\\d+\\s*days?\\s*\\))?$')
          -- (b) the free-text agent notes that preceded it, minus the three non-sale exclusions.
          OR (
            LOWER(msg) LIKE '%member%'
            AND STRPOS(msg, '+91') = 0
            AND LOWER(msg) NOT LIKE '%another number%'
            AND LOWER(msg) NOT LIKE '%this no%'
            AND LOWER(msg) NOT LIKE '%this number%'
            AND LOWER(msg) NOT LIKE '%transfer from membership%'
            AND LOWER(msg) NOT LIKE '%bonus%'
          )
        )
        AND createdAt >= DATE(@campaignDate)
    ),
    -- Deliberate use, nothing passive. See the header note on location pings / route edits.
    active AS (
      SELECT driverId AS id FROM \`bwi-cabswalle.production.drivers\`
        WHERE driverId IN (SELECT id FROM ids)
          AND DATE(lastAccess, 'Asia/Kolkata') >= DATE(@campaignDate)
      UNION DISTINCT
      SELECT driverId FROM \`bwi-cabswalle.production.driverAppScreenTimeEvents\`
        WHERE driverId IN (SELECT id FROM ids) AND DATE(createdAt, 'Asia/Kolkata') >= DATE(@campaignDate)
      UNION DISTINCT
      SELECT driverId FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
        WHERE driverId IN (SELECT id FROM ids) AND DATE(createdAt, 'Asia/Kolkata') >= DATE(@campaignDate)
      UNION DISTINCT
      SELECT driverId FROM \`bwi-cabswalle.production.newFlowUsage\`
        WHERE driverId IN (SELECT id FROM ids) AND DATE(createdAt, 'Asia/Kolkata') >= DATE(@campaignDate)
      UNION DISTINCT
      SELECT senderId FROM \`bwi-cabswalle.production.realTimeCall\`
        WHERE senderId IN (SELECT id FROM ids) AND createdAt >= DATE(@campaignDate)
      UNION DISTINCT
      SELECT receiverId FROM \`bwi-cabswalle.production.realTimeCall\`
        WHERE receiverId IN (SELECT id FROM ids) AND createdAt >= DATE(@campaignDate)
      UNION DISTINCT
      SELECT senderId FROM \`bwi-cabswalle.businessDataset.B2bCalls\`
        WHERE senderId IN (SELECT id FROM ids) AND DATE(createdAt, 'Asia/Kolkata') >= DATE(@campaignDate)
      UNION DISTINCT
      SELECT driverId FROM \`bwi-cabswalle.businessDataset.B2cCalls\`
        WHERE driverId IN (SELECT id FROM ids) AND createdAt >= DATE(@campaignDate)
    )
    SELECT i.id,
           ANY_VALUE(d.name) AS name,
           LOGICAL_OR(b.id IS NOT NULL) AS bought,
           LOGICAL_OR(a.id IS NOT NULL) AS active
    FROM ids i
    LEFT JOIN \`bwi-cabswalle.production.drivers\` d ON d.driverId = i.id
    LEFT JOIN bought b ON b.id = i.id
    LEFT JOIN active a ON a.id = i.id
    GROUP BY i.id`,
    { ids, campaignDate }
  );
  return new Map(rows.map((r) => [r.id, { name: r.name || "", bought: !!r.bought, active: !!r.active }]));
}

// Phone-only tabs: resolve the driverId so the tab gets one, and so status can be looked up
// at all. A phone can carry two driver accounts (duplicate signups) — every match is returned
// and the caller ORs their status together rather than picking one arbitrarily.
async function resolveByPhone(phones) {
  if (!phones.length) return new Map();
  const rows = await query(
    `SELECT p AS phone, d.driverId AS id
     FROM \`bwi-cabswalle.production.drivers\` d
     JOIN UNNEST(@phones) p ON d.phoneNo = CONCAT('+', p)`,
    { phones }
  );
  const m = new Map();
  rows.forEach((r) => { if (!m.has(r.phone)) m.set(r.phone, []); m.get(r.phone).push(r.id); });
  return m;
}

async function syncCampaignSheet({ dry = process.env.CAMPAIGN_DRY === "true" } = {}) {
  const only = (process.env.CAMPAIGN_TABS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const drive = driveClient();
  const sheets = google.sheets({ version: "v4", auth: drive.context._options.auth });
  const meta = await sheets.spreadsheets.get({ spreadsheetId: SPREADSHEET_ID });
  const fallbackYear = Number(yesterdayIST().slice(0, 4));

  const summary = [];
  for (const s of meta.data.sheets) {
    const tab = s.properties.title;
    const sheetId = s.properties.sheetId;
    if (only.length && !only.includes(tab)) continue;

    const grid = (await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID, range: `'${tab}'!A:Z`,
    })).data.values || [];
    if (grid.length < 2) { console.log(`- "${tab}": empty, skipped`); continue; }

    const header = grid[0].slice();
    const body = grid.slice(1);
    const lower = header.map((h) => String(h || "").trim().toLowerCase());

    // Locate the driverId source: a headed driverId column, or the unheaded column that
    // holds push-id-looking values, or (last resort) resolve from a phone column.
    let idCol = lower.indexOf(COL_ID.toLowerCase());
    let idColUnheaded = false;
    if (idCol < 0) {
      idColUnheaded = true;
      const width = Math.max(...body.map((r) => r.length), header.length);
      for (let c = 0; c < width; c++) {
        if (lower[c]) continue; // headed columns belong to the sheet's author, not to us
        const sample = body.slice(0, 25).map((r) => r[c]).filter(Boolean);
        if (sample.length >= 5 && sample.every(looksLikeDriverId)) { idCol = c; break; }
      }
    }
    const phoneCol = lower.findIndex((h) => h === "phoneno" || h === "phone" || h === "phone no");

    // Campaign date: the tab's own column wins over the title.
    const cdCol = lower.findIndex((h) => h === "campaigndate" || h === "campaign date");
    const fromCol = cdCol >= 0 ? parseCampaignDate(body.find((r) => r[cdCol])?.[cdCol], fallbackYear) : null;
    const campaignDate = fromCol || parseCampaignDate(tab, fallbackYear);
    if (!campaignDate) {
      console.log(`- "${tab}": no campaign date in column or title — SKIPPED`);
      summary.push({ tab, skipped: "no campaign date" });
      continue;
    }

    // Row -> the driverId(s) whose status it reflects.
    let rowIds;
    let filledIds = 0;
    if (idCol >= 0) {
      rowIds = body.map((r) => { const v = String(r[idCol] || "").trim(); return v ? [v] : []; });
    } else if (phoneCol >= 0) {
      const phones = [...new Set(body.map((r) => normPhone(r[phoneCol])).filter(Boolean))];
      const byPhone = await resolveByPhone(phones);
      rowIds = body.map((r) => byPhone.get(normPhone(r[phoneCol])) || []);
      filledIds = rowIds.filter((x) => x.length).length;
      idCol = null; // we will write the resolved id into a new driverId column
      idColUnheaded = false;
    } else {
      console.log(`- "${tab}": no driverId and no phone column — SKIPPED`);
      summary.push({ tab, skipped: "no driverId/phone column" });
      continue;
    }

    // An unheaded driverId column gets a header so the next run finds it by name instead of
    // re-sniffing; its VALUES are written back verbatim, never regenerated.
    const wanted = [
      ...(idCol === null ? [{ key: COL_ID }] : idColUnheaded ? [{ key: COL_ID, fixed: idCol }] : []),
      { key: COL_NAME, aliases: NAME_ALIASES },
      { key: COL_BOUGHT },
      { key: COL_ACTIVE },
    ];
    const { plan, width } = planColumns(header, body, wanted);

    const uniq = [...new Set(rowIds.flat())];
    const status = await fetchStatus(uniq, campaignDate);

    // Build only the columns we own; every other cell is written back exactly as read.
    const outWidth = Math.max(width, header.length);
    const values = [];
    const headRow = new Array(outWidth).fill(null);
    // Keep the sheet's own spelling of the name header ("drvierName") so the column the author
    // created keeps its label — but ONLY when that header really is a name alias. A reclaimed
    // legacy column carries an unrelated header and must be relabelled, not preserved.
    Object.entries(plan).forEach(([key, at]) => {
      const existing = lower[at];
      headRow[at] = key === COL_NAME && existing && NAME_ALIASES.includes(existing) ? header[at] : key;
    });
    values.push(headRow);

    let bought = 0, active = 0, named = 0, unknown = 0;
    body.forEach((row, i) => {
      const ids = rowIds[i];
      const hits = ids.map((id) => status.get(id)).filter(Boolean);
      if (!ids.length || !hits.length) unknown++;
      const b = hits.some((h) => h.bought);
      const a = hits.some((h) => h.active);
      const name = (hits.find((h) => h.name) || {}).name || "";
      if (b) bought++;
      if (a) active++;
      if (name) named++;
      const out = new Array(outWidth).fill(null);
      if (plan[COL_ID] != null) out[plan[COL_ID]] = idColUnheaded ? (row[idCol] ?? "") : ids[0] || "";
      out[plan[COL_NAME]] = name;
      out[plan[COL_BOUGHT]] = b ? "TRUE" : "FALSE";
      out[plan[COL_ACTIVE]] = a ? "TRUE" : "FALSE";
      values.push(out);
    });

    const cols = Object.entries(plan).map(([k, v]) => `${k}->${colLetter(v)}`).join(" ");
    console.log(
      `- "${tab}" campaign ${campaignDate} · ${body.length} rows · ${cols}\n` +
      `    bought ${bought} · app_active ${active} · named ${named}` +
      (filledIds ? ` · driverId resolved from phone for ${filledIds}` : "") +
      (unknown ? ` · ${unknown} rows with no matching driver` : "")
    );
    summary.push({ tab, campaignDate, rows: body.length, bought, active, unknown });
    if (dry) continue;

    // One targeted update per owned column — writing whole rows would stamp nulls over
    // columns we do not own.
    const data = Object.values(plan).map((at) => ({
      range: `'${tab}'!${colLetter(at)}1:${colLetter(at)}${values.length}`,
      values: values.map((r) => [r[at] == null ? "" : r[at]]),
    }));
    // Retire the superseded per-day columns if this tab still carries them — but ONLY the ones
    // planColumns did not just reclaim, or this would blank the cells we are writing above.
    const claimed = new Set(Object.values(plan));
    LEGACY.forEach((h) => {
      const at = lower.indexOf(h);
      if (at >= 0 && !claimed.has(at)) data.push({
        range: `'${tab}'!${colLetter(at)}1:${colLetter(at)}${values.length}`,
        values: values.map(() => [""]),
      });
    });
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: { valueInputOption: "RAW", data },
    });
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: SPREADSHEET_ID,
      requestBody: { requests: Object.values(plan).map((at) => ({
        repeatCell: {
          range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: at, endColumnIndex: at + 1 },
          cell: { userEnteredFormat: { textFormat: { bold: true } } },
          fields: "userEnteredFormat.textFormat.bold",
        },
      })) },
    });
  }

  console.log(dry ? "\nDRY RUN — nothing written." : "\ncampaign sheet updated.");
  return summary;
}

module.exports = { syncCampaignSheet, parseCampaignDate, SPREADSHEET_ID };

if (require.main === module) {
  syncCampaignSheet().catch((e) => { console.error("campaign sheet sync failed:", e.message); process.exit(1); });
}
