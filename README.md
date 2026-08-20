# report-agent

Daily executive PDF for cabswale. Computes company-wide metrics from BigQuery, forecasts each one with `AI.FORECAST` (TimesFM), and renders a multi-section A4 PDF every morning.

```
businessDataset.*  ─┐
production.*       ─┼─► reports/sql/v_*_daily.sql ──► reports/<name>.js ──► reporting.ReportMetrics
                    │                              │                      └─► reporting.ReportTimeseries
                    │                              └─► reports/forecast.js (AI.FORECAST → 1-day forward + 95% band)
                    │
                    │   service/render.js  ──► out/report-<date>.pdf   (pdfmake + ECharts SVG SSR)
```

## Run

```bash
npm install
npm run report:run                       # rollup for yesterday IST  → reporting.*
npm run report:pdf                       # render PDF                → out/report-<date>.pdf
npm run report:notify                    # WhatsApp the PDF          → Interakt template push
REPORT_DATE=2026-05-19 npm run report:run
REPORT_DATE=2026-05-19 npm run report:pdf
```

Environment flags:
- `REPORT_DATE=YYYY-MM-DD` — override the report day (default: yesterday IST). **All scripts read this from `process.env`, not argv.**
- `AI_INSIGHTS=true` — opt in to the per-section AI insight prose (off by default).
- `FORECAST=false` — skip the `AI.FORECAST` step (no projection, no expected-range grounding).
- `WHATSAPP_NOTIFY=true` — opt in to the WhatsApp send step (off by default; the script is a no-op without it).

All three entry points auto-load `.env` from the project root via `dotenv` — drop the flags above into a gitignored `.env` and run `npm run report:*` directly, no `source` step needed.

Auth: `partnersdb-service-account.json` (gitignored), BigQuery project `bwi-cabswalle`, location `US`.

### WhatsApp delivery (`report:notify`)

Uploads `out/report-<date>.pdf` to GCS, gets a 7-day signed URL, and POSTs the Interakt `daily_business_report` template once per recipient (template has a PDF document header + one body variable — the human-readable date, e.g. `20 May, 2026`). HTTP shape mirrors `cabswale-customers/backend/functions/process/whatsapp.js`, which already drives the same Interakt account in production.

Required env vars when `WHATSAPP_NOTIFY=true`:

| var | example | notes |
|---|---|---|
| `INTERAKT_API_KEY` | `Tm9Jam9iLU…` | From Interakt dashboard → Developer Settings. |
| `WHATSAPP_RECIPIENTS` | `+919999999999,+918888888888` | Comma-separated; India numbers only (matches `cabswale-customers` convention). |
| `WHATSAPP_RECIPIENTS_SUVIDHA` | `+919999999999,…` | Override for the Suvidha report list (default: built-in list in `service/notify.js`). |
| `WHATSAPP_TEMPLATE_NAME` | `daily_business_report` | Default for the daily business send. Must be an approved template tied to a PublicAPI campaign. |
| `WHATSAPP_TEMPLATE_NAME_SUVIDHA` | `daily_suvidha_report` | Default for the Suvidha send (body "Daily Suvidha Report for {{1}}"). Distinct template so the message reads "Suvidha", not "Business". |
| `SUMMARY_WHATSAPP` | `true` | **Default off.** Gates only the exception-summary send (`function.js`); its rollup and PDF run daily either way. Set it once the summary template is approved and the exec list expects the message. |
| `WHATSAPP_TEMPLATE_LANG` | `en` | Default. |
| `WHATSAPP_GCS_BUCKET` | `bwi-cabswalle.appspot.com` | Default — the existing cabswale Firebase Storage bucket (Firebase Storage *is* GCS; same `@google-cloud/storage` client). PDFs upload to `reports/report-<date>.pdf`. Override only if you want a separate bucket. |

The service account in `partnersdb-service-account.json` already has access to the BigQuery project, but verify it carries `roles/storage.objectAdmin` (or at least `objectCreator` + `objectViewer`) on the bucket if signed-URL generation fails.

Typical daily run:

