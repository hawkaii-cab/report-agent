# Deploy report-agent to Cloud Run functions + Cloud Scheduler

## Context

The report-agent currently runs only when someone manually invokes `npm run report:run && report:pdf && report:notify` on a workstation. To actually deliver the daily executive WhatsApp report reliably, it needs to run unattended every morning. We're deploying it as a **Cloud Run function (gen 2)** triggered by **Cloud Scheduler** — same Cloud Run infra as a Job, but with the simpler functions deployment model (buildpacks, no Dockerfile, single HTTP entry point).

Decisions already locked in by the user:

- **Function scope:** one function does the full pipeline (rollup → render → notify) end-to-end. One thing to monitor, one thing to redeploy.
- **Secrets:** `INTERAKT_API_KEY` and other env vars are set on the function via plain `--set-env-vars`. Not Secret Manager (deliberate — speed of setup over rotation hygiene; can migrate later).
- **Schedule:** 04:00 IST daily = cron `0 4 * * *` (`Asia/Kolkata`).
- **Region:** `asia-south1` (Mumbai). BigQuery dataset is in `US` but BQ queries are async — region choice doesn't matter for them, and `asia-south1` is the closest region to Interakt and recipients.

Exploration findings (from a parallel agent survey of `~/code/work/cabswale/`):

- No prior Cloud Run / Cloud Scheduler deployment exists in the cabswale ecosystem — `report-agent` will be the first. The patterns we set here become precedent.
- Node 22-alpine is the going base-image convention (raahi-app-controller), but Cloud Run functions buildpacks pick their own image — no Dockerfile needed.
- `cabswale-customers` uses Firebase Functions, not Cloud Run; no `onSchedule` triggers in repo.
- Existing projects mount `*-service-account.json` into containers at runtime; we'll instead use Application Default Credentials (the Cloud Run runtime SA) and gate the JSON file usage behind an existence check for local dev.

## What we're building

```
Cloud Scheduler  (cron: 0 4 * * * Asia/Kolkata = 04:00 IST)
       │  OIDC auth (invoker SA → roles/run.invoker)
       ▼
Cloud Run function  daily-report  (gen 2, Node 20, region asia-south1)
       │  runtime SA: report-agent-sa@bwi-cabswalle.iam
       ▼
HTTP entry  runDailyReport(req, res)
       │
       ├─ runRollup(reportDate)     →  BigQuery reporting.*
       ├─ renderPdf(reportDate, /tmp) →  /tmp/report-<date>.pdf
       └─ notify(reportDate, /tmp)  →  GCS upload → Interakt → WhatsApp
```

One new HTTP entry point in this repo, three small refactors to make the existing CLI scripts also callable as library functions, no Dockerfile, no Secret Manager.

## Files

| file                | change                                                                                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `function.js`       | **new** at project root — exports `runDailyReport(req, res)` via `@google-cloud/functions-framework`. Imports + chains `runRollup`, `renderPdf`, `notify`. Returns JSON `{ ok, reportDate, durations }`.                     |
| `reports/run.js`    | refactor: extract `main()` body into exported `runRollup(reportDate)`. Keep `if (require.main === module) main()` shim so `npm run report:run` still works.                                                                  |
| `service/render.js` | refactor: extract into exported `renderPdf(reportDate, outDir)`. `outDir` defaults to `./out` (preserves CLI behavior); the function passes `/tmp`.                                                                          |
| `service/notify.js` | minor: accept an optional `outDir` arg (defaults to `./out`) so the function can point it at `/tmp` where the PDF actually lives in production.                                                                              |
| `reports/lib.js`    | minor: in the `BigQuery` constructor call, pass `keyFilename` **only if the file exists**. Falls back to ADC otherwise — which is exactly what Cloud Run wants. Same change for the `Storage` client in `service/notify.js`. |
| `package.json`      | add `@google-cloud/functions-framework`; add scripts `dev` (local function runner) and `start` (buildpack entry point).                                                                                                      |
| `.gcloudignore`     | **new** — exclude `node_modules/`, `out/`, `.env`, `*-service-account.json`, `*.pdf`, `*.ndjson`.                                                                                                                            |
| `README.md`         | new section "Deployment (Cloud Run functions)" with the gcloud commands.                                                                                                                                                     |

## `function.js` design

