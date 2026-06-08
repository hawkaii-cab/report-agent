# PowerShell deployment script for daily-report Cloud Function on Windows

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (!$scriptDir) { $scriptDir = $pwd }

# --- read secrets from .env ---
$envFile = Join-Path $scriptDir ".env"
$interaktApiKey = ""

if (Test-Path $envFile) {
    Get-Content $envFile | ForEach-Object {
        if ($_ -match "^INTERAKT_API_KEY=(.*)") {
            $interaktApiKey = $Matches[1].Trim("`"", "'")
        }
    }
}

if (!$interaktApiKey) {
    Write-Error "INTERAKT_API_KEY not found in .env file"
    exit 1
}

$SA = "report-agent-sa@bwi-cabswalle.iam.gserviceaccount.com"

Write-Host "Deploying daily-report to Google Cloud Functions (asia-south1)..."
gcloud functions deploy daily-report `
  --project=bwi-cabswalle `
  --gen2 --region=asia-south1 --runtime=nodejs22 --source="$scriptDir" --entry-point=runDailyReport `
  --trigger-http --no-allow-unauthenticated `
  --service-account="$SA" --memory=1Gi --cpu=1 --timeout=540s `
  --set-env-vars="WHATSAPP_NOTIFY=true,INTERAKT_API_KEY=$interaktApiKey,OUT_DIR=/tmp"