```bash
REPORT_DATE=2026-05-21 npm run report:run \
  && REPORT_DATE=2026-05-21 npm run report:pdf \
  && REPORT_DATE=2026-05-21 WHATSAPP_NOTIFY=true npm run report:notify
```

`report:notify` is decoupled from `report:pdf` on purpose — re-rendering the PDF for a debug regen won't accidentally re-send. The script exits 0 (no-op) when `WHATSAPP_NOTIFY` is unset, so the cron line can carry it unconditionally and you flip the flag to enable.

**Suvidha report delivery (Google Drive — no WhatsApp).** The daily Cloud Function run (04:00 IST) WhatsApps the business report, then renders the focused **Suvidha** report and uploads it to a rolling **Google Drive folder** (`service/drive.js`) — the Suvidha report is **no longer sent over WhatsApp**. The folder always holds only the newest 7 reports (`suvidha-report-<date>.pdf`; the run deletes anything older, ranked by the date in the filename), and the business report's closing page prints the stable folder link, so recipients never need a new URL. Re-runs/backfills overwrite the same day's file in place — no duplicates. Requirements — **auth is the tricky part**: Google gives service accounts zero storage quota, so an SA can NEVER upload into a *My Drive* folder, no matter how it's shared (API error: "Service Accounts do not have storage quota"). Working options, in `service/drive.js` precedence order: **(1) OAuth as the folder owner** — create a Desktop-app OAuth client in `bwi-cabswalle`, run `node service/drive-auth.js` once as the folder's owner, and set `DRIVE_OAUTH_CLIENT_ID` / `DRIVE_OAUTH_CLIENT_SECRET` / `DRIVE_OAUTH_REFRESH_TOKEN` — keeps the existing My Drive folder + URL; **(2) a Workspace Shared Drive folder** shared with the runtime identities (`report-agent-sa@bwi-cabswalle.iam.gserviceaccount.com` in prod, `firebase-adminsdk-fgy4m@bwi-cabswalle.iam.gserviceaccount.com` locally) as Content Manager; or **(3) domain-wide delegation** (`DRIVE_IMPERSONATE_USER`). The **Google Drive API** must be enabled on `bwi-cabswalle` in every case, and `deploy.sh`/`deploy.ps1` forward whichever `DRIVE_*` vars exist in `.env` to the function. Other env: `DRIVE_FOLDER_ID` (default: the shared Suvidha folder), `DRIVE_KEEP_REPORTS` (default 7). The post-deploy smoke test (`?test=true`, fired by `deploy.ps1`/`deploy.sh`) WhatsApps the business report to `WHATSAPP_TEST_RECIPIENTS` only and exercises the Suvidha render + Drive upload (upload only — it never deletes). Local Suvidha test: `REPORT_DATE=… npm run report:suvidha:run && npm run report:suvidha:pdf && npm run report:suvidha:drive`. The old WhatsApp grain survives solely for manual/emergency sends (`npm run report:suvidha:notify`).

## Domain model

| term | direction | what it means |
|---|---|---|
| **Collection** | money in | gross payments received from drivers |
| **Revenue** | money in | cabswale's net take from a category (pre-GST, `/1.18`) |
| **Wallet Consumption** | money out | driver-wallet debits (booking + suvidha + others) |
| **Wallet Recharge** | money in | the inflow side of the driver wallet (walletTopUp credits) |
| **Value Provided** | engagement | distinct drivers who consumed a Cabswale service that day (B2B calls + Suvidha + B2C trips, deduplicated) |
| **Driver LTV** | cumulative ratio | cum pre-GST revenue ÷ cum distinct paying drivers, as of day d |
| **Daily ARPU** | per-day ratio | day's pre-GST revenue ÷ day's distinct paying drivers |

All calendar arithmetic is **`Asia/Kolkata`** (IST). Source tables store UTC `createdAt`; every L3 view buckets via `DATE(createdAt, 'Asia/Kolkata')`.

## Charts — source & logic

