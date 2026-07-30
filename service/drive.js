// Google Drive delivery of the daily Suvidha PDF — replaces the old Interakt/WhatsApp send.
// Pipeline:  out/suvidha-report-<date>.pdf → Drive folder (rolling last-7 history).
//
// The business report's closing page links DIRECTLY to suvidha-report-latest.pdf — a
// stable file in the same folder whose CONTENT is overwritten in place on every upload
// of the newest day (same fileId forever, so the printed link never goes stale and
// always opens the freshest PDF instead of the folder listing). Backfills of older
// dates upload their dated file but leave -latest alone. Every run uploads the day's
// PDF (overwriting in place on re-runs/backfills, so no duplicates) and then deletes
// everything beyond the newest KEEP_COUNT reports, ranked by the DATE IN THE
// FILENAME — not createdTime — so a re-uploaded old day can never shadow a newer
// report out of the folder.
//
// Cleanup only ever touches files matching suvidha-report-YYYY-MM-DD.pdf; anything else
// in the folder (including suvidha-report-latest.pdf and files a human drops in) is
// left alone.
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
//   DRIVE_FOLDER_ID=…          target folder (default: the shared Suvidha reports folder)
//   DRIVE_KEEP_REPORTS=7       how many newest reports to keep (default 7)
//   DRIVE_IMPERSONATE_USER=…   Workspace user to impersonate (domain-wide delegation only)
//   DRIVE_OAUTH_CLIENT_ID / DRIVE_OAUTH_CLIENT_SECRET / DRIVE_OAUTH_REFRESH_TOKEN
//                              act as the folder OWNER via OAuth (mint the token once with
//                              `node service/drive-auth.js`). Takes precedence over the
//                              service account — the only route that lets a My Drive
//                              folder keep its existing URL. Files are owned by that user.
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
const FOLDER_ID = process.env.DRIVE_FOLDER_ID || "1V9yZpBF8T7oXsFg-diHENd5xYYOPW7Cm";
const FOLDER_URL = `https://drive.google.com/drive/folders/${FOLDER_ID}`;
const KEEP_COUNT = Number(process.env.DRIVE_KEEP_REPORTS || 7);
const NAME_RE = /^suvidha-report-(\d{4}-\d{2}-\d{2})\.pdf$/;
const LATEST_NAME = "suvidha-report-latest.pdf";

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

// Every suvidha-report-*.pdf currently in the folder (paged; excludes trashed).
async function listReports(drive) {
  const files = [];
  let pageToken;
  do {
    const res = await drive.files.list({
      q: `'${FOLDER_ID}' in parents and trashed = false`,
      fields: "nextPageToken, files(id, name)",
      pageSize: 1000,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    files.push(...(res.data.files || []));
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return files.filter((f) => NAME_RE.test(f.name));
}

// The suvidha-report-latest.pdf file in the folder (or null if not created yet).
async function findLatestFile(drive) {
  const res = await drive.files.list({
    q: `'${FOLDER_ID}' in parents and name = '${LATEST_NAME}' and trashed = false`,
    fields: "files(id, name)",
    pageSize: 1,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  return (res.data.files || [])[0] || null;
}

// Direct-open URL of suvidha-report-latest.pdf, or null before its first upload.
// The fileId is stable (content is updated in place), so the URL printed in one
// day's business report keeps opening the newest PDF on every later day too.
async function getLatestReportUrl() {
  const latest = await findLatestFile(driveClient());
  return latest ? `https://drive.google.com/file/d/${latest.id}/view` : null;
}

// Upload out/suvidha-report-<date>.pdf into the folder. Idempotent: if that day's file
// already exists (re-run, backfill, post-deploy smoke test) its CONTENT is replaced in
// place — same fileId, no duplicate names, existing share links keep working.
// When reportDate is the newest day in the folder, suvidha-report-latest.pdf is
// upserted with the same content (backfills of older days skip this).
async function uploadSuvidhaReport(reportDate, outDir) {
  outDir = outDir || path.join(__dirname, "..", "out");
  const name = `suvidha-report-${reportDate}.pdf`;
  const pdfPath = path.join(outDir, name);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`no PDF at ${pdfPath} — render it first`);
  }
  const drive = driveClient();
  const media = { mimeType: "application/pdf", body: fs.createReadStream(pdfPath) };
  const reports = await listReports(drive);
  const existing = reports.find((f) => f.name === name);
  let out;
  if (existing) {
    await drive.files.update({ fileId: existing.id, media, supportsAllDrives: true });
    console.log(`  drive: updated ${name} (${existing.id})`);
    out = { fileId: existing.id, name, action: "updated" };
  } else {
    const res = await drive.files.create({
      requestBody: { name, parents: [FOLDER_ID] },
      media,
      fields: "id",
      supportsAllDrives: true,
    });
    console.log(`  drive: uploaded ${name} (${res.data.id})`);
    out = { fileId: res.data.id, name, action: "created" };
  }

  // Refresh the stable -latest copy, but never let a backfill of an old day clobber
  // it: only when reportDate is >= every dated report already in the folder.
  const isNewest = reports.every((f) => f.name.slice(15, 25) <= reportDate);
  if (isNewest) {
    const latestMedia = { mimeType: "application/pdf", body: fs.createReadStream(pdfPath) };
    const latest = await findLatestFile(drive);
    if (latest) {
      await drive.files.update({ fileId: latest.id, media: latestMedia, supportsAllDrives: true });
      console.log(`  drive: refreshed ${LATEST_NAME} (${latest.id})`);
      out.latestFileId = latest.id;
    } else {
      const res = await drive.files.create({
        requestBody: { name: LATEST_NAME, parents: [FOLDER_ID] },
        media: latestMedia,
        fields: "id",
        supportsAllDrives: true,
      });
      console.log(`  drive: created ${LATEST_NAME} (${res.data.id})`);
      out.latestFileId = res.data.id;
    }
  } else {
    console.log(`  drive: ${LATEST_NAME} untouched — ${reportDate} is a backfill, not the newest day`);
  }
  return out;
}

// Keep the KEEP_COUNT newest reports (by filename date), permanently delete the rest.
// Per-file failures are logged and skipped so one stuck delete never fails the run —
// the next day's cleanup retries it anyway.
async function cleanupOldSuvidhaReports() {
  const drive = driveClient();
  const reports = (await listReports(drive)).sort((a, b) =>
    b.name.localeCompare(a.name),
  ); // name embeds YYYY-MM-DD, so lexicographic desc === newest first
  const stale = reports.slice(KEEP_COUNT);
  const deleted = [];
  for (const f of stale) {
    try {
      await drive.files.delete({ fileId: f.id, supportsAllDrives: true });
      console.log(`  drive: deleted ${f.name}`);
      deleted.push(f.name);
    } catch (e) {
      console.error(`  drive: delete ${f.name} failed — ${e.message || e}`);
    }
  }
  return { kept: reports.length - deleted.length, deleted };
}

async function main() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  console.log(`drive upload — ${reportDate} (IST) → folder ${FOLDER_ID}`);
  const up = await uploadSuvidhaReport(reportDate);
  const cleanup = await cleanupOldSuvidhaReports();
  console.log(
    `done — ${up.action} ${up.name}; ${cleanup.kept} kept, ${cleanup.deleted.length} deleted.`,
  );
}

if (require.main === module) {
  main().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = {
  uploadSuvidhaReport,
  cleanupOldSuvidhaReports,
  getLatestReportUrl,
  FOLDER_ID,
  FOLDER_URL,
};
