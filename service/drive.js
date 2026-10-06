// Google Drive delivery of the daily detail PDFs (Suvidha + Product) — replaces the old
// Interakt/WhatsApp send for these reports.
// Pipeline:  out/<prefix>-<date>.pdf → per-report Drive folder (rolling last-7 history).
//
// The business report's closing page links DIRECTLY to <prefix>-latest.pdf — a stable
// file in each report's folder whose CONTENT is overwritten in place on every upload
// of the newest day (same fileId forever, so the printed link never goes stale and
// always opens the freshest PDF instead of the folder listing). Backfills of older
// dates upload their dated file but leave -latest alone. Every run uploads the day's
// PDF (overwriting in place on re-runs/backfills, so no duplicates) and then deletes
// everything beyond the newest KEEP_COUNT reports, ranked by the DATE IN THE
// FILENAME — not createdTime — so a re-uploaded old day can never shadow a newer
// report out of the folder.
//
// Cleanup only ever touches files matching <prefix>-YYYY-MM-DD.pdf; anything else in
// the folder (including <prefix>-latest.pdf and files a human drops in) is left alone.
//
// Auth: same resolution as gcp-sheet.js — local key file (dev) → ADC (the function's
// runtime service account) in prod. Either identity must have Editor access to the
// folder (share it with the service-account email) and the Drive API must be enabled
// on the project.
//
// IMPORTANT — folder type: Google no longer grants service accounts storage quota, so an
// SA CANNOT create files in a "My Drive" folder, even one shared with it as Editor (the
// API rejects with "Service Accounts do not have storage quota"). The folder must either
// live in a Workspace SHARED DRIVE (files belong to the drive — every call below passes
// supportsAllDrives), or DRIVE_IMPERSONATE_USER must name a Workspace user the SA is
// allowed to impersonate via domain-wide delegation (files are then owned by that user).
//
// Env:
//   DRIVE_FOLDER_ID=…          Suvidha target folder (default: the shared Suvidha folder)
//   DRIVE_PRODUCT_FOLDER_ID=…  Product target folder (default: the shared Product folder)
//   DRIVE_KEEP_REPORTS=7       how many newest reports to keep per folder (default 7)
//   DRIVE_IMPERSONATE_USER=…   Workspace user to impersonate (domain-wide delegation only)
//   DRIVE_OAUTH_CLIENT_ID / DRIVE_OAUTH_CLIENT_SECRET / DRIVE_OAUTH_REFRESH_TOKEN
//                              act as a HUMAN USER via OAuth (mint the token once with
//                              `node service/drive-auth.js`). Takes precedence over the
//                              service account — the only route that lets a My Drive
//                              folder keep its existing URL. New files are created by and
//                              owned by whoever consented; that account needs Editor on the
//                              target folders but need NOT own them. Since 2026-09-08 it is
//                              vivek@cabswale.ai, while the folders stay owned by
//                              vivek.rawat@cabswale.in / htvanj@gmail.com — so cleanup can
//                              never remove a file uploaded by the PREVIOUS identity. See
//                              cleanupOldReports().
//   REPORT_DATE=YYYY-MM-DD     (CLI only; default: yesterday IST)
const path = require("path");
require("dotenv").config({
  path: path.join(__dirname, "..", ".env"),
  quiet: true,
});
const fs = require("fs");
const { google } = require("googleapis");
const { yesterdayIST } = require("../reports/lib");

const KEY_FILE = path.join(__dirname, "..", "partnersdb-service-account.json");
const KEEP_COUNT = Number(process.env.DRIVE_KEEP_REPORTS || 7);

// One entry per delivered report type. `prefix` names the files (<prefix>-<date>.pdf,
// <prefix>-latest.pdf); dated files are matched by nameRe so cleanup / -latest logic
// can never touch anything else in the folder.
const REPORT_KINDS = {
  suvidha: {
    folderId: process.env.DRIVE_FOLDER_ID || "1V9yZpBF8T7oXsFg-diHENd5xYYOPW7Cm",
    prefix: "suvidha-report",
  },
  product: {
    folderId: process.env.DRIVE_PRODUCT_FOLDER_ID || "1hYxFdYCx4ugmel53zzHUpgyAVQUxlZKm",
    prefix: "product-report",
  },
  // The Lead Model report, split out of the business report on 2026-08-11 (the business
  // report now carries only a one-page summary and links here).
  lead: {
    folderId: process.env.DRIVE_LEAD_FOLDER_ID || "16AJuNC7URm5lvJUEY-ocTlEpDGHis7A3",
    prefix: "lead-report",
  },
};
for (const k of Object.values(REPORT_KINDS)) {
  // Every kind ships a real folder id, so this is normally a string. It stays null-safe only
  // so an explicitly blank DRIVE_*_FOLDER_ID disables that kind cleanly instead of uploading
  // to a folder called "null" — callers can then tell "no folder" from "folder, no file yet".
  k.folderUrl = k.folderId ? `https://drive.google.com/drive/folders/${k.folderId}` : null;
  k.latestName = `${k.prefix}-latest.pdf`;
  k.nameRe = new RegExp(`^${k.prefix}-(\\d{4}-\\d{2}-\\d{2})\\.pdf$`);
  k.dateOf = (name) => name.slice(k.prefix.length + 1, k.prefix.length + 11);
}

