# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```
npm run report:run                       # rollup yesterday IST → reporting.ReportMetrics / ReportTimeseries
npm run report:pdf                       # render yesterday's PDF → out/report-<date>.pdf
REPORT_DATE=2026-05-19 npm run report:run
REPORT_DATE=2026-05-19 npm run report:pdf
AI_INSIGHTS=true  npm run report:run     # opt in to AI insight prose (off by default)
npm run report:exception:run             # exception summary rollup -> reporting.ReportExceptions
npm run report:exception:pdf             # render out/summary-<date>.pdf
EXCEPTION_AI=false npm run report:exception:run   # skip its AI prose (numbers still computed)
FORECAST=false   npm run report:run      # skip AI.FORECAST (no projection + grounding)
npm run sheet:b2c                        # B2C Google Sheet: insert yesterday's row at the top + fill it
B2C_SHEET_DRY=true npm run sheet:b2c     # print the plan, write nothing
npm run load:quotations -- <csv>         # REPLACE reporting.TripQuotations from a per-trip CSV dump
npm run load:quotations -- --table testing1.qut_trip_stats   # ADD only missing tripIds, never overwrite
npm run finance:fy -- 2025               # FY metric CSVs -> Drive Finance/FY folder + local summary
FINANCE_FY_DRY=true npm run finance:fy -- 2025     # write locally, upload nothing
npm run finance:daily                    # refresh current month: 36 Drive CSVs + the Financials sheet column
FINANCE_DAILY_DRY=true npm run finance:daily        # print the plan, write nothing
npm run finance:daily -- 2026-07         # a specific month
npm run finance:split                    # split a FY folder's year files into April/May/... subfolders
FINANCE_SPLIT_DRY=true npm run finance:split       # print the plan, write nothing
npm run sheet:b2c-trips                  # row-level B2C trip export -> one Google Sheet per month in Drive
B2C_TRIPS_DRY=true npm run sheet:b2c-trips        # print the month plan + row counts, write nothing
B2C_TRIPS_MONTHS=2026-04,2026-05 npm run sheet:b2c-trips   # limit to those months
npm run sheet:b2c-calls                  # row-level B2C call export (+transcript) -> one Sheet per month
B2C_CALLS_DRY=true npm run sheet:b2c-calls         # print the month plan, write nothing
npm run sheet:b2b-routes                 # B2B calls per lead route -> one Google Sheet in Drive
B2B_ROUTES_DRY=true npm run sheet:b2b-routes       # print coverage + top routes, write nothing
B2B_ROUTES_MIN_CALLS=5 npm run sheet:b2b-routes    # drop the long tail (>=5 calls covers 95% of calls)
npm run sheet:driver-routes              # per-driver top-5 B2C routes + top-5 B2B notification cities -> Sheet
DRIVER_ROUTES_DRY=true npm run sheet:driver-routes # print coverage + a sample, write nothing
```

Both entry points read the **`REPORT_DATE` env var, NOT argv** — passing the date as a positional argument to `node service/render.js` is silently ignored and you'll get a PDF for the default day. See `service/render.js:354` and `reports/run.js`.

No test suite, no linter — verification = re-run rollup + render and inspect the PDF in `out/`. Single-section debugging: temporarily reduce the `REPORTS` array in `reports/run.js`.

There is no separate BigQuery `bq` step for the L3 views — `applyViews()` in `reports/run.js` reapplies every `reports/sql/*.sql` (idempotent `CREATE OR REPLACE VIEW`) on each rollup, so editing a `.sql` file is enough; just re-run the rollup.

## Architecture

Two layers, joined through BigQuery `reporting.*` tables — the rollup and the renderer never share JS state:

```
businessDataset.* / production.*                     ← source tables
        ↓
reports/sql/v_*_daily.sql                            ← L3 views (one per report, IST-day grouped)
        ↓
reports/<name>.js  ( build(reportDate) → { metrics, series } )
reports/forecast.js  (single AI.FORECAST call over SERIES_UNION → grounding + 1-day projection)
reports/insights.js  (AI.GENERATE / Gemini 2.5 Flash → prose paragraph per section)
        ↓
reports/run.js  (orchestrator: applyViews → forecast → each report → insights → writeReportMetrics/Timeseries)
        ↓
reporting.ReportMetrics  /  reporting.ReportTimeseries
        ↓
service/render.js  ← SECTIONS array drives layout · pdfmake + ECharts-SSR svg charts
        ↓
out/report-<date>.pdf
```

**Each report module** (`reports/<name>.js`) exports `{ REPORT_NAME, build(reportDate) }`. `build` returns `{ metrics, series }`:
- `metrics`: rows for `reporting.ReportMetrics` — `{ reportName, section ('headline'|'breakdown'|'summary'), metricKey, metricLabel, value, priorValue, pctDelta, unit, insightText }`. `metricKey` is the join handle between rollup, forecast grounding, render and the AI insight prompt.
- `series`: rows for `reporting.ReportTimeseries` — `{ reportName, seriesKey, pointDate, value }`. `kind` defaults to `'actual'`; `run.js` appends `kind:'forecast'` rows from `buildForecast()`.

`reports/lib.js` provides shared infra:
- `query(sql, params)` — parameterised BQ query (location `US`, project `bwi-cabswalle`, service-account file `partnersdb-service-account.json` — gitignored).
- `yesterdayIST()`, `addDays(dateStr, n)` — **all calendar arithmetic is `Asia/Kolkata`**, never UTC. `DATE(timestamp, 'Asia/Kolkata')` is the canonical bucketing call in views.
- `priorMetricValue(reportName, metricKey, reportDate)` — for stock metrics (e.g. `premium_users`) whose prior-day baseline cannot be recomputed from source history. Only use it as a last resort: most "current state" tables have a sibling history table that lets you compute a true per-day count via period-overlap and skip the stored-prior-row workaround entirely. **Caveat — history tables can LAG, and live tables can DRIFT:** `businessDataset.DriversMembershipHistory` mostly holds *archived/renewed* periods and does NOT reliably contain a driver's *current* membership, so on its own it badly undercounts recent days. But `production.drivers` holds only each driver's *current* membership, so reading it live to reconstruct a *past* day drifts as drivers renew/cancel — re-running an old date can give a different number. The fix for a per-day stock like active membership is a FROZEN daily snapshot: `businessDataset.DriverDailySnapshot` freezes `COUNT(production.drivers WHERE membershipActive)` (column `activeMemberships`) every midnight (same pattern as its premium/activity counts), so each day always reads the same value. `reports/sql/v_membership_daily.sql` reads that frozen record first and only reconstructs (history ∪ live period-overlap) for days before the snapshot began (pre-2026-05-28). Rule of thumb: for a per-day stock, prefer a frozen snapshot over recomputing from a live "current state" table.
- `replaceScope(table, reportDate, reportName, rows)` — DELETE-then-load-job per (date, report) scope; idempotent under rapid re-runs and never streaming-buffered.

## Adding a new chart / series — full path

Adding a new daily series and trend chart touches **four** places (you can't skip any):

1. **`reports/sql/v_<name>_daily.sql`** — define / widen the L3 view (IST-bucketed, one row per day per category if applicable).
2. **`reports/<report>.js`** — extend the `defs` array (or equivalent) so a `metric` and 7 `series` rows are emitted.
3. **`reports/forecast.js`** — append the new series to `SERIES_UNION` so `AI.FORECAST` writes a 1-day forward point. Series not registered here render without the dashed forecast tail.
4. **`service/render.js`** — add a `multiCharts` entry (per-chart area-basic, the dominant style) or a section entry in `SECTIONS`. `multiCharts` produces one `areaBasicChart` per subseries; `components` produces a single stacked-area composition; the default is the single-series `area` / `bar` / `area-basic` per `chartType`.

The four worked examples in git history: `wallet_topup`, `premium_onboarded_daily`, `active_users_daily` (chart-only — series already existed), and the consumption multiCharts swap.

## Bulk Google Sheet exports

`service/sheet-export.js` holds the shared machinery for the row-level exports (`sheet:b2c-trips`, `sheet:b2b-routes`): OAuth-as-user auth, BigQuery-value → cell typing, and the create/resize/clear/chunked-write/format sequence. Add a new bulk export by writing a plain SELECT in `reports/sql/analysis/` plus a thin script that declares its `COLUMNS` and calls `openOrCreate()` + `writeGrid()` — do not re-implement the Sheets calls.

**Two traps it already handles:** writes are `RAW`, so datetimes must become Sheets serial numbers and counts real numbers or they land as text that ignores its number format; and a spreadsheet caps at **10 million cells**, which is why the B2C trip export is split one file per month.

These are manual, re-runnable bulk exports and are NOT part of the 04:00 IST job — unlike `service/b2c-sheet.js` / `service/gcp-sheet.js`, which append one aggregated row per day and never overwrite a filled cell.

## Render layout conventions

`service/render.js:36-62` — the `SECTIONS` array is the single source of truth for ordering, accent colour, and chart style. Each section gets its own page (`pageBreak: 'before'` on the heading). Inside a `multiCharts` section, every 3rd chart starts a new page so each page caps at 2 charts (`render.js:237`).

Render contract: `render.js` ONLY reads `reporting.ReportMetrics` / `reporting.ReportTimeseries` — never source tables. If a metric or series doesn't show up in the PDF, check those tables first (it means the rollup didn't emit it), not the renderer.

## Logic documentation — keep in sync (MANDATORY)

`SUVIDHA_LOGIC.md`, `BUSINESS_REPORT_LOGIC.md` and `EXCEPTION_SUMMARY_LOGIC.md` (repo root) document, for every number in the Suvidha, daily business and exception-summary reports: the source BigQuery table, the exact filter conditions, and the formula. `EXCEPTION_SUMMARY_LOGIC.md` additionally owns every detection threshold, direction rule and exclusion — change a threshold and update it there. **Whenever you change any metric's logic — a SQL view, a report module's query/filter/formula, a new metric, a removed metric, a renamed category — update the matching section of these .md files in the SAME change.** They are the human-readable source of truth for "where does this number come from"; a stale entry is worse than none.

## Domain model (do not confuse)

- **Collection** = gross money in (driver-side payments).
- **Revenue** = cabswale's net take.
- **Consumption** = money OUT of driver wallets (`businessDataset.Wallet`, debit-side: `category IN ('booking','suvidha','others')`).
- **Wallet top-up** = money IN to driver wallets (`category = 'walletTopUp'`, all credits). Lives in the same view as consumption but is explicitly excluded from the `wallet_consumption` total — see `reports/consumption.js` `DEBIT_CATS`.
- **`drivers.lastAccess`** is a single moving-max field per driver — **NOT** a per-day fact. The per-day source is `businessDataset.DriverDailySnapshot` (written by `syncTableDaily` in `bwi-cabswalle/functions/process/bigQuerySync.js` right after `syncBusinessDrivers()`); each row freezes that midnight's premium count and lastAccess-windowed activity counts so historical windows don't drift. **Only `businessDataset.*` is sanctioned for activity counts; `production.driverDailyStats` is retired.**
