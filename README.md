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
| `WHATSAPP_TEMPLATE_NAME` | `daily_business_report` | Default. Must be an approved template tied to a PublicAPI campaign. |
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

## Domain model

| term | direction | what it means |
|---|---|---|
| **Collection** | money in | gross payments received from drivers |
| **Revenue** | money in | cabswale's net take from a category |
| **Consumption** | money out | driver-wallet debits (booking / suvidha / others) |
| **Wallet Top-up** | money in | the inflow side of the driver wallet |

All calendar arithmetic is **`Asia/Kolkata`** (IST). Source tables store UTC `createdAt`; every L3 view buckets via `DATE(createdAt, 'Asia/Kolkata')`.

## Charts — source & logic

Every chart on the PDF, in the order it appears. **Source** is the raw BigQuery table; **L3 view** is the IST-bucketed view that `reports/<name>.js` reads from. ⏩ marks the series that have a 1-day forward forecast point (registered in `reports/forecast.js` `SERIES_UNION`).

### 1 · Collection (stacked area)

A single stacked-area chart; the **stack-total label** appears above the stack at every actual day, with a dashed 1-day forecast continuation on the total.

| chart layer | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Stack top (forecast line) ⏩ | `total_collection` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount)` per IST day, **no category filter** (all categories) |
| Band (bottom) | `subscription_collection` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount) WHERE category='subscription'` |
| Band (middle) | `wallet_collection` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount) WHERE category='wallet'` |
| Band (top) | `suvidha_collected` | `businessDataset.Payments` | `v_collection_daily` | `SUM(amount) WHERE category='suvidha'` (gross — tax included) |

### 2 · Subscription Revenue (4 area-basic charts)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Total Subscription Revenue ⏩ | `subscription_revenue` | `businessDataset.Payments` | `v_subscription_daily` | `SUM(amount) WHERE category='subscription'` per IST day |
| New-user Subscription | `new_user_subscription` | `businessDataset.Payments` | `v_subscription_daily` | Same rows, only where `istDate = MIN(istDate) OVER driverId` — driver's first-ever subscription day |
| Old-user Subscription | `old_user_subscription` | `businessDataset.Payments` | `v_subscription_daily` | Same rows, where `istDate > MIN(istDate)` per driver (any renewal) |
| Active Membership (period-overlap) ⏩ | `active_membership` | `businessDataset.DriversMembershipHistory` | `v_membership_daily` | `COUNT(DISTINCT driverId)` where `startDate ≤ D ≤ COALESCE(endDate, '9999-12-31')` — true per-day active count, immune to current-state `active` flag drift |

> The previous active-membership definition (`production.drivers.membershipActive = TRUE`) lagged reality by ~1 day and had no historical reconstruction. The period-overlap definition is ~7% lower on cutover day and fixes both.

### 3 · Booking Revenue (2 area-basic charts)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Booking Revenue ⏩ | `booking_revenue` | `businessDataset.TripsConfirmed` | `v_booking_daily` | `SUM(amount)` per IST day — one row per phone-number exchange = one paid confirmation |
| Trips with Phone Exchange | `trips_phone_exchange` | `businessDataset.TripsConfirmed` | `v_booking_daily` | `COUNT(DISTINCT tripId)` per IST day |

### 4 · Suvidha Collection (3 area-basic charts)

`v_suvidha_daily` is a `UNION ALL` of 8 Suvidha-service source tables, tagged `challan` or `non_challan`.

| chart | seriesKey | source tables | L3 view | logic |
|---|---|---|---|---|
| Total (all 8) ⏩ | `suvidha_total` | all 8 (rows below) | `v_suvidha_daily` | `SUM(amount)` across all Suvidha tables, gross (tax included), per IST day |
| Non-Challan ⏩ | `suvidha_non_challan` | `SuvidhaAitp` + `SuvidhaBorderTax` + `SuvidhaPuc` + `SuvidhaRcMobileUpdate` + `SuvidhaStateTax` + `SuvidhaStateTaxCheck` | `v_suvidha_daily` | `SUM(amount) WHERE grp='non_challan'` |
| Challan ⏩ | `suvidha_challan` | `SuvidhaChallanRequests` + `SuvidhaChallanCheck` | `v_suvidha_daily` | `SUM(amount) WHERE grp='challan'` |

### 5 · Users (2 area-basic charts)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Onboarded Drivers ⏩ | `onboarded_users` | `businessDataset.drivers` | `v_users_daily` | `COUNT(*)` per `DATE(onboardedAt, 'Asia/Kolkata')` — pure flow metric |
| Premium Drivers ⏩ | `premium_users_daily` | `businessDataset.DriverDailySnapshot` | — (direct table read) | `premiumDrivers` per `snapshotDate` — total premium count frozen at the post-midnight snapshot, a real per-day stock series |

> The breakdown-table metric `premium_users` reads the same snapshot column (current = `reportDate`'s row, prior = `reportDate-1`'s row), so no `priorMetricValue()` workaround.

### 6 · Active Users (1 area-basic chart)

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Daily active drivers ⏩ | `active_users_daily` | `businessDataset.DriverDailySnapshot` | `v_active_users_daily` | `activeToday` column per IST day — drivers whose `lastAccess` fell on that calendar day in IST, captured at the post-midnight snapshot. The 7d / 30d headline numbers come from the same snapshot's `activeUsers7d` / `activeUsers30d` columns (single-row lookup per day, not the view) |

> **About `drivers.lastAccess`.** It's a moving-max per driver, so any past window queried live drifts as drivers access again later. The snapshot table freezes the windowed counts once a day (written by `syncTableDaily` in `bwi-cabswalle/functions/process/bigQuerySync.js` right after `syncBusinessDrivers()`), giving a real per-day fact without that bias. `production.driverDailyStats` is no longer used.

### 7 · Wallet (4 area-basic charts)

All four come from the same source. `wallet_consumption` is the **debit-only** outflow total; `wallet_topup` is the credit-only inflow side, kept separate from the total.

| chart | seriesKey | source table | L3 view | logic |
|---|---|---|---|---|
| Wallet ⏩ | `wallet_consumption` | `businessDataset.Wallet` | `v_consumption_daily` | `SUM(amount) WHERE category IN ('booking','suvidha','others')` per IST day |
| Booking | `booking_consumption` | `businessDataset.Wallet` | `v_consumption_daily` | `SUM(amount) WHERE category='booking'` |
| Suvidha | `suvidha_consumption` | `businessDataset.Wallet` | `v_consumption_daily` | `SUM(amount) WHERE category='suvidha'` |
| Wallet Top-up ⏩ | `wallet_topup` | `businessDataset.Wallet` | `v_consumption_daily` | `SUM(amount) WHERE category='walletTopUp'` (credit-only inflow) |

## Caveats worth knowing

- Per-category sums in Wallet, Collection, Subscription Revenue and Booking Revenue include occasional refund rows mixed in (small effect — ~3% on booking). No explicit refund / `type` filter today; documented, not a bug.
- `subscription_collection` (Collection section) and `subscription_revenue` (Subscription section) are the same `Payments.category='subscription'` rows summed the same way — by design.
- `wallet_collection` (Collection) is the *inflow* side of `Wallet`; `wallet_consumption` (Wallet) is the *outflow* side. Two ends of the same wallet.
- A small visible gap can appear between the top of the Collection stack and the dashed total-forecast line if `Payments` carries a 4th category we don't plot — the total includes it, the bands don't.

## Adding a new chart

Four edits, in this order:

1. **`reports/sql/v_<name>_daily.sql`** — define / widen the IST-bucketed view (`CREATE OR REPLACE VIEW`, idempotent — reapplied by every rollup).
2. **`reports/<report>.js`** — extend the `defs` / `METRICS` array so 1 metric row + 7 series rows land in `reporting.*`.
3. **`reports/forecast.js`** — append to `SERIES_UNION` for a 1-day forward forecast tail and expected-range grounding.
4. **`service/render.js`** — add a `multiCharts` entry under the right section (the area-basic-per-series pattern used by every section except Collection).

## Files

```
reports/
  sql/*.sql             L3 IST-bucketed views (idempotent)
  collection.js         section 1 (Payments)
  subscription.js       section 2 (Payments + DriversMembershipHistory)
  booking.js            section 3 (TripsConfirmed)
  suvidha.js            section 4 (8 Suvidha* tables)
  users.js              section 5 (drivers)
  active-users.js       section 6 (DriverDailySnapshot)
  consumption.js        section 7 (Wallet)
  forecast.js           AI.FORECAST / TimesFM — projection + grounding
  insights.js           AI.GENERATE prose (dormant unless AI_INSIGHTS=true)
  run.js                rollup entry point — orchestrates all of the above
  lib.js                shared infra (BQ client, IST helpers, replaceScope)
service/
  charts.js             ECharts SVG SSR — areaChart, areaBasicChart, stackedAreaChart, barChart
  render.js             pdfmake — SECTIONS array drives layout; reads reporting.* only
  notify.js             WhatsApp delivery — PDF → GCS signed URL → Interakt template POST
```
