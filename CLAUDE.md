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
npm run finance:daily                    # refresh current month (+ previous month on days 1-3): 36 Drive CSVs + the Financials sheet column
                                         # a new month's sheet column / month folder / FY folder are created automatically
FINANCE_DAILY_DRY=true npm run finance:daily        # print the plan, write nothing
npm run finance:daily -- 2026-07         # a specific month
npm run finance:backfill -- 2025         # fill FY 2025-26's 12 sheet columns from that FY folder's CSVs
FINANCE_BACKFILL_DRY=true npm run finance:backfill -- 2025   # print the plan, write nothing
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
npm run sheet:customers                  # every B2C customer + signup UTMs -> "customerData" Sheet (root Cabswale folder)
CUSTOMER_DATA_DRY=true npm run sheet:customers     # print coverage, write nothing
CUSTOMER_DATA_TO=2026-08-31 npm run sheet:customers # cut at a specific IST day (default: yesterday)
npm run sheet:campaign                   # wallet-reactivation campaign sheet: driverName + membership_bought + app_active
CAMPAIGN_DRY=true npm run sheet:campaign           # print per-tab counts, write nothing
CAMPAIGN_TABS="450-549(26 aug)" npm run sheet:campaign   # limit to named tabs
npm run sheet:leads                      # lead panel -> "Lead Purchases" + "Lead Vendors" Sheets in Drive
LEADS_DRY=true npm run sheet:leads                 # print counts + the reconciliation check, write nothing
npm run sheet:gst                        # GST summary + working papers -> Drive "Cabswale/GST data"
                                         # FY to date (1 Apr -> yesterday IST); runs in the MONDAY weekly job
GST_DRY=true npm run sheet:gst                     # print the summary + the deductions, write nothing
GST_FROM=2025-04-01 GST_TO=2026-03-31 npm run sheet:gst   # rebuild an earlier FY into its own sheet
npm run sheet:refunds                    # Suvidha refunds + completions, last 30 IST days -> CSV in out/ + a Google Sheet
REFUND_DRY=true npm run sheet:refunds              # write the CSV only, create no Sheet
REFUND_FROM=2026-08-02 REFUND_TO=2026-08-31 npm run sheet:refunds   # an explicit window
npm run suvidha:drive                    # Suvidha per-service Google Sheets -> Drive Suvidha/FY <y> - <y+1>/<Month>/
                                         # current + previous IST month; runs in the MONDAY weekly job, not the 04:00 one
npm run suvidha:drive -- 2026-07         # one specific month
npm run suvidha:drive:fy -- 2026         # every month of FY 2026-27
SUVIDHA_DRIVE_DRY=true npm run suvidha:drive       # print the plan, write nothing
npm run sheet:weekly                     # refresh ALL eight bulk exports (what the Monday cron runs)
WEEKLY_SHEETS_DRY=true npm run sheet:weekly        # dry-run every child export
WEEKLY_SHEETS_ONLY=leads,b2b_routes npm run sheet:weekly   # retry a subset after a failure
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

These are re-runnable bulk exports and are NOT part of the 04:00 IST job — unlike `service/b2c-sheet.js` / `service/gcp-sheet.js`, which append one aggregated row per day and never overwrite a filled cell. They are refreshed on their **own weekly trigger** instead (below).

## Weekly sheet refresh (`service/weekly-sheets.js`)

`sheet:weekly` refreshes all eight bulk exports in one pass — lead purchases + vendors, B2C trips, B2C calls, B2B calls by route, the GST summary + working papers, the Suvidha per-service month sheets, customer data, driver routes. In production the **`weekly-sheets-trigger`** Cloud Scheduler job fires `POST /?type=sheets-weekly` **Mondays 05:30 IST**. BUSINESS_REPORT_LOGIC.md §35 documents it.

**Its own scheduler job, deliberately not folded into the 04:00 daily run.** It takes ~10 minutes, shares nothing with the report (no rollup, no PDF, no WhatsApp; it reads source tables, not `reporting.*`), so neither job can delay the other.

