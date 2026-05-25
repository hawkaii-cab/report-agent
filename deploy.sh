#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# --- read secrets from .env ---
source <(grep -E '^INTERAKT_API_KEY=' .env)

SA="report-agent-sa@bwi-cabswalle.iam.gserviceaccount.com"

gcloud functions deploy daily-report \
  --project=bwi-cabswalle \
  --gen2 --region=asia-south1 --runtime=nodejs22 --source=. --entry-point=runDailyReport \
  --trigger-http --no-allow-unauthenticated \
  --service-account="$SA" --memory=1Gi --cpu=1 --timeout=540s \
  --set-env-vars="WHATSAPP_NOTIFY=true,INTERAKT_API_KEY=${INTERAKT_API_KEY},OUT_DIR=/tmp"