const FOLDER_ID = REPORT_KINDS.suvidha.folderId;
const FOLDER_URL = REPORT_KINDS.suvidha.folderUrl;
const PRODUCT_FOLDER_ID = REPORT_KINDS.product.folderId;
const PRODUCT_FOLDER_URL = REPORT_KINDS.product.folderUrl;
const LEAD_FOLDER_ID = REPORT_KINDS.lead.folderId;
const LEAD_FOLDER_URL = REPORT_KINDS.lead.folderUrl;   // null until DRIVE_LEAD_FOLDER_ID is set

function driveClient() {
  // OAuth-as-user first: Google gives service accounts zero storage quota, so SA uploads
  // into a My Drive folder are impossible no matter how it's shared. With a stored refresh
  // token the uploads run as the human who granted consent (files owned by them, their
  // quota), which is what makes the original My Drive folder usable at all.
  const {
    DRIVE_OAUTH_CLIENT_ID: id,
    DRIVE_OAUTH_CLIENT_SECRET: secret,
    DRIVE_OAUTH_REFRESH_TOKEN: token,
  } = process.env;
  if (id && secret && token) {
    const oauth2 = new google.auth.OAuth2(id, secret);
    oauth2.setCredentials({ refresh_token: token });
    return google.drive({ version: "v3", auth: oauth2 });
  }
  // Service-account path (Shared Drive or domain-wide delegation). Full `drive` scope
  // (not `drive.file`): cleanup must see every report in the folder, including ones
  // uploaded by a different identity (e.g. local dev vs prod SA).
  const opts = { scopes: ["https://www.googleapis.com/auth/drive"] };
  if (fs.existsSync(KEY_FILE)) opts.keyFile = KEY_FILE;
  if (process.env.DRIVE_IMPERSONATE_USER)
    opts.clientOptions = { subject: process.env.DRIVE_IMPERSONATE_USER };
  return google.drive({ version: "v3", auth: new google.auth.GoogleAuth(opts) });
}

// Every dated <prefix>-*.pdf currently in the kind's folder (paged; excludes trashed).
// capabilities(canDelete) is requested on every row because cleanupOldReports() needs it to tell
// a file it can remove from one it never will — see the note there.
async function listReports(drive, kind) {
  const files = [];
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${kind.folderId}' in parents and trashed = false`,
      fields: "nextPageToken, files(id, name, capabilities(canDelete))",
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    files.push(...(res.data.files || []));
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return files.filter((f) => kind.nameRe.test(f.name));
}