**The three per-month exports (B2C trips, B2C calls, Suvidha per-service) refresh the CURRENT and PREVIOUS IST month only** — a March trip is settled and cannot change, while all of history is ~500k trip rows + ~390k call rows and would blow the 1500s timeout. The previous month is in scope because its last days are still collecting late-settling columns (a lead sold weeks after the trip). Crossing a month boundary auto-creates the new month's spreadsheet. Rebuild an older month by hand: `B2C_TRIPS_MONTHS=2026-03 npm run sheet:b2c-trips`. The month pair comes from `istDateString()`, not UTC — between 18:30 and 24:00 UTC on the last of a month the two disagree.

⚠ `WEEKLY_SHEETS_DRY` must be read **before** the child `require()`s, and is: each child export freezes its own `*_DRY` flag into a module-level const at load time, so setting them afterwards would be too late and a "dry" run would write to seven live spreadsheets.

⚠ Every export is isolated in its own try/catch, so the route returns **200 with a non-empty `failed` array** on a partial failure — alert on that array, not on the status code. `driver_routes` is the slow one (391k rows, ~200s of query alone, ~79 chunked Sheets writes), with `customer_data` now second (324k rows, ~115s to query and fetch); if the job ever threatens the 1500s timeout, split `driver_routes` onto its own trigger rather than shrinking the others.

## Suvidha Drive export (`service/suvidha-drive-export.js`)

`suvidha:drive` is the Suvidha counterpart of the Finance FY export, pointed at the **Suvidha**
Drive folder. Same month structure as Finance — `Suvidha / FY 2026 - 2027 / August / Border_Tax` —
but the files are **native Google Sheets, not CSVs**, and there is one per **service** rather than
per metric, with every metric as a column:

| Date | Month | Requests | Collection | Govt_Tax | Service_Charge | Revenue |
|---|---|---|---|---|---|---|
| 2026-08-01 | August 2026 | 230 | 86,909.00 | 79,653.00 | 7,256.00 | 6,149.15 |
| | August 2026 TOTAL | 7,345 | 1,672,897.00 | 1,489,068.00 | 183,829.00 | 155,787.29 |

Refunds are deliberately not here — they live in the report's Refund Analytics section and in
`npm run sheet:refunds`.

Six sheets per month: Border_Tax, Challan_Requests, State_Tax, PUC, State_Tax_Check, Challan_Check.
The tab is named for the month ("August 2026"); header and TOTAL rows are bold, the header frozen.

⚠ **Cells are written typed, with `valueInputOption: RAW`** — the date as a Sheets date serial and
every figure as a real number, each column carrying its own number format. `USER_ENTERED` looks
easier but silently mangles this data: the Month column reads "August 2026", which Sheets parses
into a DATE. A rewrite clears the tab first, so a shorter month cannot leave a stale tail.
It **runs in the MONDAY 05:30 IST weekly job** (`service/weekly-sheets.js`, key `suvidha_drive`),
which hands it **[previous month, current month]** on every run — so a month is always closed out on
the first Monday after it ends, the new month's folder appears on the first Monday inside it, and the
FY folder on the first Monday on or after 1 April, with no human involved.

⚠ **Moved off the 04:00 daily job on 2026-09-07.** These are aggregate per-month files with no
same-day consumer, and the daily run had reached 1341s of its 1500s budget with this export sitting
near the END of the chain — where a timeout stops it silently rather than failing loudly. The
deliberate trade: **these sheets are now up to 7 days behind, not 1.** Its own `CARRY_DAYS` window is
now only the fallback for a bare `npm run suvidha:drive`; a 3-day window can fall entirely between
two Mondays, which is why the weekly job passes the month pair explicitly instead.

