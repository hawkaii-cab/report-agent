// WhatsApp delivery of the rendered daily PDF, via Interakt's PublicAPI campaign.
// Pipeline:  out/report-<date>.pdf → GCS (7-day signed URL) → Interakt template POST.
//
// Env:
//   WHATSAPP_NOTIFY=true                   gate; without it the script is a no-op
//   INTERAKT_API_KEY=…                     Interakt PublicAPI key (Developer Settings)
//   WHATSAPP_RECIPIENTS=+91…,+91…          comma-separated phone numbers
//   WHATSAPP_TEMPLATE_NAME=daily_business_report   (default)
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
const { yesterdayIST } = require("../reports/lib");

const PROJECT_ID = "bwi-cabswalle";
const KEY_FILE = path.join(__dirname, "..", "partnersdb-service-account.json");
const INTERAKT_URL = "https://api.interakt.ai/v1/public/message/";

const TEMPLATE_NAME =
  process.env.WHATSAPP_TEMPLATE_NAME || "daily_business_report";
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

async function uploadPdfToGcs(localPath, dateStr) {
  const storageOpts = { projectId: PROJECT_ID };
  if (fs.existsSync(KEY_FILE)) storageOpts.keyFilename = KEY_FILE;
  const storage = new Storage(storageOpts);
  const objectName = `${OBJECT_PREFIX}report-${dateStr}.pdf`;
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

async function sendOne(recipient, pdfUrl, dateStr) {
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
      name: TEMPLATE_NAME,
      languageCode: TEMPLATE_LANG,
      headerValues: [pdfUrl],
      fileName: `cabswale-report-${dateStr}.pdf`,
      bodyValues: [fmtDateForTemplate(dateStr)],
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

async function notify(reportDate, outDir) {
  outDir = outDir || path.join(__dirname, "..", "out");
  if (process.env.WHATSAPP_NOTIFY !== "true") {
    console.log(
      "WhatsApp notify disabled (set WHATSAPP_NOTIFY=true to enable).",
    );
    return { ok: 0, failed: 0 };
  }
  if (!process.env.INTERAKT_API_KEY)
    throw new Error("INTERAKT_API_KEY is not set");
  const RECIPIENTS = [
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
  const recipients = RECIPIENTS.map(splitPhone);

  const pdfPath = path.join(outDir, `report-${reportDate}.pdf`);
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`no PDF at ${pdfPath} — run \`npm run report:pdf\` first`);
  }

  console.log(
    `notify — reportDate ${reportDate} (IST) — ${recipients.length} recipient(s)`,
  );
  const pdfUrl = await uploadPdfToGcs(pdfPath, reportDate);

  let ok = 0,
    failed = 0;
  for (const r of recipients) {
    const tag = `${r.countryCode}${r.phoneNumber}`;
    try {
      await sendOne(r, pdfUrl, reportDate);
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
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  const { failed } = await notify(reportDate);
  if (failed) process.exit(1);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  });
}

module.exports = { notify };
