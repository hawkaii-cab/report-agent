# PowerShell deployment script for daily-report Cloud Function on Windows

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (!$scriptDir) { $scriptDir = $pwd }

# --- read secrets from .env ---
$envFile = Join-Path $scriptDir ".env"
$interaktApiKey = ""
# DRIVE_* vars are the Suvidha→Google Drive delivery config (service/drive.js): folder
# override, retention, and the OAuth-as-folder-owner credentials. All optional — only
# the ones present in .env are forwarded to the function env below.
$driveVars = [ordered]@{}

if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        if ($_ -match "^INTERAKT_API_KEY=(.*)") {
            $interaktApiKey = $Matches[1].Trim("`"", "'")
        }
        elseif ($_ -match "^(DRIVE_FOLDER_ID|DRIVE_KEEP_REPORTS|DRIVE_IMPERSONATE_USER|DRIVE_OAUTH_CLIENT_ID|DRIVE_OAUTH_CLIENT_SECRET|DRIVE_OAUTH_REFRESH_TOKEN)=(.*)") {
            $val = $Matches[2].Trim("`"", "'")
            if ($val) { $driveVars[$Matches[1]] = $val }
        }
    }
}

if (!$interaktApiKey) {
    Write-Error "INTERAKT_API_KEY not found in .env file"
    exit 1
}

$SA = "report-agent-sa@bwi-cabswalle.iam.gserviceaccount.com"
$region = "asia-south1"
$function = "daily-report"

# Post-deploy smoke test goes ONLY to these numbers (never the exec DEFAULT_RECIPIENTS).
$testRecipients = "+919083346516,+918882511472"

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
# lack -> 403). The function already exists and is already private, and omitting the flag PRESERVES
# the existing IAM policy (no setIamPolicy call). To (re)create it private, an admin runs once:
#   gcloud functions deploy daily-report ... --no-allow-unauthenticated
Write-Host "Deploying $function to Google Cloud Functions ($region)..."
$envVars = "^|^WHATSAPP_NOTIFY=true|INTERAKT_API_KEY=$interaktApiKey|OUT_DIR=/tmp|WHATSAPP_TEST_RECIPIENTS=$testRecipients"
foreach ($k in $driveVars.Keys) { $envVars += "|$k=$($driveVars[$k])" }

gcloud functions deploy $function `
  --project=bwi-cabswalle `
  --gen2 --region=$region --runtime=nodejs22 --source="$scriptDir" --entry-point=runDailyReport `
  --trigger-http `
  --service-account="$SA" --memory=2Gi --cpu=1 --timeout=1500s `
  --set-env-vars="$envVars"

# --- post-deploy smoke test: render the latest report and WhatsApp it to $testRecipients ---
# Render-only (no rollup) so it never touches the shared rollup tables the morning job depends
# on. Informational: a failure here is printed but does NOT fail the deploy.
Write-Host "-> firing test send to $testRecipients ..."
$url = gcloud functions describe $function --gen2 --region=$region `
  --project=bwi-cabswalle --format="value(serviceConfig.uri)"
$token = gcloud auth print-identity-token
try {
  $resp = Invoke-RestMethod -Method Post -Uri "$url/?test=true" -Headers @{ Authorization = "Bearer $token" }
  $resp | ConvertTo-Json -Compress | Write-Host
} catch {
  Write-Warning "test send failed: $($_.Exception.Message)"
}
