#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# --- secrets ---
# Prefer the environment (CI passes INTERAKT_API_KEY / WHATSAPP_TEST_RECIPIENTS as env vars);
# fall back to .env only when running locally and it exists.
if [ -z "${INTERAKT_API_KEY:-}" ] && [ -f .env ]; then
  source <(grep -E '^INTERAKT_API_KEY=' .env)
fi
: "${INTERAKT_API_KEY:?INTERAKT_API_KEY must be set (env or .env)}"

SA="report-agent-sa@bwi-cabswalle.iam.gserviceaccount.com"

# Both daily and weekly go to the built-in DEFAULT_RECIPIENTS (the exec list in
# service/notify.js). To scope weekly to a subset, set WHATSAPP_RECIPIENTS_WEEKLY here
# (comma-separated) and add it to --set-env-vars below.
# WHATSAPP_TEST_RECIPIENTS feeds only the test-mode endpoint (POST /?test=true) — the two
# numbers CI sends to on every merge; it never affects the production daily/exec send.
gcloud functions deploy daily-report \
  --project=bwi-cabswalle \
  --gen2 --region=asia-south1 --runtime=nodejs22 --source=. --entry-point=runDailyReport \
  --trigger-http --no-allow-unauthenticated \
  --service-account="$SA" --memory=1Gi --cpu=1 --timeout=1500s \
  --set-env-vars="WHATSAPP_NOTIFY=true,INTERAKT_API_KEY=${INTERAKT_API_KEY},OUT_DIR=/tmp,WHATSAPP_TEST_RECIPIENTS=${WHATSAPP_TEST_RECIPIENTS:-}"