Tiny — ~40 lines.

```js
require("dotenv").config({
  path: require("path").join(__dirname, ".env"),
  quiet: true,
});
const functions = require("@google-cloud/functions-framework");
const { yesterdayIST } = require("./reports/lib");
const { runRollup } = require("./reports/run");
const { renderPdf } = require("./service/render");
const { notify } = require("./service/notify");

const OUT_DIR = process.env.OUT_DIR || "/tmp";

functions.http("runDailyReport", async (req, res) => {
  const reportDate =
    req.query.date ||
    req.body?.date ||
    process.env.REPORT_DATE ||
    yesterdayIST();
  const t0 = Date.now();
  const durations = {};
  try {
    let t = Date.now();
    await runRollup(reportDate);
    durations.rollup = Date.now() - t;
    t = Date.now();
    await renderPdf(reportDate, OUT_DIR);
    durations.render = Date.now() - t;
    t = Date.now();
    const r = await notify(reportDate, OUT_DIR);
    durations.notify = Date.now() - t;
    res
      .status(200)
      .json({
        ok: true,
        reportDate,
        totalMs: Date.now() - t0,
        durations,
        notify: r,
      });
  } catch (e) {
    console.error("FATAL:", e.stack || e.message || e);
    res
      .status(500)
      .json({
        ok: false,
        reportDate,
        error: String(e.message || e),
        durations,
      });
  }
});
```

The `req.query.date` override lets you trigger a backfill for an arbitrary day with `curl <url>?date=2026-05-19`.

## Refactor pattern (three files, same shape)

Each currently looks like:

```js
async function main() {
  /* … */
}
main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
```

Turns into:

```js
async function runRollup(reportDate) {
  /* … existing main() body, no process.env reads */
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try {
    await runRollup(reportDate);
  } catch (e) {
    console.error("FATAL:", e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { runRollup };
```

For `render.js` and `notify.js`, the exported function takes `(reportDate, outDir)` so the function can point them at `/tmp`. CLI shims still default `outDir` to `path.join(__dirname, '..', 'out')`.

## `reports/lib.js` change (ADC fallback)

```js
const KEY_FILE = path.join(__dirname, "..", "partnersdb-service-account.json");
const bqOpts = { projectId: PROJECT_ID };
if (fs.existsSync(KEY_FILE)) bqOpts.keyFilename = KEY_FILE; // local dev
const bq = new BigQuery(bqOpts); // ADC otherwise
```

Same pattern in `service/notify.js` for the `Storage` client. This is the only code change that touches existing behavior — and it's a no-op locally because the key file is still on disk.

## Deployment commands (one-time)

```bash
# 1. Create a runtime SA for the function
gcloud iam service-accounts create report-agent-sa \
  --project=bwi-cabswalle \
  --display-name="report-agent Cloud Run function"

# 2. Grant it the perms it needs
SA=report-agent-sa@bwi-cabswalle.iam.gserviceaccount.com
gcloud projects add-iam-policy-binding bwi-cabswalle --member="serviceAccount:$SA" --role=roles/bigquery.dataEditor
gcloud projects add-iam-policy-binding bwi-cabswalle --member="serviceAccount:$SA" --role=roles/bigquery.jobUser
gcloud storage buckets add-iam-policy-binding gs://bwi-cabswalle.appspot.com --member="serviceAccount:$SA" --role=roles/storage.objectAdmin

# 3. Deploy the function
gcloud functions deploy daily-report \
  --gen2 --region=asia-south1 \
  --runtime=nodejs20 --source=. --entry-point=runDailyReport \
  --trigger-http --no-allow-unauthenticated \
  --service-account=$SA \
  --memory=1Gi --cpu=1 --timeout=540s \
  --set-env-vars="\
WHATSAPP_NOTIFY=true,\
INTERAKT_API_KEY=Tm9Jam9iLU…,\
WHATSAPP_RECIPIENTS=+919999999999,\
OUT_DIR=/tmp"

# 4. Create the invoker SA + grant it run.invoker on the function
gcloud iam service-accounts create report-agent-scheduler --project=bwi-cabswalle
INVOKER=report-agent-scheduler@bwi-cabswalle.iam.gserviceaccount.com
gcloud functions add-invoker-policy-binding daily-report \
  --region=asia-south1 --member="serviceAccount:$INVOKER"

# 5. Cloud Scheduler entry
FN_URL=$(gcloud functions describe daily-report --region=asia-south1 --format='value(serviceConfig.uri)')
gcloud scheduler jobs create http daily-report-trigger \
  --location=asia-south1 \
  --schedule="0 4 * * *" --time-zone=Asia/Kolkata \
  --uri="$FN_URL" --http-method=POST \
  --oidc-service-account-email=$INVOKER \
  --oidc-token-audience="$FN_URL"
```