Every chart on the PDF, in the order it appears. **Source** is the raw BigQuery table; **L3 view** is the IST-bucketed view that `reports/<name>.js` reads from. ⏩ marks the series that have a 1-day forward forecast point (registered in `reports/forecast.js` `SERIES_UNION`).

### 1 · Value Drivers (Paid) (2 area-basic charts + breakdown)

Two charts: total distinct value-providing drivers + customer-side phone-exchange count. The three per-product driver counts (B2C, B2B, Suvidha) live in the breakdown table below the charts.

| chart | seriesKey | source tables | L3 view | logic |
|---|---|---|---|---|
| Total Unique Drivers Provided Value (Paid) ⏩ | `total_unique_drivers` | `B2bCalls` (senderId) + 8 `Suvidha*` (driverId) + `TripsConfirmed` (partnerId) | `v_value_provided_daily` | `COUNT(DISTINCT driverId)` per IST day over the global UNION of all three product lines |
| Value Customers (Phone Exchanged) ⏩ | `unique_customers` | `businessDataset.TripsConfirmed` | `v_value_provided_daily` | `COUNT(DISTINCT phoneNo)` per IST day — distinct customers who had their phone no. exchanged (customer side of the phone exchange, complement to `b2c_drivers_count`) |
| B2C Unique Count (breakdown only) | `b2c_drivers_count` | `businessDataset.TripsConfirmed` | `v_value_provided_daily` | `COUNT(DISTINCT partnerId)` per IST day — distinct drivers who paid a booking fee |
| B2B Unique Count (breakdown only) | `b2b_drivers_count` | `businessDataset.B2bCalls` | `v_value_provided_daily` | `COUNT(DISTINCT senderId)` per IST day, **HAVING `COUNT(senderId) > 3`** (high-volume callers only) |
| Suvidha Unique Count (breakdown only) | `unique_suvidha_drivers` | 8 `Suvidha*` tables | `v_value_provided_daily` | `COUNT(DISTINCT driverId)` per IST day over the UNION of all 8 Suvidha tables |

### 2 · Collection (1 area-basic chart + breakdown)

Single-series chart of `total_collection` (gross money in, all categories). Breakdown table lists the three biggest categories.

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Total Collection ⏩ | `total_collection` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount)` per IST day, **no category filter** (all categories) |
| Subscription Collection (breakdown only) | `subscription_collection` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount) WHERE category='subscription'` |
| Wallet Collection (breakdown only) | `wallet_collection` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount) WHERE category='wallet'` |
| Suvidha Collected (breakdown only) | `suvidha_collected` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount) WHERE category='suvidha'` (gross — tax included) |

### 3 · Revenue (1 area-basic chart + breakdown)

Cabswale's net revenue, pre-GST. Composited from three existing source views — **no new L3 view**.

| chart | seriesKey | source views | logic |
|---|---|---|---|
| Total Revenue ⏩ | `total_revenue` | `v_subscription_daily` + `v_booking_daily` + `v_collection_daily` (`WHERE category='suvidha'`) | `(s.revenue + b.booking_revenue + SUM(amount - suvidhaTax)) / 1.18` per IST day |
| Subscription Revenue (breakdown only) | `rev_subscription_revenue` | `v_subscription_daily` | `revenue / 1.18` |
| Booking Revenue (breakdown only) | `rev_booking_revenue` | `v_booking_daily` | `booking_revenue / 1.18` |
| Suvidha Revenue (breakdown only) | `rev_suvidha_revenue` | `v_collection_daily` | `SUM(amount - suvidhaTax) / 1.18 WHERE category='suvidha'` |

### 4 · Driver LTV (1 area-basic chart + breakdown)

Cumulative pre-GST revenue per paying driver, as of each IST day. Same 3 streams as Revenue (Payments + TripsConfirmed, no Wallet) — `LTV(d) × cum_paying_drivers(d) ≈ cum_total_revenue(d)`, internally consistent with the Revenue section to within ~1% (historical NULL-driverId tail).

