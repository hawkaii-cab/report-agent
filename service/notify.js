// WhatsApp delivery of a rendered report PDF, via Interakt's PublicAPI campaign.
// Pipeline:  out/<prefix>-<date>.pdf → GCS (7-day signed URL) → Interakt template POST.
// `notify(date, outDir, type)` selects a grain — 'daily' (default) or 'weekly'.
//
// Env:
//   WHATSAPP_NOTIFY=true                   gate; without it the script is a no-op
//   INTERAKT_API_KEY=…                     Interakt PublicAPI key (Developer Settings)
//   WHATSAPP_RECIPIENTS=+91…,+91…          daily recipients (default: built-in list)
//   WHATSAPP_RECIPIENTS_WEEKLY=+91…,+91…   weekly recipients (default: built-in list)
//   WHATSAPP_RECIPIENTS_SUVIDHA=+91…,+91…  suvidha recipients (default: built-in list)
//   WHATSAPP_TEMPLATE_NAME=daily_business_report   daily business template (default)
//   WHATSAPP_TEMPLATE_NAME_SUMMARY=daily_exception_summary  exception summary (default)
//   WHATSAPP_TEMPLATE_NAME_SUVIDHA=daily_suvidha_report  suvidha template (default)
//   WHATSAPP_TEMPLATE_NAME_WEEKLY=weekly_report    weekly template (default)
//   WHATSAPP_TEMPLATE_LANG=en              (default)
//   WHATSAPP_GCS_BUCKET=cabswale-reports   (default; bucket must pre-exist)
//   REPORT_DATE=YYYY-MM-DD                 (default: yesterdayIST)
//
// HTTP shape mirrors `cabswale-customers/backend/functions/process/whatsapp.js`, which
// drives the same Interakt account in production — kept so payloads stay consistent
// across cabswale services.
const path = require("path");
require("dotenv").config({
  path: path.join(__dirname, "..", ".env"),
  quiet: true,
});
const fs = require("fs");
const { Storage } = require("@google-cloud/storage");
const { yesterdayIST, weekStartMonday, formatWeekRange, lastCompleteWeekEnd } = require("../reports/lib");

const PROJECT_ID = "bwi-cabswalle";
const KEY_FILE = path.join(__dirname, "..", "partnersdb-service-account.json");
const INTERAKT_URL = "https://api.interakt.ai/v1/public/message/";

const TEMPLATE_LANG = process.env.WHATSAPP_TEMPLATE_LANG || "en";
// Reuses the existing cabswale Firebase Storage bucket (same project as BigQuery — a
// Firebase bucket is just a GCS bucket under the hood). PDFs land under `reports/`.
const BUCKET = process.env.WHATSAPP_GCS_BUCKET || "bwi-cabswalle.appspot.com";
const OBJECT_PREFIX = "reports/";
const SIGNED_URL_TTL_MS = 7 * 24 * 3600 * 1000;

function splitPhone(input) {
  // India-only (matches the cabswale-customers convention — `+91` + 10 digits).
  // Sanitize: keep digits and a single leading '+'.
  let s = String(input).replace(/[^0-9+]/g, "");
  if (s.startsWith("+91")) s = s.slice(3);
  else if (s.startsWith("91") && s.length === 12) s = s.slice(2);
  else if (s.startsWith("+"))
    throw new Error(`unsupported country code: ${input}`);
  s = s.replace(/^0+/, "");
  if (!/^\d{10}$/.test(s)) throw new Error(`bad phone number: ${input}`);
  return { countryCode: "+91", phoneNumber: s };
}

function fmtDateForTemplate(dateStr) {
  // '2026-05-20' → '20 May, 2026' (template var {{1}} as designed by Ayush).
  const d = new Date(dateStr + "T00:00:00Z");
  const day = String(d.getUTCDate()).padStart(2, "0");
  const month = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return `${day} ${month}, ${d.getUTCFullYear()}`;
}