// The <prefix>-latest.pdf file in the kind's folder (or null if not created yet).
// `ownedByMe` comes back because uploadReport() reclaims a -latest file owned by a previous
// identity — see the RECLAIM note there.
async function findLatestFile(drive, kind) {
  const res = await drive.files.list({
    q: `'${kind.folderId}' in parents and name = '${kind.latestName}' and trashed = false`,
    fields: "files(id, name, ownedByMe)",
    pageSize: 1,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  return (res.data.files || [])[0] || null;
}

// Direct-open URL of <prefix>-latest.pdf, or null before its first upload.
// The fileId is stable (content is updated in place), so the URL printed in one
// day's business report keeps opening the newest PDF on every later day too.
async function getLatestUrl(kind) {
  if (!kind.folderId) return null;   // kind not configured yet (see REPORT_KINDS.lead)
  const latest = await findLatestFile(driveClient(), kind);
  return latest ? `https://drive.google.com/file/d/${latest.id}/view` : null;
}

// Upload out/<prefix>-<date>.pdf into the kind's folder. Idempotent: if that day's file
// already exists (re-run, backfill, post-deploy smoke test) its CONTENT is replaced in
// place — same fileId, no duplicate names, existing share links keep working.
// When reportDate is the newest day in the folder, <prefix>-latest.pdf is upserted with
// the same content (backfills of older days skip this).
async function uploadReport(kind, reportDate, outDir) {
  outDir = outDir || path.join(__dirname, "..", "out");
  const name = `${kind.prefix}-${reportDate}.pdf`;
  const pdfPath = path.join(outDir, name);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`no PDF at ${pdfPath} — render it first`);
  }
  const drive = driveClient();
  const media = { mimeType: "application/pdf", body: fs.createReadStream(pdfPath) };
  const reports = await listReports(drive, kind);
  const existing = reports.find((f) => f.name === name);
  let out;
  if (existing) {
    await drive.files.update({ fileId: existing.id, media, supportsAllDrives: true });
    console.log(`  drive: updated ${name} (${existing.id})`);
    out = { fileId: existing.id, name, action: "updated" };
  } else {
    const res = await drive.files.create({
      requestBody: { name, parents: [kind.folderId] },
      media,
      fields: "id",
      supportsAllDrives: true,
    });
    console.log(`  drive: uploaded ${name} (${res.data.id})`);
    out = { fileId: res.data.id, name, action: "created" };
  }

  // Refresh the stable -latest copy, but never let a backfill of an old day clobber
  // it: only when reportDate is >= every dated report already in the folder.
  const isNewest = reports.every((f) => kind.dateOf(f.name) <= reportDate);
  if (isNewest) {
    const latestMedia = { mimeType: "application/pdf", body: fs.createReadStream(pdfPath) };
    let latest = await findLatestFile(drive, kind);

    // ⚠ RECLAIM — a -latest.pdf owned by a PREVIOUS identity is stood down and replaced by one the
    // writer owns. Editor is enough to update such a file's content, which is why this went
    // unnoticed, but not to delete or trash it (see cleanupOldReports()). That makes it a single
    // point of failure: the owner is an account the automation no longer uses, and if it is ever
    // suspended or deleted Drive may trash or reassign the file — killing all three closing-page
    // buttons at once. Editor DOES grant canRename, so the old file is renamed aside and the create
    // branch below mints a fresh one owned by the writer.
    //
    // ⚠ RENAMED, NOT DELETED — deliberately, and not only because the writer could not delete it.
    // Reports ALREADY SENT to executives carry the OLD fileId in their buttons; leaving the file
    // live (it keeps the folder's `anyone: reader`) means those links still resolve, to a copy
    // frozen at this date, instead of 404ing. Today's content is pushed into it first so the report
    // rendered minutes ago — which captured the old id — still opens the right PDF.
    //
    // One-shot by construction: the replacement IS owned by the writer, so every later run takes
    // the plain update path below. It re-arms by itself if the Drive identity ever changes again.
    // The superseded name matches neither kind.latestName nor kind.nameRe, so neither this lookup
    // nor cleanup ever considers it again.
    if (latest && latest.ownedByMe === false) {
      await drive.files.update({
        fileId: latest.id,
        media: { mimeType: "application/pdf", body: fs.createReadStream(pdfPath) },
        supportsAllDrives: true,
      });
      const supersededName = `${kind.prefix}-latest-superseded-${reportDate}.pdf`;
      await drive.files.update({
        fileId: latest.id,
        requestBody: { name: supersededName },
        supportsAllDrives: true,
      });
      console.log(
        `  drive: ${kind.latestName} (${latest.id}) was owned by another account — renamed to ` +
          `${supersededName}; minting a fresh ${kind.latestName} owned by the writer`,
      );
      latest = null;
    }

    if (latest) {
      await drive.files.update({ fileId: latest.id, media: latestMedia, supportsAllDrives: true });
      console.log(`  drive: refreshed ${kind.latestName} (${latest.id})`);
      out.latestFileId = latest.id;
    } else {
      const res = await drive.files.create({
        requestBody: { name: kind.latestName, parents: [kind.folderId] },
        media: latestMedia,
        fields: "id",
        supportsAllDrives: true,
      });
      console.log(`  drive: created ${kind.latestName} (${res.data.id})`);
      out.latestFileId = res.data.id;
    }
  } else {
    console.log(`  drive: ${kind.latestName} untouched — ${reportDate} is a backfill, not the newest day`);
  }
  return out;
}

