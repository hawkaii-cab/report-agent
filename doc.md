# report-agent — Source & Logic Reference

## Architecture

```
businessDataset.* / production.* / expenses.*              ← source tables
        ↓
reports/sql/v_*_daily.sql                                  ← L3 views (IST-bucketed, idempotent CREATE OR REPLACE VIEW)
        ↓
reports/<name>.js  ( build(reportDate) → { metrics, series } )
reports/forecast.js  (AI.FORECAST / TimesFM → grounding + 1-day projection)
reports/insights.js  (AI.GENERATE / Gemini 2.5 Flash → prose paragraph per section)
        ↓
reports/run.js  (orchestrator: applyViews → forecast → each report → insights → writeReportMetrics/Timeseries)
        ↓
reporting.ReportMetrics  /  reporting.ReportTimeseries      ← BQ tables (rollup output)
        ↓
service/render.js  ← SECTIONS array drives layout · pdfmake + ECharts-SSR svg charts
        ↓
out/report-<date>.pdf
```

Two layers joined through BigQuery `reporting.*` — rollup and render never share JS state.

**Calendar:** all arithmetic is `Asia/Kolkata` (IST). Source tables store UTC `createdAt`; every L3 view buckets via `DATE(createdAt, 'Asia/Kolkata')`.

---

## Domain Model

| Term | Direction | Meaning |
|------|-----------|---------|
| **Collection** | money in | gross payments received from drivers (Payments table, all categories) |
| **Revenue** | money in | cabswale's net take, pre-GST (amount / 1.18) |
| **Wallet Consumption** | money out | driver-wallet debits (booking + suvidha + others categories) |
| **Wallet Recharge** | money in | wallet top-up credits (walletTopUp type=credit) |
| **Value Provided** | engagement | distinct drivers who used any Cabswale service that day (B2B + Suvidha + B2C, deduplicated) |
| **Driver LTV** | cumulative ratio | cumulative pre-GST revenue ÷ cumulative distinct paying drivers, as of day d |
| **Daily ARPU** | per-day ratio | day's pre-GST revenue ÷ day's distinct paying drivers |
| **Premium Membership** | subscription | active paid subscription (DriversMembershipHistory period overlap) |
| **Profit** | net | Revenue − (Marketing Expense + Tech Expense + Other Expense) |

---

## Source Tables (businessDataset)

| Table | Schema (key columns) | Used By |
|-------|---------------------|---------|
| `Payments` | `createdAt`, `driverId`, `category`, `amount`, `suvidhaTax` | collection, revenue, subscription, suvidha, driver-ltv, daily-arpu |
| `TripsConfirmed` | `createdAt`, `tripId`, `partnerId`, `phoneNo`, `amount` | booking, value-drivers, driver-ltv, daily-arpu |
| `B2bCalls` | `createdAt`, `senderId` | value-drivers |
| `SuvidhaChallanRequests` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha, value-drivers |
| `SuvidhaChallanCheck` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha, value-drivers |
| `SuvidhaAitp` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha |
| `SuvidhaBorderTax` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha, value-drivers |
| `SuvidhaPuc` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha, value-drivers |
| `SuvidhaRcMobileUpdate` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha, value-drivers |
| `SuvidhaStateTax` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha, value-drivers |
| `SuvidhaStateTaxCheck` | `createdAt`, `driverId`, `amount`, `serviceCharge` | suvidha, value-drivers |
| `Wallet` | `createdAt`, `driverId`, `category`, `amount`, `type` | consumption |
| `drivers` | `driverId`, `onboardedAt`, `premium`, `membershipPlan`, `lastAccess` | users |
| `DriverDailySnapshot` | `snapshotDate`, `premiumDrivers`, `activeToday`, `activeUsers7d`, `activeUsers30d`, `activeMemberships` | users, active-users, subscription |
| `DriversMembershipHistory` | `driverId`, `startDate`, `endDate`, `plan` | subscription, driver-ltv |
| `TestingDriverId` | `driverId` | consumption (exclusion filter) |

### Source Tables (expenses.*)

| Table | Schema | Used By |
|-------|--------|---------|
| `expenses.marketingExpense` | `Date_`, `Google_Ads`, `Influencer` | expense |
| `expenses.techExp` | `Date_`, 18 vendor columns (`Google_cloud`, `customer_Interakt_`, …) | tech-expense |
| `expenses.complaincesAndAccounts` | `Month_`, `Accounting`, `Legal` | other-expense |
| `expenses.infra` | `Month_`, `Gurgaon_Office_Rent`, `Saharanpur_Office_Rent`, `Gurgaon_Office_expenses`, `Saharanpur_Office_Expenses` | other-expense |
| `expenses.3rdPartyPayments` | `Date_`, `Tax_Vendor` | other-expense |

