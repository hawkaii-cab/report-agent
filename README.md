# report-agent

Daily executive report agent for cabswale. Computes company-wide business metrics from
BigQuery, forecasts each metric with AI.FORECAST, generates AI insights, and renders a
multi-section executive PDF every morning.

## Layout

- `reports/` — the rollup. L3 metric views (`reports/sql/`) + per-report modules +
  `forecast.js` (AI.FORECAST / TimesFM — 3-day projection + expected-range grounding);
  `run.js` writes `bwi-cabswalle.reporting.ReportMetrics` / `ReportTimeseries`.
- `service/` — the PDF renderer. `render.js` reads `reporting.*` and renders the
  executive PDF with pdfmake (charts via Apache ECharts SSR); output to `./out/`.

## Run the rollup

```
npm install
npm run report:run                      # yesterday IST
REPORT_DATE=2026-05-17 npm run report:run
```

Env: `AI_INSIGHTS=false` skips the insight prose · `FORECAST=false` skips the
AI.FORECAST step (projection + expected-range grounding).

## Render the PDF

```
npm run report:pdf                       # yesterday IST -> ./out/report-<date>.pdf
REPORT_DATE=2026-05-17 npm run report:pdf
```

Reads `reporting.ReportMetrics` / `ReportTimeseries` — run the rollup for that date first.

Auth: `partnersdb-service-account.json` (gitignored) — BigQuery project `bwi-cabswalle`.

## Reports

1. collection · 2. subscription · 3. booking · 4. suvidha · 5. users ·
6. active_users · 7. consumption — see the plan for resolved metric definitions.

Model: **Collection** = gross money in · **Revenue** = cabswale's net take ·
**Consumption** = money out of driver wallets.