| chart | seriesKey | source tables | L3 view | logic |
|---|---|---|---|---|
| Driver LTV ⏩ | `driver_ltv` | `Payments` + `TripsConfirmed` | `v_driver_ltv_daily` | `cum_revenue / cum_paying_drivers` per IST day. Numerator (all /1.18): `Payments.amount WHERE category='subscription'` + `(Payments.amount - suvidhaTax) WHERE category='suvidha'` + `TripsConfirmed.amount`. Denominator: distinct driverIds with revenue > 0 in any stream, cumulative to day d. TripsConfirmed attributed via `partnerId` (99.6% overlap with `Payments.driverId`) |
| Cumulative Pre-GST Revenue (breakdown only) | `driver_ltv_cum_revenue` | same | `v_driver_ltv_daily` | `cum_revenue` — running sum of the 3-stream numerator |
| Cumulative Paying Drivers (breakdown only) | `driver_ltv_cum_drivers` | same | `v_driver_ltv_daily` | `cum_paying_drivers` — running count of drivers who first contributed revenue by day d |

### 5 · Daily ARPU (1 area-basic chart + breakdown)

Single-day flow sibling to Driver LTV: that day's pre-GST revenue ÷ that day's distinct paying drivers. Same source view as LTV (`v_driver_ltv_daily`) so the two metrics share source-of-truth.

| chart | seriesKey | source tables | L3 view | logic |
|---|---|---|---|---|
| Daily ARPU ⏩ | `daily_arpu` | `Payments` + `TripsConfirmed` | `v_driver_ltv_daily` | `daily_revenue / daily_paying_drivers` per IST day. Same 3 streams as LTV, restricted to that day only |
| Daily Pre-GST Revenue (breakdown only) | `daily_arpu_revenue` | same | `v_driver_ltv_daily` | `daily_revenue` — sum of the 3-stream numerator on that day |
| Daily Paying Drivers (breakdown only) | `daily_arpu_drivers` | same | `v_driver_ltv_daily` | `daily_paying_drivers` = `COUNT(DISTINCT driverId)` with revenue > 0 on that day |

### 6 · Subscription Revenue (3 area-basic charts)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Total Subscription Revenue ⏩ | `subscription_revenue` | `businessDataset.Payments` | `v_subscription_daily` | `SUM(amount) WHERE category='subscription'` per IST day |
| New User Subscription Revenue | `new_user_subscription` | `businessDataset.Payments` | `v_subscription_daily` | Same rows, only where `istDate = MIN(istDate) OVER driverId` — driver's first-ever subscription day |
| Old User Subscription Revenue | `old_user_subscription` | `businessDataset.Payments` | `v_subscription_daily` | Same rows, where `istDate > MIN(istDate)` per driver (any renewal) |

### 7 · Booking Revenue (2 area-basic charts)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Booking Revenue ⏩ | `booking_revenue` | `businessDataset.TripsConfirmed` | `v_booking_daily` | `SUM(amount)` per IST day — one row per phone-number exchange = one paid confirmation |
| Trips with Phone Exchange | `trips_phone_exchange` | `businessDataset.TripsConfirmed` | `v_booking_daily` | `COUNT(DISTINCT tripId)` per IST day |

### 8 · Suvidha Revenue (3 area-basic charts)

All 3 are headline metrics — values shown large above each chart. Revenue = `serviceCharge / 1.18` (18% GST removed). `Total = Taxes + Challan`.

| chart | seriesKey | source tables | L3 view | logic |
|---|---|---|---|---|
| Total Suvidha Revenue ⏩ | `suvidha_total_revenue` | all 7 (rows below) | `v_suvidha_daily` | `SUM(serviceCharge / 1.18)` across all Suvidha tables, per IST day |
| Taxes Revenue ⏩ | `suvidha_taxes_revenue` | `SuvidhaBorderTax` + `SuvidhaPuc` + `SuvidhaRcMobileUpdate` + `SuvidhaStateTax` + `SuvidhaStateTaxCheck` | `v_suvidha_daily` | `SUM(serviceCharge / 1.18) WHERE grp='non_challan'` |
| Challan Revenue ⏩ | `suvidha_challan_revenue` | `SuvidhaChallanRequests` + `SuvidhaChallanCheck` | `v_suvidha_daily` | `SUM(serviceCharge / 1.18) WHERE grp='challan'` |