The deploy command embeds the API key in `--set-env-vars` (user's explicit choice). Future rotation = redeploy with the new value, or migrate to Secret Manager in one line.

## Local dev still works

After the refactor, all three CLI scripts behave identically — `npm run report:run`, `npm run report:pdf`, `npm run report:notify` keep working. Plus a new local-function runner:

```bash
npm run dev   # functions-framework on :8080
curl -X POST http://localhost:8080            # runs today's report
curl 'http://localhost:8080?date=2026-05-19'  # backfill
```

## Why these choices

- **Cloud Run function over Cloud Run Job** — user-directed. Functions buildpacks remove the Dockerfile step entirely, and gen-2 functions are Cloud Run under the hood, so we get the same scaling/networking with less surface to manage.
- **Single HTTP function over three** — the whole pipeline takes 2–5 minutes; chaining in-process avoids the inter-function auth / payload-passing headache. Re-renders for backfills hit the same URL with `?date=…`.
- **`/tmp` for PDFs in production** — Cloud Run filesystems are read-only except `/tmp`, which is RAM-backed (512 MiB default, fits a 220 KB PDF comfortably). Per-invocation, gone after the function exits — which is exactly what we want.
- **ADC for credentials, not the JSON file** — the function runs as a managed SA, which is the GCP best practice. The fallback-to-keyfile-if-exists keeps `partnersdb-service-account.json` working locally.
- **`asia-south1`** — closest Cloud Run region to Interakt and the WhatsApp recipients. BigQuery's US dataset doesn't care; queries are async.
- **No Dockerfile** — buildpacks (`google-22` builder) handle Node 20 + `npm install` + `npm start` automatically. If we ever need a custom image (e.g., chromium for canvas), we add a Dockerfile then — it's an additive change.

## Verification

**Local:**

```bash
npm install
npm run dev &                                # functions-framework on :8080
curl -X POST 'http://localhost:8080?date=2026-05-21'
# expect: 200 JSON { ok:true, durations:{rollup:…, render:…, notify:…}, notify:{ok:1,failed:0} }
# and the Interakt-wallet error currently in the way will need to be cleared first
```

**Cloud (manual trigger after deploy):**

```bash
gcloud scheduler jobs run daily-report-trigger --location=asia-south1
gcloud functions logs read daily-report --region=asia-south1 --limit=50
```

Expected log lines (in order):

1. `report-agent rollup — reportDate 2026-05-21 (IST)`
2. `wrote /tmp/report-2026-05-21.pdf`
3. `uploaded gs://bwi-cabswalle.appspot.com/reports/report-2026-05-21.pdf`
4. `✓ +91… sent`
5. HTTP 200 response visible in Cloud Run logs

**Failure modes to watch on first deploy:**

- ADC misconfigured (SA missing BQ perms) → query fails with "Permission denied on resource" — fix by re-running the policy-binding commands.
- Function timeout — bump `--timeout` if rollup + render + notify together exceed 540s.
- Cold-start memory — bump `--memory` from 1Gi to 2Gi if PDF rendering OOMs (unlikely; current PDFs are ~220 KB).

## Out of scope (deliberately)

- Secret Manager migration for `INTERAKT_API_KEY` — user chose plain env vars for v1; can move later with one deploy command change.
- Dockerfile / Artifact Registry — buildpacks handle this; add only if we hit a buildpack limitation.
- Cloud Build CI for auto-redeploy on git push — out of scope for v1. Today: redeploy is a manual `gcloud functions deploy` after edits. Easy to wire into GitHub Actions later.
- Dead-letter / retry policy on Cloud Scheduler — default is "retry on non-2xx with exponential backoff, max 100 attempts" which is fine.
- Per-recipient delivery webhook (Interakt POSTs back; could wire to BQ) — already out of scope in the prior plan.