// Default recipient list (the executive audience), shared by both grains unless an
// env override is set. India-only numbers (see splitPhone).
const DEFAULT_RECIPIENTS = [
  "+919083346516",
  "+919971121413",
  "+919368215106",
  "+919811978533",
  "+919837853929",
  "+919911961979",
  "+919064983473",
  "+917086925798",
  "+919582104311",
  "+919997751340",
  "+918882511472",
];

// Suvidha report audience — its own list, distinct from the exec daily list above.
// The last two (…8882511472, …9083346516) are also the post-deploy WHATSAPP_TEST_RECIPIENTS.
const DEFAULT_SUVIDHA_RECIPIENTS = [
  "+919971121413",
  "+919582104311",
  "+919414662672",
  "+919911961979",
  "+919064983473",
  "+919997751340",
  "+917086925798",
  "+919368215106",
  "+918882511472",
  "+919083346516",
];

function parseRecipients(csv, fallback = DEFAULT_RECIPIENTS) {
  if (!csv) return fallback;
  const list = csv.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : fallback;
}

// Per-grain delivery config. `dateStr` is the report's IST date — the day for daily,
// the week-ending Sunday for weekly. Each grain owns its filename prefix, Interakt
// template, document filename, body-variable values, and recipient list.
const GRAINS = {
  daily: {
    filePrefix: "report",
    templateName: process.env.WHATSAPP_TEMPLATE_NAME || "daily_business_report",
    fileLabel: (d) => `cabswale-report-${d}.pdf`,
    bodyValues: (d) => [fmtDateForTemplate(d)],
    recipients: () => parseRecipients(process.env.WHATSAPP_RECIPIENTS),
  },
  // Daily exception summary — the one-page brief covering all four reports, sent JUST BEFORE
  // the full business report so it lands first in the thread. Same exec recipient list as
  // the daily grain (no separate env var by design — everyone who reads the full report
  // should get the summary ahead of it).
  //
  // Its Interakt template is NOT the daily one: set WHATSAPP_TEMPLATE_NAME_SUMMARY to the
  // approved template name once Meta clears it. Until then the default below will 4xx, which
  // is why function.js isolates this send — a missing template must never block the report.
  summary: {
    filePrefix: "exception-summary",
    templateName:
      process.env.WHATSAPP_TEMPLATE_NAME_SUMMARY || "daily_exception_summary",
    fileLabel: (d) => `cabswale-exception-summary-${d}.pdf`,
    bodyValues: (d) => [fmtDateForTemplate(d)],
    recipients: () => parseRecipients(process.env.WHATSAPP_RECIPIENTS),
  },
  weekly: {
    filePrefix: "report-weekly",
    templateName: process.env.WHATSAPP_TEMPLATE_NAME_WEEKLY || "weekly_report",
    fileLabel: (d) => `cabswale-weekly-report-${d}.pdf`,
    // {{1}} = "Week of 18–24 May 2026" (weekStart is the Monday of the week ending d).
    bodyValues: (d) => [formatWeekRange(weekStartMonday(d), d)],
    recipients: () => parseRecipients(process.env.WHATSAPP_RECIPIENTS_WEEKLY),
  },
  // Suvidha daily report — RETIRED from the automated path. The 04:00 run now publishes
  // the Suvidha PDF to a rolling Google Drive folder instead (service/drive.js); nothing
  // in function.js calls this grain anymore. Kept only for a manual/emergency send via
  // `npm run report:suvidha:notify`. Its OWN Interakt template (body "Daily Suvidha
  // Report for {{1}}") and its own recipient list, distinct from the daily grain.
  suvidha: {
    filePrefix: "suvidha-report",
    templateName:
      process.env.WHATSAPP_TEMPLATE_NAME_SUVIDHA || "daily_suvidha_report",
    fileLabel: (d) => `cabswale-suvidha-report-${d}.pdf`,
    bodyValues: (d) => [fmtDateForTemplate(d)],
    recipients: () =>
      parseRecipients(process.env.WHATSAPP_RECIPIENTS_SUVIDHA, DEFAULT_SUVIDHA_RECIPIENTS),
  },
};