---

## L3 Views (reports/sql/)

### `v_collection_daily`

Buckets `Payments` by IST day and category. Core view for collection, revenue, and suvidha metrics.

```sql
SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, category,
  SUM(amount) AS amount, SUM(IFNULL(suvidhaTax, 0)) AS suvidhaTax
FROM businessDataset.Payments GROUP BY 1, 2
```

### `v_subscription_daily`

Subscription revenue per IST day, split into new (driver's first-ever subscription) vs old (renewal). Uses `MIN(createdAt) OVER (PARTITION BY driverId)` to compute first subscription date.

```sql
SELECT istDate, SUM(amount) AS revenue, COUNT(*) AS payment_count,
  SUM(IF(istDate = firstDate, amount, 0)) AS new_user_revenue,
  SUM(IF(istDate > firstDate, amount, 0)) AS old_user_revenue
FROM (SELECT ..., MIN(DATE(createdAt)) OVER (PARTITION BY driverId) AS firstDate ...)
GROUP BY istDate
```

### `v_booking_daily`

TripsConfirmed bucketed by IST day — revenue and trip count.

```sql
SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate,
  SUM(amount) AS booking_revenue, COUNT(DISTINCT tripId) AS trips_phone_exchange
FROM businessDataset.TripsConfirmed GROUP BY 1
```

### `v_suvidha_daily`

Unions all 8 Suvidha tables, tagged as `challan` (2 tables) or `non_challan` (6 tables). Exposes both `amount` (gross, GST-inclusive) and `serviceCharge` (pre-GST service fee).

| grp | Tables |
|-----|--------|
| `challan` | `SuvidhaChallanRequests`, `SuvidhaChallanCheck` |
| `non_challan` | `SuvidhaAitp`, `SuvidhaBorderTax`, `SuvidhaPuc`, `SuvidhaRcMobileUpdate`, `SuvidhaStateTax`, `SuvidhaStateTaxCheck` |

### `v_value_provided_daily`

Three separate CTEs that are joined:
- **B2B**: `COUNT(DISTINCT senderId)` from `B2bCalls`, filtered to `HAVING COUNT(senderId) > 3` (high-volume callers only). Single-call drivers are excluded as noise.
- **Suvidha**: `COUNT(DISTINCT driverId)` across 7 of the 8 Suvidha tables (excludes SuvidhaAitp).
- **B2C**: `COUNT(DISTINCT partnerId)` from `TripsConfirmed` (unique drivers who paid a booking fee) + `COUNT(DISTINCT phoneNo)` (unique customers who had their phone exchanged).
- **Total**: `COUNT(DISTINCT driverId)` over the global UNION of B2B + 7 Suvidha + B2C. The B2B HAVING filter does NOT apply here (every sender counts toward the total).

### `v_users_daily`

```sql
SELECT DATE(onboardedAt, 'Asia/Kolkata') AS istDate,
  COUNT(*) AS onboarded_users, COUNTIF(premium = TRUE) AS premium_onboarded
FROM businessDataset.drivers GROUP BY 1
```
Note: `premium_onboarded` is a cohort-quality view (onboarding-day drivers who later became premium). The current premium stock count comes from `DriverDailySnapshot`.

### `v_active_users_daily`

Trivial passthrough of `DriverDailySnapshot.activeToday` — drivers whose `lastAccess` fell on that calendar day, captured at the post-midnight snapshot.

### `v_consumption_daily`

Wallet debits per IST day by category (`booking`, `suvidha`, `others`, `walletTopUp`). Excludes test drivers via `TestingDriverId` and filters to `type='debit'`.

### `v_wallet_topup_daily`

Wallet credits (`type='credit'`, `category='walletTopUp'`), excluding test drivers.

### `v_membership_daily`

Active premium membership count per IST day from `DriversMembershipHistory` using period overlap. Generates a date array from min startDate to current date, JOINs each membership period (startDate ≤ day ≤ endDate). NULL endDate is treated as open-ended. Rows with endDate < startDate (≈48 invalid rows) are excluded. More accurate than `drivers.membershipActive` which lags ~1 day for same-day expirations.

### `v_driver_ltv_daily`

Core view for both Driver LTV (cumulative) and Daily ARPU (single-day). Three revenue streams:

```
Payments.amount                       WHERE category='subscription'   → /1.18
Payments.amount - suvidhaTax          WHERE category='suvidha'        → /1.18
TripsConfirmed.amount                                                   → /1.18
```

TripsConfirmed uses `partnerId` as `driverId` (99.6% overlap with Payments.driverId, confirmed 2026-05-26). Rows with NULL driverId or revenue ≤ 0 are excluded.

Output: `daily_revenue`, `daily_paying_drivers`, `daily_arpu`, `cum_revenue`, `cum_paying_drivers`, `ltv`.

### `v_expense_daily`

Monthly-averaged marketing expenses. Each month's total is spread evenly across calendar days: `month_total / days_in_month`. Two components: `Google_Ads` + `Influencer`.

### `v_tech_expense_daily`

Monthly-averaged tech expenses. Same spreading approach as marketing. 18 vendor columns (Google Cloud, Interakt, OTP Less, etc.). Active components are dynamically filtered in the JS module.

### `v_other_expense_daily`

Monthly-averaged compliance + office infra + tax vendor expenses. Three source tables unioned:
- `complaincesAndAccounts`: `Accounting`, `Legal` (parsed from `Month_` using `PARSE_DATE('%B %y', Month_)`)
- `infra`: `Gurgaon_Office_Rent` + `Saharanpur_Office_Rent`, `Gurgaon_Office_expenses` + `Saharanpur_Office_Expenses`
- `3rdPartyPayments`: `Tax_Vendor` (bucketed by `DATE_TRUNC(Date_, MONTH)`)

Each monthly total is spread evenly via `GENERATE_DATE_ARRAY(month_start, LAST_DAY(month_start, MONTH))`.

### `v_profit_daily`

Composites the profit view from revenue and expense views:

```
Net Revenue     = (Subscription + Booking + Suvidha Net) / 1.18
Total Expense   = Marketing + Tech + Other
Profit          = Net Revenue − Total Expense
```

---

## Reports (reports/*.js)

Each module exports `{ REPORT_NAME, build(reportDate) → { metrics, series } }`.

### 1. `value-drivers.js` — Value Drivers (Paid)
**Section:** 5 metrics, section `value_drivers`

| metricKey | metricLabel | section | unit |
|-----------|-------------|---------|------|
| `total_unique_drivers` | Total Unique Drivers Provided Value (Paid) | headline | count |
| `unique_customers` | Value Customers (Phone Exchanged) | breakdown | count |
| `b2c_drivers_count` | B2C Unique Count | breakdown | count |
| `b2b_drivers_count` | B2B Unique Count | breakdown | count |
| `unique_suvidha_drivers` | Suvidha Unique Count | breakdown | count |

**Source:** `v_value_provided_daily` (all 5 metrics from one view row per day)

### 2. `collection.js` — Collection
**Section:** 5 metrics (1 headline + 4 breakdown), 4 trend series

| metricKey | metricLabel | section | source |
|-----------|-------------|---------|--------|
| `total_collection` | Total Collection | headline | `v_collection_daily` SUM(all categories) |
| `subscription_collection` | Subscription Collection | breakdown | SUM WHERE category='subscription' |
| `wallet_collection` | Wallet Collection | breakdown | SUM WHERE category='wallet' |
| `suvidha_collected` | Suvidha Collection (Direct) | breakdown | SUM WHERE category='suvidha' (gross, tax included) |
| `suvidha_tax` | Suvidha Tax Amount | breakdown | SUM(suvidhaTax) WHERE category='suvidha' |

Note: `subscription_collection` and `subscription_revenue` (from revenue.js) are the same Payments rows summed the same way — by design.

### 3. `revenue.js` — Revenue (composited)
**Section:** 4 metrics (1 headline + 3 breakdown), 1 trend series

| metricKey | metricLabel | unit | logic |
|-----------|-------------|------|-------|
| `total_revenue` | Total Revenue | inr | `(sub.revenue + booking_revenue + suvidha_net) / 1.18` |
| `rev_subscription_revenue` | Subscription Revenue | inr | `sub.revenue / 1.18` |
| `rev_booking_revenue` | Booking Revenue | inr | `booking_revenue / 1.18` |
| `rev_suvidha_revenue` | Suvidha Revenue | inr | `(amount - suvidhaTax) / 1.18` |

**Sources:** `v_subscription_daily` + `v_booking_daily` + `v_collection_daily` (suvidha category). Composited, no single L3 view.

### 4. `subscription.js` — Subscription Revenue + Membership
**Section:** 4 metrics (1 headline + 3 breakdown), 5 trend series

| metricKey | metricLabel | section | logic |
|-----------|-------------|---------|-------|
| `subscription_revenue` | Subscription Revenue | headline | `v_subscription_daily.revenue / 1.18` |
| `new_user_subscription` | New User Subscription Revenue | breakdown | SUMS first-ever subscription revenue per driver |
| `old_user_subscription` | Old User Subscription Revenue | breakdown | SUMS renewal subscription revenue per driver |
| `active_membership` | Active Membership | breakdown | `v_membership_daily.active_count` (period overlap) |

### 5. `booking.js` — Booking Revenue
**Section:** 2 metrics (1 headline + 1 breakdown), 2 trend series

| metricKey | metricLabel | unit | logic |
|-----------|-------------|------|-------|
| `booking_revenue` | Booking Revenue | inr | `booking_revenue / 1.18` |
| `trips_phone_exchange` | Trips with Phone Exchange | count | `COUNT(DISTINCT tripId)` |

### 6. `suvidha.js` — Suvidha Revenue
**Section:** 7 metrics (4 headline + 3 breakdown), 7 trend series

| metricKey | metricLabel | section | logic |
|-----------|-------------|---------|-------|
| `suvidha_total_revenue` | Total Suvidha Revenue | headline | SUM(serviceCharge / 1.18), all groups |
| `suvidha_taxes_revenue` | Taxes Revenue | headline | SUM(serviceCharge / 1.18), non-challan only |
| `suvidha_challan_revenue` | Challan Revenue | headline | SUM(serviceCharge / 1.18), challan only |
| `suvidha_total_gross` | Total (including GST) | breakdown | SUM(serviceCharge), all groups (no /1.18) |
| `suvidha_taxes_gross` | Taxes (including GST) | breakdown | SUM(serviceCharge), non-challan only |
| `suvidha_challan_gross` | Challan (including GST) | breakdown | SUM(serviceCharge), challan only |
| `suvidha_total_collection` | Suvidha Total Collection | headline | SUM(amount) from `v_collection_daily` (suvidha) + SUM(amount) from `v_consumption_daily` (suvidha) — direct collection + wallet consumption |

Revenue = `net_revenue` from the Suvidha views (where for challan requests, the GST is already handled and net equals gross serviceCharge; for all other services, `net_revenue` is `serviceCharge / 1.18`). Gross = `serviceCharge` raw. The `amount` columns from `v_collection_daily` and `v_consumption_daily` are used to calculate `suvidha_total_collection`.

### 7. `users.js` — Users
**Section:** 2 metrics (1 headline + 1 breakdown), 2 trend series

| metricKey | metricLabel | logic |
|-----------|-------------|-------|
| `onboarded_users` | Onboarded Users | COUNT(*) per `DATE(onboardedAt, 'Asia/Kolkata')` — pure flow metric |
| `premium_users` | Premium Users | `DriverDailySnapshot.premiumDrivers` for reportDate — stock count |

**Source (onboarded):** `v_users_daily`  
**Source (premium):** `DriverDailySnapshot` (direct table read, not a view)

### 8. `active-users.js` — Active Users
**Section:** 3 headline metrics, 2 trend series

| metricKey | metricLabel | logic |
|-----------|-------------|-------|
| `active_users_daily` | Daily Active Users | `DriverDailySnapshot.activeToday` |
| `active_users_7d` | Active Users (7 days) | `DriverDailySnapshot.activeUsers7d` |
| `active_users_30d` | Active Users (30 days) | `DriverDailySnapshot.activeUsers30d` |

**Important:** `drivers.lastAccess` is a moving-max per driver — NOT a per-day fact. Queries against it drift over time. The `DriverDailySnapshot` table (written by `syncTableDaily` in `bwi-cabswalle/functions/process/bigQuerySync.js`) freezes the windowed counts once a day, giving a true per-day series. Only `DriverDailySnapshot` is sanctioned; `production.driverDailyStats` is retired.

### 9. `consumption.js` — Wallet
**Section:** 5 metrics (2 headline + 3 breakdown), 5 trend series

| metricKey | metricLabel | section | logic |
|-----------|-------------|---------|-------|
| `wallet_consumption` | Wallet Consumption | headline | SUM WHERE category IN ('booking','suvidha','others') |
| `wallet_topup` | Wallet Recharge | headline | SUM WHERE category='walletTopUp' AND type='credit' |
| `booking_consumption` | Booking | breakdown | SUM WHERE category='booking' |
| `suvidha_consumption` | Suvidha | breakdown | SUM WHERE category='suvidha' |
| `others_consumption` | Other | breakdown | SUM WHERE category='others' |

**Sources:** `v_consumption_daily` (debits) + `v_wallet_topup_daily` (credits — separate view with type='credit' and TestingDriverId exclusion).

Note: Wallet **Collection** (Collection section) is the *inflow* side via Payments; Wallet **Consumption** (this section) is the *outflow* side via Wallet debits. Two ends of the same wallet.

### 10. `driver-ltv.js` — Driver LTV
**Section:** 3 metrics (1 headline + 2 breakdown), 1 trend series

| metricKey | metricLabel | unit | logic |
|-----------|-------------|------|-------|
| `driver_ltv` | Driver LTV (Pre-GST Revenue per Paying Driver) | inr | `cum_revenue / cum_paying_drivers` (all-time) |
| `driver_ltv_cum_drivers` | Cumulative Paying Drivers (all-time) | count | running total of distinct first-revenue drivers |
| `subscription_commitment_months` | Average Subscription / year | months | Total subscription months (last 12 months) / unique drivers who paid. Plan→months map: daily=1/30, weekly=0.25, monthly=1, twomonthly=2, quarterly=3, halfyearly=6, yearly=12, plusplan=1. Joins Payments → DriversMembershipHistory (prior plans) → drivers (current plan). |

**LTV source:** `v_driver_ltv_daily`  
**Subscription commitment source:** Direct query against Payments + DriversMembershipHistory + drivers (raw tables, not a view)

### 11. `daily-arpu.js` — Daily ARPU
**Section:** 3 metrics (1 headline + 2 breakdown), 1 trend series

| metricKey | metricLabel | logic |
|-----------|-------------|-------|
| `daily_arpu` | Daily ARPU | `daily_revenue / daily_paying_drivers` (single day) |
| `daily_arpu_revenue` | Daily Revenue | sum of the 3-stream numerator on that day |
| `daily_arpu_drivers` | Daily Paying Drivers | distinct driverIds with revenue > 0 on that day |

**Source:** `v_driver_ltv_daily` (same view as driver_ltv — they share source-of-truth and can never drift apart).

### 12. `expense.js` — Marketing Expenses
**Section:** 3 metrics (1 headline + 2 breakdown), 3 trend series

| metricKey | metricLabel | logic |
|-----------|-------------|-------|
| `total_expense` | Total Marketing Expense | google_ads + influencer |
| `google_ads` | Google Ads | monthly-averaged daily |
| `influencer` | Influencer | monthly-averaged daily |

**Source:** `v_expense_daily`. Both components are monthly totals spread evenly across days.

### 13. `tech-expense.js` — Tech Expenses
**Section:** 1 headline + N breakdown (dynamic — only non-zero components shown), 1 trend series (total)

| metricKey | metricLabel | logic |
|-----------|-------------|-------|
| `total_tech_expense` | Total Tech Expense | Sum of all 18 vendor components |
| `google_cloud` | Google Cloud | monthly-averaged daily |
| `customer_interakt` | Customer Interakt | monthly-averaged daily |
| `partner_interakt` | Partner Interakt | monthly-averaged daily |
| `otp_less` | OTP Less | monthly-averaged daily |
| `invincible` | Invinsible | monthly-averaged daily |
| `cashfree` | Cashfree | monthly-averaged daily |
| `digital_ocean` | Digital Ocean | monthly-averaged daily |
| `claude` | Claude | monthly-averaged daily |
| `chatgpt` | ChatGPT | monthly-averaged daily |
| `slack` | Slack | monthly-averaged daily |
| `gemini` | Gemini | monthly-averaged daily |
| `whatsapp_tool` | Whatsapp Tool | monthly-averaged daily |
| `legality` | Leegality | monthly-averaged daily |
| `godaddy` | GoDaddy | monthly-averaged daily |
| `superfone` | Superfone | monthly-averaged daily |
| `hiring_portals` | Hiring Portals | monthly-averaged daily |
| `canva` | Canva | monthly-averaged daily |
| `kalakar_io` | Kalakar IO | monthly-averaged daily |

**Source:** `v_tech_expense_daily`. Dynamic breakdown filtering: only components with non-zero value on reportDate or prior are emitted as metrics.

### 14. `other-expense.js` — Other Expenses
**Section:** 6 metrics (1 headline + 5 breakdown components), 6 trend series

| metricKey | metricLabel |
|-----------|-------------|
| `total_other_expense` | Total Other Expense |
| `accounting` | Accounting |
| `legal` | Legal |
| `office_rent` | Office Rents (Gurgaon + Saharanpur) |
| `office_expenses` | Office Expenses (Gurgaon + Saharanpur) |
| `tax_vendor` | Tax Vendor |

**Source:** `v_other_expense_daily`. All monthly-averaged. Rendered as a stacked-area composition.

### 15. `profit.js` — Profit
**Section:** 3 headline metrics, 1 trend series

| metricKey | metricLabel | logic |
|-----------|-------------|-------|
| `total_profit` | Total Profit | revenue − total_expense |
| `profit_revenue` | Total Revenue | Net Revenue from v_profit_daily |
| `profit_total_expense` | Total Expense | Marketing + Tech + Other combined |

**Source:** `v_profit_daily`

### 16. `month-progress.js` — Month-to-Date
**Section:** 20 metrics (mtd), 0 trend series

Same metricKeys as the daily cover KPIs, but summed over `[month-start, reportDate]` directly from the L3 views. Only fully-summable money groups included (Collections, Revenue, Profit & Expenses, Wallet, Suvidha). Stock/window metrics excluded.

Queries each group independently mirroring the daily report modules:
- Collections: `v_collection_daily`
- Revenue: `v_subscription_daily` + `v_booking_daily` + `v_collection_daily`
- Suvidha: `v_suvidha_daily`
- Wallet: `v_consumption_daily` + `v_wallet_topup_daily`
- Profit & Expenses: subqueries against `v_profit_daily`, `v_expense_daily`, `v_tech_expense_daily`, `v_other_expense_daily`

---

## AI Forecast System (`reports/forecast.js`)

Uses BigQuery `AI.FORECAST` (built-in TimesFM model) to project each headline series 2 days forward:
- **Horizon 1** (reportDate): expected-range grounding — compares actual vs 95% prediction interval
- **Horizon 2** (reportDate+1): 1-day forward projection with 95% confidence band

### Registered series in SERIES_UNION

| seriesKey | Source |
|-----------|--------|
| `total_collection` | `v_collection_daily` (all categories SUM) |
| `total_revenue` | `v_subscription_daily` + `v_booking_daily` + `v_collection_daily` (suvidha net) composited |
| `subscription_revenue` | `v_subscription_daily.revenue` |
| `booking_revenue` | `v_booking_daily.booking_revenue / 1.18` |
| `suvidha_total_revenue` | `v_suvidha_daily` SUM(serviceCharge / 1.18) |
| `suvidha_taxes_revenue` | `v_suvidha_daily` WHERE grp='non_challan' |
| `suvidha_challan_revenue` | `v_suvidha_daily` WHERE grp='challan' |
| `suvidha_total_collection` | UNION of `v_collection_daily` + `v_consumption_daily` (suvidha category) |
| `onboarded_users` | `v_users_daily` |
| `premium_users_daily` | `DriverDailySnapshot.premiumDrivers` |
| `active_users_daily` | `v_active_users_daily` |
| `active_users_7d` | `DriverDailySnapshot.activeUsers7d` |
| `active_users_30d` | `DriverDailySnapshot.activeUsers30d` |
| `total_unique_drivers` | `v_value_provided_daily` |
| `unique_customers` | `v_value_provided_daily` |
| `wallet_consumption` | `v_consumption_daily` (booking+suvidha+others) |
| `wallet_topup` | `v_wallet_topup_daily` |
| `active_membership` | `v_membership_daily` |
| `driver_ltv` | `v_driver_ltv_daily` |
| `daily_arpu` | `v_driver_ltv_daily` |
| `total_expense` | `v_expense_daily` |
| `total_tech_expense` | `v_tech_expense_daily` |
| `total_other_expense` | `v_other_expense_daily` |
| `total_profit` | `v_profit_daily` |

Config: `HISTORY_DAYS=90`, `HORIZON=2`, `CONFIDENCE=0.95`. Forecast rows are appended to the timeseries with `kind='forecast'`, `lowerBound`, `upperBound`. Non-negative values are clamped at 0.

### Expected-range grounding

`run.js` attaches `expectedLow`, `expectedHigh`, and `inRange` to each headline metric whose metricKey has a forecast series. The renderer highlights metrics outside the range with an amber warning. The insight prompt passes this verdict to mitigate false alarms.

---

## AI Insights (`reports/insights.js`)

Uses `AI.GENERATE` with Gemini 2.5 Flash to write 2–3 executive prose sentences per section. Opt-in only (`AI_INSIGHTS=true`). The prompt includes:
- All metrics for the section (value + day-over-day delta)
- Expected-range verdict (in-range vs outside-range) from the forecast grounding
- A forward projection note (if available)
- Instructions not to call normal variation "alarming"

Each insight is stored as a `summary`-section row with `metricKey='ai_insight'`. An executive summary across all headline metrics is also generated and stored under `reportName='executive_summary'`.

---

## Render Layout (`service/render.js`)

### PDF SECTIONS (page order)

| # | section name | title | chart style | color |
|---|-------------|-------|-------------|-------|
| 1 | `value_drivers` | Value Drivers (Paid) | 2 multiCharts (area-basic) | `#0d9488` |
| 2 | `collection` | Collection | area-basic | `#2563eb` |
| 3 | `revenue` | Revenue | area-basic | `#b45309` |
| 4 | `profit` | Profit | area-basic | `#16a34a` |
| 5 | `consumption` | Wallet | 4 multiCharts (area-basic) | `#4f46e5` |
| 6 | `driver_ltv` | Driver LTV | area-basic | `#0d9488` |
| 7 | `daily_arpu` | Daily ARPU | area-basic | `#be123c` |
| 8 | `subscription` | Subscription Revenue | 3 multiCharts (area-basic) | `#7c3aed` |
| 9 | `booking` | Booking Revenue | 2 multiCharts (area-basic) | `#0891b2` |
| 10 | `suvidha` | Suvidha Revenue | 3 multiCharts (area-basic) | `#ea580c` |
| 11 | `expenses` | Marketing Expenses | area-basic | `#6366f1` |
| 12 | `tech_expenses` | Tech Expenses | area-basic | `#0284c7` |
| 13 | `other_expenses` | Other Expenses | stacked-area composition (5 components) | `#9333ea` |
| 14 | `users` | Users | 2 multiCharts (area-basic) | `#16a34a` |
| 15 | `active_users` | Active Users | 2 multiCharts (area-basic) | `#db2777` |

Each section gets its own page (`pageBreak: 'before'` on the heading). Multi-chart sections page-break every 3rd chart (max 2 charts per page).

### Cover page KEY METRICS grid (COVER_KPIS)

6 groups of 4 KPI cards each to show 24 metrics:

| Group | Color | Cards |
|-------|-------|-------|
| Collections | `#2563eb` | Total Collection, Subscription Collection, Wallet Collection, Suvidha Collection |
| Revenue | `#b45309` | Total Revenue, Subscription Revenue, Booking Revenue, Suvidha Revenue |
| Profit & Expenses | `#16a34a` | Total Profit, Total Expense, Marketing Expense, Tech Expense |
| Wallet | `#4f46e5` | Wallet Recharge, Wallet Consumption, Wallet Booking Consumption, Wallet Suvidha Consumption |
| Suvidha | `#ea580c` | Suvidha Total Collection, Suvidha Govt Amount, Taxes Revenue, Challan Revenue |
| Users | `#db2777` | Onboarded Users, Active Users (7d), Active Users (30d), Driver Value |

Each card shows: label, value, prior-day delta with arrow. Metrics outside the AI.FORECAST expected range get an amber warning badge.

### Month-to-Date page (MONTH PROGRESS)

Closing page reusing the same 6 KPI groups (Users group excluded = 20 MTD metrics). Resolved via the `month_progress` reportName. Shared metricKeys are disambiguated by filtering out `reportName === 'month_progress'` in the daily KEY METRICS resolution.

### Suvidha section special handling

Headline metrics show their `*_gross` counterpart as sub-line "including GST: ₹X". The breakdown table is suppressed (gross values are shown inline instead). Headline order is explicitly defined (not sorted by value).

### Profit section special handling

Headline order is Profit → Revenue → Expenses (not sorted by value).

### Chart types

- **area-basic** (`areaBasicChart`): filled smooth area with labels at every actual point + dashed forecast continuation. Default for single-series sections.
- **multiCharts**: generates one area-basic chart per subseries.
- **components** (stacked-area): used only by `other_expenses` — category bands stacked to a total, with the total's dashed forecast on top.

### Chart rendering (`service/charts.js`)

Apache ECharts SSR (`renderer: 'svg'`) in pure Node. Four chart builders:
- `areaChart` — gradient-filled smooth area, label only the last actual point
- `barChart` — rounded gradient bars with translucent forecast bars
- `stackedAreaChart` — stacked category composition with legend
- `areaBasicChart` — filled smooth area, every point labelled. Default height 140px (taller charts: 210px)

All charts share the 95% AI.FORECAST confidence band rendered as a shaded region.

---

## WhatsApp Notify (`service/notify.js`)

Opt-in (`WHATSAPP_NOTIFY=true`). Pipeline:
1. Read `out/report-<date>.pdf`
2. Upload to GCS (`bwi-cabswalle.appspot.com/reports/report-<date>.pdf`)
3. Generate a 7-day signed URL
4. POST to Interakt PublicAPI with the `daily_business_report` template

Recipients are hardcoded (11 numbers). Template has a document header (PDF URL) + body variable (human-readable date like "20 May, 2026").

---

## Cloud Run Function (`function.js`)

HTTP entry point `runDailyReport` that chains the full pipeline:
- Accepts `?date=YYYY-MM-DD` override (or `REPORT_DATE` env var)
- Calls `runRollup()` → `renderPdf()` → `notify()`
- Returns JSON `{ ok, reportDate, durations, notify }`

Deployed as a Cloud Run function (gen 2) triggered by Cloud Scheduler at 04:00 IST daily. Uses Application Default Credentials (ADC) with a fallback to the JSON key file for local dev. See `cloudRunPlan.md` for deployment details.

---

## Shared Infra (`reports/lib.js`)

| Function | Purpose |
|----------|---------|
| `query(sql, params)` | Parameterized BQ query, location `US`, project `bwi-cabswalle` |
| `yesterdayIST()` | Yesterday's IST date string |
| `addDays(dateStr, n)` | Shift YYYY-MM-DD by n days |
| `istDateString(d)` | Convert Date to IST date string |
| `pctDelta(value, prior)` | Day-over-day percent change (null when no baseline) |
| `priorMetricValue(reportName, metricKey, reportDate)` | Read yesterday's stored value |
| `replaceScope(tableId, reportDate, reportName, rows)` | DELETE-then-load-job per (date, report) scope |
| `writeReportMetrics(reportDate, reportName, rows)` | Write to reporting.ReportMetrics |
| `writeReportTimeseries(reportDate, reportName, rows)` | Write to reporting.ReportTimeseries |

The replaceScope approach uses DELETE + NDJSON load job (idempotent, no streaming buffer). `reportDate` and `generatedAt` are stamped centrally.

---

## Caveats

- **Refunds included.** Per-category sums in Wallet (Consumption), Collection, Subscription Revenue, and Booking Revenue include occasional refund rows (~3% on booking). No explicit refund filter today. Exception: Wallet Recharge (`v_wallet_topup_daily`) filters to `type='credit'` and excludes test drivers.
- **subscription_collection vs subscription_revenue** are the same Payments rows summed the same way — by design.
- **wallet_collection vs wallet_consumption** are opposite sides of the wallet (inflow via Payments, outflow via Wallet debits).
- **Driver LTV ∼1% undercount.** `driver_ltv_cum_revenue` trails `total_revenue` cumulative by ~1% (~₹4.6L, constant since April 2026) — historical tail of NULL-driverId rows from the pre-attribution era. `daily_arpu_revenue` shows the same drift (~0.7%/day).
- **Driver LTV and Daily ARPU** share `v_driver_ltv_daily` — they can never drift apart.
- **B2B filter.** B2B Unique Count (Value Drivers breakdown) uses `HAVING COUNT(senderId) > 3`. The deduplicated `total_unique_drivers` is NOT filtered (every sender counts).
- **Expenses are monthly-averaged** (marketing, tech, other). The daily values are `month_total / days_in_month` — not actual daily spend.
- **GCP billing export** is forward-only with up-to-5-day backfill. Not yet used as source.
- **Expenses are synced nightly** (19:30 IST) by BigQuery scheduled queries reading a Google Sheet workbook.
- **`drivers.lastAccess` is a moving-max** — not a per-day fact. Use `DriverDailySnapshot` for all activity counts.

---

## Adding a New Metric/Chart

See `CLAUDE.md` and the checklist at the bottom of `README.md`. The canonical steps:

1. **`reports/sql/v_<name>_daily.sql`** — define/widen the L3 view (skip if data already exists in a sibling view)
2. **`reports/<report>.js`** — add metric to the defs array + emit series rows
3. **`reports/forecast.js`** — append to SERIES_UNION for forecast support
4. **`service/render.js`** — add SECTIONS entry or COVER_KPIS entry
5. **`reports/month-progress.js`** — add LABEL + query if the metric belongs on the MTD page

No test suite — verification = re-run rollup + render and inspect the PDF in `out/`.