// Keep the KEEP_COUNT newest reports (by filename date), permanently delete the rest.
//
// ⚠ A STALE FILE THE WRITER DOES NOT OWN CAN NEVER BE REMOVED HERE — and trashing it instead is
// not a workaround: canDelete and canTrash come back FALSE together on every such row (checked
// 2026-09-18 across all three folders), because both need OWNERSHIP, not Editor. The Drive
// identity moved to vivek@cabswale.ai on 2026-09-08, so the 20 reports uploaded by
// vivek.rawat@cabswale.in before that date are permanently stuck. Retrying them every morning
// cost ~13s and printed 20 "insufficient permissions" lines per run — noise that would hide a
// REAL delete failure. They are skipped up front now and reported once, as a count.
// Clearing them for good is a HUMAN action: their owner deletes them, or transfers ownership.
//
// ⚠ Retention itself is NOT broken. Every file uploaded since the identity change IS owned by the
// writer and deletes normally, so the rolling KEEP_COUNT window still holds — the stuck files sit
// below it and only inflate the folder listing.
//
// Per-file failures are still logged and skipped so one stuck delete never fails the run — the
// next day's cleanup retries it anyway.
async function cleanupOldReports(kind) {
  const drive = driveClient();
  const reports = (await listReports(drive, kind)).sort((a, b) =>
    b.name.localeCompare(a.name),
  ); // name embeds YYYY-MM-DD, so lexicographic desc === newest first
  const stale = reports.slice(KEEP_COUNT);
  // Only an explicit `false` means "not ours". A missing capabilities block means Drive did not
  // say, so the delete is still attempted — the old behaviour, retried and logged as before.
  const orphaned = stale.filter((f) => f.capabilities?.canDelete === false);
  const orphanIds = new Set(orphaned.map((f) => f.id));
  const deleted = [];
  for (const f of stale) {
    if (orphanIds.has(f.id)) continue;
    try {
      await drive.files.delete({ fileId: f.id, supportsAllDrives: true });
      console.log(`  drive: deleted ${f.name}`);
      deleted.push(f.name);
    } catch (e) {
      console.error(`  drive: delete ${f.name} failed — ${e.message || e}`);
    }
  }
  if (orphaned.length)
    console.log(
      `  drive: skipped ${orphaned.length} stale ${kind.prefix} file(s) the writer does not own ` +
        `(${orphaned[orphaned.length - 1].name} .. ${orphaned[0].name}) — not deletable OR ` +
        `trashable through the API; their owner must remove them`
    );
  return { kept: reports.length - deleted.length, deleted, orphaned: orphaned.map((f) => f.name) };
}

// --- per-kind wrappers (the public API) ---
const uploadSuvidhaReport = (reportDate, outDir) => uploadReport(REPORT_KINDS.suvidha, reportDate, outDir);
const cleanupOldSuvidhaReports = () => cleanupOldReports(REPORT_KINDS.suvidha);
const getLatestReportUrl = () => getLatestUrl(REPORT_KINDS.suvidha);

const uploadProductReport = (reportDate, outDir) => uploadReport(REPORT_KINDS.product, reportDate, outDir);
const cleanupOldProductReports = () => cleanupOldReports(REPORT_KINDS.product);
const getLatestProductReportUrl = () => getLatestUrl(REPORT_KINDS.product);

const uploadLeadReport = (reportDate, outDir) => uploadReport(REPORT_KINDS.lead, reportDate, outDir);
const cleanupOldLeadReports = () => cleanupOldReports(REPORT_KINDS.lead);
const getLatestLeadReportUrl = () => getLatestUrl(REPORT_KINDS.lead);

async function main() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  for (const [label, kind] of Object.entries(REPORT_KINDS)) {
    if (!kind.folderId) {
      console.log(`drive upload (${label}) — skipped, no folder configured ` +
        `(set DRIVE_${label.toUpperCase()}_FOLDER_ID)`);
      continue;
    }
    console.log(`drive upload (${label}) — ${reportDate} (IST) → folder ${kind.folderId}`);
    try {
      const up = await uploadReport(kind, reportDate);
      const cleanup = await cleanupOldReports(kind);
      console.log(
        `done — ${up.action} ${up.name}; ${cleanup.kept} kept, ${cleanup.deleted.length} deleted.`,
      );
    } catch (e) {
      console.error(`${label} upload failed — ${e.message || e}`);
    }
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = {
  // Exported for service/b2c-trips-sheet.js: creating a Sheet inside a My Drive folder needs the
  // OAuth-as-user identity resolved here (see the storage-quota note at the top of this file), and
  // the same `drive` scope also authorises the Sheets API — so one client covers both.
  driveClient,
  uploadSuvidhaReport,
  cleanupOldSuvidhaReports,
  getLatestReportUrl,
  uploadProductReport,
  cleanupOldProductReports,
  getLatestProductReportUrl,
  uploadLeadReport,
  cleanupOldLeadReports,
  getLatestLeadReportUrl,
  FOLDER_ID,
  FOLDER_URL,
  PRODUCT_FOLDER_ID,
  PRODUCT_FOLDER_URL,
  LEAD_FOLDER_ID,
  LEAD_FOLDER_URL,
};