async function uploadPdfToGcs(localPath, dateStr, grain) {
  const storageOpts = { projectId: PROJECT_ID };
  if (fs.existsSync(KEY_FILE)) storageOpts.keyFilename = KEY_FILE;
  const storage = new Storage(storageOpts);
  const objectName = `${OBJECT_PREFIX}${grain.filePrefix}-${dateStr}.pdf`;
  const file = storage.bucket(BUCKET).file(objectName);
  await file.save(fs.readFileSync(localPath), {
    contentType: "application/pdf",
    resumable: false,
    metadata: { cacheControl: "private, max-age=0" },
  });
  const [url] = await file.getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + SIGNED_URL_TTL_MS,
  });
  console.log(`  uploaded gs://${BUCKET}/${objectName}`);
  return url;
}

async function sendOne(recipient, pdfUrl, dateStr, grain) {
  // The Interakt dashboard key is already a base64-encoded HTTP Basic value
  // (decode it and it ends with ':' — the empty-password marker). Pass it as-is;
  // re-encoding (as cabswale-customers/whatsapp.js does) yields a 401 on this key.
  const auth = process.env.INTERAKT_API_KEY;
  const body = {
    countryCode: recipient.countryCode,
    phoneNumber: recipient.phoneNumber,
    callbackData: JSON.stringify({
      source: "report-agent",
      reportDate: dateStr,
    }),
    type: "Template",
    template: {
      name: grain.templateName,
      languageCode: TEMPLATE_LANG,
      headerValues: [pdfUrl],
      fileName: grain.fileLabel(dateStr),
      bodyValues: grain.bodyValues(dateStr),
    },
  };
  const res = await fetch(INTERAKT_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${auth}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${text}`);
  return text;
}

// `recipientsOverride` (used by the test-mode endpoint) is an explicit list that BYPASSES
// parseRecipients — so the DEFAULT_RECIPIENTS (exec) fallback is unreachable from the test
// path. A provided-but-empty override throws rather than silently degrading to the execs.
async function notify(reportDate, outDir, type = "daily", recipientsOverride = null) {
  outDir = outDir || path.join(__dirname, "..", "out");
  const grain = GRAINS[type] || GRAINS.daily;
  if (process.env.WHATSAPP_NOTIFY !== "true") {
    console.log(
      "WhatsApp notify disabled (set WHATSAPP_NOTIFY=true to enable).",
    );
    return { ok: 0, failed: 0 };
  }
  if (!process.env.INTERAKT_API_KEY)
    throw new Error("INTERAKT_API_KEY is not set");
  if (recipientsOverride !== null && recipientsOverride.length === 0)
    throw new Error("recipientsOverride is empty — refusing to send");
  const recipients = (recipientsOverride ?? grain.recipients()).map(splitPhone);

  const pdfPath = path.join(outDir, `${grain.filePrefix}-${reportDate}.pdf`);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`no PDF at ${pdfPath} — render it first`);
  }

  console.log(
    `notify [${type}] — ${reportDate} (IST) — ${recipients.length} recipient(s)`,
  );
  const pdfUrl = await uploadPdfToGcs(pdfPath, reportDate, grain);

  let ok = 0,
    failed = 0;
  for (const r of recipients) {
    const tag = `${r.countryCode}${r.phoneNumber}`;
    try {
      await sendOne(r, pdfUrl, reportDate, grain);
      console.log(`  ✓ ${tag} sent`);
      ok++;
    } catch (e) {
      console.error(`  ✗ ${tag} ${e.message || e}`);
      failed++;
    }
  }
  console.log(`done — ${ok} ok, ${failed} failed.`);
  return { ok, failed };
}

async function main() {
  // REPORT_TYPE=weekly to test the weekly send (date snaps to the week-ending Sunday);
  // REPORT_TYPE=suvidha to test the suvidha send (same daily date grain).
  const type = process.env.REPORT_TYPE || "daily";
  const base = process.env.REPORT_DATE || yesterdayIST();
  const reportDate = type === "weekly" ? lastCompleteWeekEnd(base) : base;
  const { failed } = await notify(reportDate, undefined, type);
  if (failed) process.exit(1);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  });
}

module.exports = { notify };