### 9 · Users (2 area-basic charts)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Onboarded Drivers ⏩ | `onboarded_users` | `businessDataset.drivers` | `v_users_daily` | `COUNT(*)` per `DATE(onboardedAt, 'Asia/Kolkata')` — pure flow metric |
| Premium Drivers ⏩ | `premium_users_daily` | `businessDataset.DriverDailySnapshot` | — (direct table read) | `premiumDrivers` per `snapshotDate` — total premium count frozen at the post-midnight snapshot, a real per-day stock series |

> The breakdown-table metric `premium_users` reads the same snapshot column (current = `reportDate`'s row, prior = `reportDate-1`'s row), so no `priorMetricValue()` workaround.

### 10 · Active Users (1 area-basic chart)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Daily active drivers ⏩ | `active_users_daily` | `businessDataset.DriverDailySnapshot` | `v_active_users_daily` | `activeToday` column per IST day — drivers whose `lastAccess` fell on that calendar day in IST, captured at the post-midnight snapshot. The 7d / 30d headline numbers come from the same snapshot's `activeUsers7d` / `activeUsers30d` columns (single-row lookup per day, not the view) |

> **About `drivers.lastAccess`.** It's a moving-max per driver, so any past window queried live drifts as drivers access again later. The snapshot table freezes the windowed counts once a day (written by `syncTableDaily` in `bwi-cabswalle/functions/process/bigQuerySync.js` right after `syncBusinessDrivers()`), giving a real per-day fact without that bias. `production.driverDailyStats` is no longer used.

### 11 · Wallet (4 area-basic charts + breakdown)

Two headline metrics side by side: **Wallet Consumption** (total debits) and **Wallet Recharge** (total credits). The breakdown table lists the three debit sub-components. Recharge and Consumption live in different views — `v_wallet_topup_daily` filters to `type='credit'` and excludes test drivers (`businessDataset.TestingDriverId`), while `v_consumption_daily` carries the raw debit categories with no such filter.

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Wallet Recharge ⏩ | `wallet_topup` | `businessDataset.Wallet` | `v_wallet_topup_daily` | `SUM(amount) WHERE category='walletTopUp' AND type='credit' AND driverId NOT IN TestingDriverId` |
| Wallet Consumption ⏩ | `wallet_consumption` | `businessDataset.Wallet` | `v_consumption_daily` | `SUM(amount) WHERE category IN ('booking','suvidha','others')` per IST day |
| Booking | `booking_consumption` | `businessDataset.Wallet` | `v_consumption_daily` | `SUM(amount) WHERE category='booking'` |
| Suvidha | `suvidha_consumption` | `businessDataset.Wallet` | `v_consumption_daily` | `SUM(amount) WHERE category='suvidha'` |

## Caveats worth knowing

- Per-category sums in Wallet (Consumption side), Collection, Subscription Revenue and Booking Revenue include occasional refund rows mixed in (small effect — ~3% on booking). No explicit refund / `type` filter today; documented, not a bug. Wallet **Recharge** is the exception — `v_wallet_topup_daily` filters to `type='credit'` and excludes test drivers.
- `subscription_collection` (Collection section) and `subscription_revenue` (Subscription section) are the same `Payments.category='subscription'` rows summed the same way — by design.
- `wallet_collection` (Collection) is the *inflow* side of `Wallet`; `wallet_consumption` (Wallet) is the *outflow* side. Two ends of the same wallet.
- `driver_ltv_cum_revenue` undercounts `total_revenue` cumulative by ~1% (~₹4.6 lakh, constant since at least April 2026) — this is the historical tail of NULL-driverId / NULL-partnerId rows from the pre-attribution era. `daily_arpu_revenue` shows the same drift live (~0.7% / day).
- Driver LTV and Daily ARPU share a single L3 view (`v_driver_ltv_daily`) so they can never drift apart relative to each other or to the underlying 3-stream revenue definition.
- B2B Unique Count (Value Drivers breakdown) is filtered to `HAVING COUNT(senderId) > 3` — single-call drivers are excluded as noise. The deduplicated `total_unique_drivers` is **not** filtered (every distinct sender counts toward the total).

