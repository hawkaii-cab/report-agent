// One-time helper: mint the Google Drive OAuth REFRESH TOKEN that lets the report agent
// upload into the existing My Drive "suvidha report" folder AS ITS OWNER (service accounts
// have zero storage quota, so acting as the human owner is the only way to keep that
// folder and its already-circulated URL).
//
// Prereq — an OAuth client of type "Desktop app" in the bwi-cabswalle GCP project:
//   Console → APIs & Services → Credentials → Create credentials → OAuth client ID →
//   Desktop app. Put its id/secret in .env as DRIVE_OAUTH_CLIENT_ID / _CLIENT_SECRET.
//   (First-time only: configure the OAuth consent screen; add the folder owner as a
//   test user unless the app is published internally.)
//
// Run:  node service/drive-auth.js
//   → prints a Google consent URL; open it IN THE BROWSER PROFILE THAT OWNS THE FOLDER,
//     approve, and the local loopback server catches the redirect and prints the
//     DRIVE_OAUTH_REFRESH_TOKEN line to copy into .env (and the function's env vars).
//
// The refresh token is long-lived; this helper never needs to run again unless access
// is revoked or the OAuth client is deleted.
const path = require("path");
require("dotenv").config({
  path: path.join(__dirname, "..", ".env"),
  quiet: true,
});
const http = require("http");
const { google } = require("googleapis");

const PORT = 53682; // fixed loopback port — Desktop-app clients allow any localhost port

async function main() {
  const id = process.env.DRIVE_OAUTH_CLIENT_ID;
  const secret = process.env.DRIVE_OAUTH_CLIENT_SECRET;
  if (!id || !secret) {
    console.error(
      "Set DRIVE_OAUTH_CLIENT_ID and DRIVE_OAUTH_CLIENT_SECRET in .env first\n" +
        "(GCP Console → APIs & Services → Credentials → OAuth client ID → Desktop app).",
    );
    process.exit(1);
  }
  const redirect = `http://localhost:${PORT}`;
  const oauth2 = new google.auth.OAuth2(id, secret, redirect);
  const url = oauth2.generateAuthUrl({
    access_type: "offline", // required for a refresh token
    prompt: "consent", // force re-issue even if previously granted
    scope: ["https://www.googleapis.com/auth/drive"],
  });

  console.log("\n1. Open this URL in the browser profile that OWNS the Drive folder:\n");
  console.log(url + "\n");
  console.log(`2. Approve access — waiting on http://localhost:${PORT} …\n`);

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, redirect);
      const c = u.searchParams.get("code");
      const err = u.searchParams.get("error");
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(
        c
          ? "Authorized — you can close this tab and return to the terminal."
          : `No code received${err ? ` (${err})` : ""}.`,
      );
      if (c || err) {
        server.close();
        c ? resolve(c) : reject(new Error(`consent failed: ${err}`));
      }
    });
    server.listen(PORT);
  });

  const { tokens } = await oauth2.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error(
      "Google returned no refresh_token — revoke the app at myaccount.google.com/permissions and rerun.",
    );
  }
  console.log("Add this to .env AND to the Cloud Function env vars:\n");
  console.log(`DRIVE_OAUTH_REFRESH_TOKEN=${tokens.refresh_token}\n`);
  console.log(
    "Then verify with:  REPORT_DATE=<date> npm run report:suvidha:drive",
  );
}

main().catch((e) => {
  console.error("FATAL:", e.message || e);
  process.exit(1);
});