⚠ **The two "check" services are counted by `status`, not completion.** `SuvidhaStateTaxCheck` and
`SuvidhaChallanCheck` have `completedAt` NULL on every row, so counting them by completion hid 100%
of both. Only `status = 'amountAdded'` counts (the check found an amount, the fee is earned),
bucketed on `createdAt`; `amountMissing` is only a request created. See SUVIDHA_LOGIC.md §2.1 — and
note this feeds `v_suvidha_daily` too, so it moves Total Suvidha Revenue.

⚠ **Completions of the other four services only exist from 2026-05-13** — even `production.*` holds
rows from 2026-02-06 but populates `completedAt` only from May. The check services reach back to
February 2026, so April 2026 is NOT an empty month. Challan Check stops on 2026-07-14 (challan moved
to `SubChallanRequests`), so its zero from August on is correct. The run prints per-service coverage
and names any month that holds nothing, so a zero is never silent.

⚠ Data goes up to **yesterday IST, never today** — today is still accumulating. Later days in the
month are written as 0.00 so each file still spans the full calendar month.

## GST working papers (`service/gst-drive-export.js`)

`sheet:gst` writes `Cabswale / GST data / GST Summary FY <y>-<yy>` plus the working in
`Calculations / FY <y>-<yy> /`. **Runs in the Monday 05:30 IST weekly job** (key `gst`, ~3s) and is
idempotent. One rule on all six streams: `net = base / 1.18`, `GST = base − net` (18%, one
`GST_RATE` constant). BUSINESS_REPORT_LOGIC.md §39 is the full spec.

Six streams: **Subscription** (`Payments category='subscription'`), **Booking** (`Wallet` debit
`category='booking'`), **Suvidha Wallet** (`Wallet` debit `category='suvidha'`), **Suvidha Direct**
(`Payments category='suvidha'` — gateway), **Wallet Subscription** (`v_membership_wallet_daily` — every
membership debit, in-app or agent-keyed) and **Lead** (`LeadPayments` — 100%
wallet-funded, so no rail split; zero before the panel launched 2026-08-11).
None can double-count: the two suvidha rails share no rows (0 of 36,659 checked), and the wallet
membership and lead debits both sit in `category='others'`, which no other stream reads — and they
share no ledger ids with each other.

⚠ **The ₹5,000 lead panel advance deposits are excluded** — a refundable deposit is not
consideration for a supply. ₹5,40,000 across Aug+Sep 2026 (~₹82,373 GST) sits outside the sheet by
decision, not oversight; revisit with the CA if the deposit terms change.

⚠ **Naming is deliberately odd.** Per-stream "Revenue" columns are **GROSS** (GST-inclusive); the
closing "Total Revenue" is **NET**. Chain: `Total Gross Revenue / 1.18 = Total Revenue`, difference is
`Total GST`. **This clashes with §3/§31 and the Financials sheet**, where Revenue means ex-GST — so
`Subscription Revenue` here is 1.18x the one there. Meant to differ; do not "fix" either side.

⚠ **Both suvidha Revenue columns are the SERVICE CHARGE only**; the government tax inside a suvidha
payment (~₹17 lakh/month) is a pass-through and is excluded from `Total Gross Revenue` too. GST is
15.25% of the revenue beside it in all six streams — the one-glance check.