## Adding a new chart

Five edits, in this order:

1. **`reports/sql/v_<name>_daily.sql`** — define / widen the IST-bucketed view (`CREATE OR REPLACE VIEW`, idempotent — reapplied by every rollup). Skip when the data already exists in a sibling view (e.g. `revenue.js` reuses three existing views and adds none).
2. **`reports/<report>.js`** — export `{ REPORT_NAME, build(reportDate) -> { metrics, series } }`. Emit headline + breakdown `metrics` rows and a 7-day `series` array. See `reports/driver-ltv.js` for the minimal single-chart shape; `reports/suvidha.js` for the multi-chart shape.
3. **`reports/run.js`** — add `require('./<report>')` to the `REPORTS` array (order doesn't matter for the rollup; it affects the order metrics are logged to stdout, not the PDF layout).
4. **`reports/forecast.js`** — append the headline series to `SERIES_UNION` for a 1-day forward forecast tail and expected-range grounding. Series not registered here render with no forecast continuation.
5. **`service/render.js`** — add a `SECTIONS` entry. Single chart = set `chartType: 'area-basic'`. Multi-chart = set `multiCharts: [{series, title}, …]` (each subseries gets its own chart, every 3rd starting a new page). The `SECTIONS` array order is the **page order** of the PDF.

## Files

```
reports/
  sql/
    v_active_users_daily.sql   active-drivers count per IST day (DriverDailySnapshot)
    v_booking_daily.sql        TripsConfirmed: SUM(amount), COUNT(DISTINCT tripId) per IST day
    v_collection_daily.sql     Payments: SUM(amount), SUM(suvidhaTax) per (IST day, category)
    v_consumption_daily.sql    Wallet: SUM(amount) per (IST day, category) — debits + topUp
    v_driver_ltv_daily.sql     Driver LTV + Daily ARPU — Payments + TripsConfirmed, /1.18
    v_membership_daily.sql     active premium membership count per IST day
    v_subscription_daily.sql   Payments(category='subscription'): revenue, new vs old per day
    v_suvidha_daily.sql        8 Suvidha* tables: serviceCharge, by challan / non_challan
    v_users_daily.sql          drivers: onboarded count per IST day
    v_value_provided_daily.sql Value-Providing drivers — B2B + Suvidha + B2C dedup'd per day
    v_wallet_topup_daily.sql   Wallet(category='walletTopUp', type='credit'), excl. TestingDriverId
  value-drivers.js      section 1 (Value Drivers — Paid)
  collection.js         section 2 (Collection)
  revenue.js            section 3 (Revenue — composited from 3 views)
  driver-ltv.js         section 4 (Driver LTV — cumulative)
  daily-arpu.js         section 5 (Daily ARPU — single-day flow)
  subscription.js       section 6 (Subscription Revenue + active membership)
  booking.js            section 7 (Booking Revenue)
  suvidha.js            section 8 (Suvidha Revenue)
  users.js              section 9 (Users — onboarded + premium)
  active-users.js       section 10 (Active Users)
  consumption.js        section 11 (Wallet)
  forecast.js           AI.FORECAST / TimesFM — projection + grounding
  insights.js           AI.GENERATE prose (dormant unless AI_INSIGHTS=true)
  run.js                rollup entry point — orchestrates all of the above
  lib.js                shared infra (BQ client, IST helpers, replaceScope)
service/
  charts.js             ECharts SVG SSR — areaChart, areaBasicChart, stackedAreaChart, barChart
  render.js             pdfmake — SECTIONS array drives layout; reads reporting.* only
  notify.js             WhatsApp delivery — PDF → GCS signed URL → Interakt template POST
  drive.js              Suvidha delivery — PDF → Google Drive folder, rolling last-7 cleanup
  drive-auth.js         one-time OAuth consent helper — mints DRIVE_OAUTH_REFRESH_TOKEN
```
