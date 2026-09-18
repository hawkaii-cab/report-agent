#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# --- read secrets from .env ---
# DRIVE_* vars are the Suvidha→Google Drive delivery config (service/drive.js): folder
# override, retention, and the OAuth-as-folder-owner credentials. All optional — only
# the ones present in .env are forwarded to the function env below.
source <(grep -E '^(INTERAKT_API_KEY|DRIVE_FOLDER_ID|DRIVE_KEEP_REPORTS|DRIVE_IMPERSONATE_USER|DRIVE_OAUTH_CLIENT_ID|DRIVE_OAUTH_CLIENT_SECRET|DRIVE_OAUTH_REFRESH_TOKEN)=' .env)

SA="report-agent-sa@bwi-cabswalle.iam.gserviceaccount.com"
REGION="asia-south1"
FUNCTION="daily-report"

# Post-deploy smoke test goes ONLY to these numbers (never the exec DEFAULT_RECIPIENTS).
TEST_RECIPIENTS="+919083346516,+918882511472"

# Both daily and weekly go to the built-in DEFAULT_RECIPIENTS (the exec list in
# service/notify.js). To scope weekly to a subset, set WHATSAPP_RECIPIENTS_WEEKLY here
# (comma-separated) and add it to --set-env-vars below.
# The exception summary is rolled up and rendered daily but NOT WhatsApp'd: its send is
# gated by SUMMARY_WHATSAPP (default off, see function.js). To start sending it to the exec
# list, append |SUMMARY_WHATSAPP=true to ENV_VARS below.
# timeout=1500s mirrors the live fix (Sun/month-end folds extra rollups into the daily run);
# do NOT drop back to 540s or a deploy reverts it.
# memory=2Gi, raised from 1Gi on 2026-09-18 for the MONDAY weekly sheet job, not the daily run.
# That job peaked at 57.5% of 1Gi on `driver_routes` (393k rows x 13 cols) while `customer_data`
# (325k x 8) was still only a dry-run measurement; both now run in the same process, back to back,
# and writeGrid() holds the BigQuery rows AND a full second copy of every cell at once. An OOM is
# not a graceful per-export failure — the container dies and the whole job 500s. Same "do NOT drop
# back" rule as the timeout above.
# No --no-allow-unauthenticated here on purpose: passing it makes gcloud reconcile the Cloud
# Run invoker IAM policy on every deploy (needs run.services.setIamPolicy, which co-workers may
# lack → 403). The function already exists and is already private, and omitting the flag PRESERVES
# the existing IAM policy (no setIamPolicy call). To (re)create it private, an admin runs once:
#   gcloud functions deploy daily-report ... --no-allow-unauthenticated
ENV_VARS="^|^WHATSAPP_NOTIFY=true|INTERAKT_API_KEY=${INTERAKT_API_KEY}|OUT_DIR=/tmp|WHATSAPP_TEST_RECIPIENTS=${TEST_RECIPIENTS}"
for v in DRIVE_FOLDER_ID DRIVE_KEEP_REPORTS DRIVE_IMPERSONATE_USER \
         DRIVE_OAUTH_CLIENT_ID DRIVE_OAUTH_CLIENT_SECRET DRIVE_OAUTH_REFRESH_TOKEN; do
  [ -n "${!v:-}" ] && ENV_VARS+="|${v}=${!v}"
done

gcloud functions deploy "$FUNCTION" \
  --project=bwi-cabswalle \
  --gen2 --region="$REGION" --runtime=nodejs22 --source=. --entry-point=runDailyReport \
  --trigger-http \
  --service-account="$SA" --memory=2Gi --cpu=1 --timeout=1500s \
  --set-env-vars="$ENV_VARS"

# --- post-deploy smoke test: render the latest report and WhatsApp it to TEST_RECIPIENTS ---
# Render-only (no rollup) so it never touches the shared rollup tables the morning job depends
# on. Informational: a non-2xx here is printed but does NOT fail the deploy.
echo "→ firing test send to ${TEST_RECIPIENTS} ..."
URL=$(gcloud functions describe "$FUNCTION" --gen2 --region="$REGION" \
      --project=bwi-cabswalle --format='value(serviceConfig.uri)')
TOKEN=$(gcloud auth print-identity-token)
curl -sS -X POST -H "Authorization: Bearer ${TOKEN}" "${URL}/?test=true" || true
echo