⚠ **The base is deliberately NOT the gross.** Refunded charges and test drivers come out first, so
these sit ~₹24,600 below the Financials sheet's raw Collection rows over Apr–Aug. Shown per day on
the four Daily sheets that have deductions. (There is **no Reconciliation sheet** — removed
2026-09-16 on the owner's instruction; do not reinstate it without asking.)

⚠ **April's Suvidha WALLET figure is a floor and unfixable** — `Wallet.suvidhaServiceCharge` is NULL
before 2026-04-15 and those rows carry no `referenceId`, so ~₹32,000 of charge (~₹4,900 GST) is
reported as `Unallocated` rather than imputed. The direct rail has no such hole.

⚠ **`IFNULL(driverId IN (...), FALSE)`, never a bare `NOT IN`** — a bare one returns NULL for a NULL
`driverId` and would silently drop every driver-less (vendor) subscription payment, which *is*
taxable.

⚠ **Wallet Subscription reads `v_membership_wallet_daily`, which since 2026-09-17 is the SINGLE
definition of "a membership bought from wallet"** — shared with the daily report's "Membership (part
of Other)" card (previous-day, MTD and FY) and, via a duplicated predicate, with
`service/campaign-sheet.js`. **One number everywhere.** Two branches since 2026-09-18: **(a) the
flow's own fixed message** — `Membership purchase`, `Membership purchase (N days)` for a pro-rata
plan, or the bare `membership` — matched by an anchored regex that takes any day count and either
case, and **(b)** the free-text agent notes that preceded it (`LOWER(msg) LIKE '%member%'` minus
phone-number transfers, the reverse direction and bonuses). Never a literal list: the rule cannot
silently miss a new spelling or day count. **BUSINESS_REPORT_LOGIC §5.2 owns the reasoning; do not
narrow it back to an exact match.**

⚠ **The window moves itself: 1 April of the current FY → yesterday IST.** A new month appears as a
new row on the first run inside it, so **the last row is always month-to-date, never final**. Both the
summary title and the Calculations subfolder carry the FY *deliberately* — `openOrCreate()` matches on
name, so without it 1 April would overwrite the whole previous year with an empty April.

## Campaign sheet tracker (`service/campaign-sheet.js`)

`sheet:campaign` writes conversion status back into the wallet-reactivation campaign sheet, and **does** run inside the 04:00 IST job (`function.js`, non-fatal, after the finance refresh). It owns exactly three columns per tab — `driverName`, `membership_bought`, `app_active` — locates them by header name, and leaves every other cell alone, so a re-run is a pure overwrite.

**The conversion is a wallet DEBIT, not a recharge.** Drivers are contacted to spend an idle balance on a membership, so a membership debit is the signal; tracking `'Wallet recharge'` reports a permanent zero (the 1,500-driver tab had **zero** recharges in the 14 days around its campaign).

⚠ **Any membership debit counts, widened 2026-09-17** — the same two-branch predicate as `reports/sql/v_membership_wallet_daily.sql` (the new flow's fixed message, or a pre-2026-09-16 agent note), duplicated here because this query needs rows per driver while the view is per day. **Keep the two in sync.** It was `msg = 'Membership purchase'` alone, which reported **66 drivers as a miss who had actually converted** through a back-office agent or on a pro-rata `(N days)` plan.

**Each tab is measured from its OWN campaign date**, cumulatively — a driver targeted 26 Aug who converts 29 Aug still counts. The date comes from the tab's `campaignDate` column, else it is parsed out of the tab title (`450-549(26 aug)` → 2026-08-26; the regex requires the day digits to sit immediately before the month word, so `(2nd 27 aug)` resolves to the 27th). **A tab whose date resolves to nothing is skipped**, never silently measured against today.

⚠ `app_active` counts app screen events, `drivers.lastAccess`, `newFlowUsage`, and calls (`realTimeCall` both directions, `B2bCalls`, `B2cCalls`). It deliberately **excludes `production.driverLocation` pings and `DriverRoutesCurrent.lastUpdatedAt`** — a location ping is background GPS with no human involved (on one cohort it made 13 of 41 dormant drivers look active within 7 days when none had made a call in 30 days), and the route timestamp moves on sync, not only on a real edit.

Tab layouts differ and are auto-detected: a headed `driverId` column, else an **unheaded** column of push-id-looking values (two tabs carry one in column B under a one-cell header row — free columns are therefore measured against the BODY, not `header.length`), else `phoneNo` resolved against `production.drivers.phoneNo` (which stores `+91…`, so the sheet's bare digits need the `+` prefix). A phone matching two driver accounts ORs their status rather than picking one.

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
