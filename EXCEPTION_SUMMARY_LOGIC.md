# Exception Summary — logic

Where every flag on `out/summary-<date>.pdf` comes from. Companion to
`BUSINESS_REPORT_LOGIC.md` and `SUVIDHA_LOGIC.md`; same rule applies — **change a threshold,
a direction, a rule or an exclusion, and update this file in the same commit.**

The exception summary is the one-page brief sent each morning *before* the full business
report. It answers one question: **what is outside normal today, across all four reports.**

---

## Pipeline

```
reporting.ReportMetrics              ← written by reports/run.js (incl. AI.FORECAST bands)
        ↓
reports/anomaly.js                   ← deterministic detection, all four reports in one scan
        ↓
reports/exception-insight.js         ← AI.GENERATE / Gemini 2.5 Flash: prose ONLY
        ↓
reports/run-exception.js             ← orchestrator → reporting.ReportExceptions
        ↓
service/render-exception.js          ← pdfmake, reads ONLY reporting.ReportExceptions
        ↓
out/summary-<date>.pdf     → service/notify.js grain `summary` → WhatsApp
```

```
npm run report:exception:run      # detect + AI → reporting.ReportExceptions
npm run report:exception:pdf      # render the PDF
npm run report:exception:notify   # WhatsApp send (needs WHATSAPP_NOTIFY=true)
REPORT_DATE=2026-08-18 npm run report:exception:run
EXCEPTION_AI=false npm run report:exception:run   # skip prose; every number still computed
```

`function.js` runs all three in the daily job, **after** `runRollup` (it reads the rows and
forecast bands that run just wrote) and **before** the full report is sent, so the summary
lands first in the WhatsApp thread. The whole block is wrapped in try/catch — it must never
delay or block the business report.

---

## The governing rule

**The model never decides what is wrong.** Every flag, threshold and number is computed in
`reports/anomaly.js`. `exception-insight.js` receives only the already-flagged findings and
writes the verdict, the "check first" line, and one short "so what" per finding. Same split
as `reports/insights.js`.

A model asked "what looks wrong across 2,500 metrics" answers differently every morning,
which is fatal for the one artifact whose entire job is to be trusted. AI failure is
non-fatal: the page renders complete without prose.

---

## What is scanned

All four reports read the same `reporting.ReportMetrics` table and differ only in which
`reportName`s they render, so one scan covers everything. Findings are tagged by report
(`REPORT_OF` in `anomaly.js`); each finding appears under exactly one heading.

| Report | Owns |
|---|---|
| BUSINESS | revenue, collection, profit, subscription, booking, consumption, trips, expense, wallet balance, ARPU, value drivers |
| PRODUCT | all `*_funnel`, app_usage, feature_time, active_users, users, club_analytics (support_tickets is owned by PRODUCT but currently excluded — see below) |
| SUVIDHA | suvidha, suvidha_per_service, border_tax_requests, challan_analytics, challanwala |
| LEAD MODEL | lead_model |

**Only true daily-grain series are scanned**, defined by *exclusion*, because the four
reports mark their daily rows four different ways and one not at all:

| Report | Daily key looks like |
|---|---|
| challan_funnel | `prev_day_drivers` (prefix) |
| lead_model | `flow_created_prev` (suffix) |
| border_tax_requests | `bt_manual_requests_prev_day` (neither) |
| suvidha | `suvidha_total_requests` (no marker — `breakdown` *is* daily) |

Excluded at the query:

- **Period-to-date buckets**: `*_week`, `*_month`, `this_week*`, `this_month*`, `*_wtd`,
  `*_mtd`, plus `compare_rank` / `no_dropoff`. These are running totals inside a period —
  they climb monotonically and would manufacture an unbroken "streak" every single day.
- **Per-entity sections** (`SKIP_SECTIONS`): one row per agent / route / buyer / state, not a
  time series. Alerting on them needs per-entity baselines and its own page.
- **Per-entity reports** (`SKIP_REPORTS`): `state_wise_payment_distribution`, `suvidha_agents`.

Excluded in code (`EXCLUDE_KEYS`):

- `profit_revenue` — the profit section's copy of `total_revenue`; scanning both double-reports.
- `driver_ltv` — cumulative all-time, only ever ratchets.
- **The whole `support_tickets` report** — both its five headlines (`total_tickets` ran
  47,381 → 49,207 over seven days with `priorValue` always null) and its 150 per-category
  breakdown rows (`Wallet` ran `category_total_tickets` 2,533 → 2,596 and
  `category_open_count` 203 → 227, never once falling). These were **all-time cumulative
  counters**, not the daily or queue figures their labels suggest. Since 2026-09-11 they are
  **month-to-date** counters instead (tickets raised 1st of the month → report day) — still
  cumulative, climbing all month and resetting on the 1st, so the exclusion stands. The structural
  `isCumulative()` guard catches the fast-moving ones, but it needs 5 strict rises inside the
  window, so a category ticking up two or three times a week slips through and — scored as a
  level — reads as a record backlog every single day.

  Support is still covered through `support_funnel`, which carries true daily steps. Making
  these usable needs a per-day derivative (opened today / resolved today / current backlog)
  that the rollup does not yet emit. **When it does, direction must come from the `metricKey`,
  not the label** — the label is only the category name (`Wallet`, `KYC / Verification`):
  `category_resolved_count` is higher-is-better, every other `category_*` counter is
  lower-is-better. Without that, a surge in complaints reads as an improvement.
- The three expense components — see **Expense** below.
- Subscription **cohort / waterfall** rows (`Expiring …`, `Recharged …`, `Active at …`,
  `Waterfall: …`, `Renewed of …`) — forward-looking or month-to-date constructs sitting in the
  same section as genuine daily figures; they do not move day to day.

**Structural guard — `isCumulative()`.** Any series that *never decreases* across its whole
history is an all-time counter wearing a daily label, and is skipped. Detected by shape, not
by name, so it also catches cases nobody has noticed yet.

---

## Direction and importance

The one piece of domain knowledge the codebase did not already hold: which way is *up*.

- `good`: `up` (revenue, trips, active users) · `down` (cost, drop-offs, unresolved tickets) ·
  `neutral` (only a large swing matters)
- `tier`: 1 act-today · 2 important · 3 supporting detail — scales the score
  (×1.0 / ×0.75 / ×0.5)
- `basis`: `flow` (z-scored on the level) · `stock` (z-scored on the **daily change**, because
  a rising cumulative series would otherwise sit permanently 3σ above its own mean)

Headline metrics come from the explicit `REGISTRY`. Everything else is classified by rule:

1. `unit` is `leak` or `exit` → `down` (the rollup's own drop-off vocabulary)
2. label matches `cancel|declin|reject|fail|error|expire|refund|unresolved|not yet|lost|missed|drop|unable` → `down`
3. `unit` is `seconds` → `neutral` (more time on a feature is neither clearly good nor bad)
4. otherwise → `up` (a volume or progression step)

This is what lets one scanner cover hundreds of funnel steps, app-usage counts and feature
timings without enumerating every key.

**Ambiguous labels.** Some sections put the GROUP in `metricLabel` and the measure in
`metricKey`, so the label alone does not identify the number. `challan_analytics/settlement`
is the live case: `challan_settle_1_cabswale_sc`, `_challanwala_sc`, `_total_sc` and `_count`
all carry the label `Cabswale`, i.e. four different figures under one name. `qualifyLabel()`
appends the measure from the key — "Cabswale cabswale share", "Cabswale total service charge",
"Cabswale challan count" — so a finding says which number moved.

---

## Expense — one number, de-averaged

**Only `profit_total_expense` is monitored**, labelled *Total Expense*. It already equals
marketing + tech + other (verified 12 Aug 2026: 23,271 = 10,227 + 13,044 + 0). The three
components and every line item beneath them (Google Ads, Influencer, Cashfree, Customer
Interakt, OTP Less, …) are excluded from spend monitoring — irregular by nature and too
granular to act on daily.

**Expense is stored as a month-to-date AVERAGE, not a daily value.**
`v_expense_daily` / `v_tech_expense_daily` / `v_other_expense_daily` all store
`(month-to-date total) ÷ (day of month)`, so the figure moves largely because the *divisor*
moves. Every expense series is therefore rebuilt before scoring:

```
daily(D) = value(D) × dayOfMonth(D) − value(D−1) × dayOfMonth(D−1)
```
On the 1st of a month the stored value *is* that day's spend.

Why this matters — marketing expense, 12–18 Aug 2026:

| Date | Stored | × day | Implied month total | True daily spend |
|---|---|---|---|---|
| 12 Aug | ₹10,227 | ×12 | ₹1,22,728 | — |
| 13 Aug | ₹9,441 | ×13 | ₹1,22,728 | ₹0 |
| 18 Aug | ₹6,818 | ×18 | ₹1,22,728 | ₹0 |

The stored figure fell 33% and read as a cost saving. The month total was frozen: the source
had stopped updating and real spend was zero.

**Stall detection.** True daily spend below 2% of its recent median for ≥2 consecutive days,
past the 2nd of the month, is reported as a **CRITICAL data-integrity finding** naming the
component — *"Total Expense is understated — marketing source not updating"*. Spend monitoring
still shows only the combined total; the stall is the exception that names a component,
because a frozen component silently understates the total and therefore profit.

The finding reports the **frozen month-to-date total**, never a "typical daily spend": when a
source stalls there is usually only one non-zero de-averaged day (the backfill in which the
whole month-to-date arrived at once), so a median over those values is a month total wearing a
daily label — precisely the mistake this feature exists to catch.

**Month-start ramp.** Ad credits, unsettled billing and a not-yet-filled sheet put the first
days of a month at or near zero. Tech expense sat at ₹160/day over 1–4 Aug 2026, ramped
₹3.8k → ₹29k over 5–7 Aug, and only settled at ~₹15–16k/day from ~12 Aug. Left in the
baseline that ramp produced a **false "tech spend +317%" critical alert**; the honest
steady-state comparison was +31.9%. So:

- days 1–`MONTH_RAMP_DAYS` (4) of each month are dropped from expense trend baselines
  (`steadyState()`), and
- no expense finding is raised at all on the 1st or 2nd of a month.

---

## Detectors

| Detector | Fires when | Score |
|---|---|---|
| **Band breach** | value outside its AI.FORECAST 95% interval (`inRange = false`), *on the bad side* | +40 |
| **Z-score** | \|value − mean\| / stdev vs trailing 28 days, in the bad direction | +min(\|z\|,5) × 12 |
| **Streak** | ≥3 consecutive days moving the wrong way **and** ≥4% cumulative move | +min(streak−2,6) × 10 |
| **14-day window** | median(last 7) vs median(prior 7) moves ≥8% the wrong way | +min(\|pct\|,40) × 1.1 |
| **Divergence** | a declared pair moves apart on the day | (fell% + rose%) × tier |
| **Squeeze** | revenue window ≤ −8% **and** total-expense window ≥ +8% | (\|rev%\| + cost%) × 1.4 |
| **Stall** | expense source frozen ≥2 days (above) | 95 (always critical) |

Total is multiplied by the tier weight, then: **≥60 critical · ≥32 watch · below that, silent.**

**Streak magnitude gate.** A long run of tiny moves is arithmetic, not a trend:
`active_users_30d` posted a 14-day "decline streak" of −0.1%/day, true and unactionable, and
would have sat on the page for a fortnight. A streak only counts once cumulative drift ≥4%.

**Window trend is tier-gated.** Window movement *alone* only promotes tier 1–2 metrics — a
slow drift in one app-usage feature is not worth an executive's morning. A tier 3 metric still
surfaces if it also breaches a band, a sigma or a streak.

**Minimum base.** Below these trailing-mean levels a percentage move is arithmetic, not signal
(1 → 3 is +200%): `inr` 500 · `count` 10 · `drivers` 10 · `requests` 10 · `trips` 10 ·
`helpers` 5 · `challans` 5 · `leak` 3 · `exit` 3 · `seconds` 10 · `pct` 1.

**Data-gap guard.** A flow metric below 35% of its median *and* below anything seen in 60 days
is far more often a broken pipeline than a real business event, and is labelled
*"below any value in 60 days — VERIFY DATA FIRST"* rather than reported as a catastrophe.

---

## Young reports — short window

A newly launched report has too little history for the normal bar. `lead_model` began
11 Aug 2026, so on 18 Aug it had 8 days against a 10-day minimum and would have been silent
for a fortnight. Instead:

- normal bar `MIN_HISTORY` = 10 days
- a series with 5–9 days is still scored, marked **provisional**, and must clear a **1.5×
  higher** threshold (watch ≥48, critical ≥90)
- the PDF prints *"short baseline — provisional"* and the AI prompt is told to flag the
  uncertainty rather than treat it as established

---

## One finding per funnel

A funnel is a *journey* — opened → tapped → paid — so one bad day lights up every stage and
would fill the page with the same story told six times. `MAX_PER_SECTION` caps how many
findings a single source may contribute, keeping the highest-scoring one:

| Section | Cap |
|---|---|
| `funnel` | 1 |
| `usage_data` (app usage) | 2 |
| `time_data` (feature time) | 1 |
| `settlement` | 1 |

The count suppressed this way is logged by the rollup and reported in `stats.suppressed`.

---

## Divergence rules

Pairs that normally move together; when one falls and the other climbs, the *pair* is the
finding. Fires even when neither leg is individually alarming — the
"revenue is degrading but trips went up" class of problem no single-metric threshold can see.

| Report | Rule | Fires when |
|---|---|---|
| BUSINESS | Revenue fell while trip volume rose | revenue ≤ −8%, trips_created ≥ +3% |
| BUSINESS | Revenue fell while daily active drivers rose | revenue ≤ −8%, DAU ≥ +3% |
| BUSINESS | Trips created rose but confirmed trips fell | confirmed ≤ −10%, created ≥ +3% |
| BUSINESS | Drivers topped up more but spent less | consumption ≤ −10%, topup ≥ +5% |
| BUSINESS | Total collection fell while wallet recharge rose | collection ≤ −8%, topup ≥ +5% |
| BUSINESS | More drivers onboarded but subscription revenue fell | subs ≤ −10%, onboarded ≥ +5% |
| BUSINESS | Wallet liability grew while consumption fell | consumption ≤ −10%, balance ≥ +3% |
| SUVIDHA | Suvidha collection rose but its revenue fell | suvidha revenue ≤ −10%, collection ≥ +5% |
| SUVIDHA | Challan revenue fell while tax revenue rose | challan ≤ −15%, taxes ≥ +8% |
| PRODUCT | Active drivers rose but app screen users fell | app users ≤ −8%, DAU ≥ +3% |
| LEAD | Lead revenue fell while trips created rose | lead revenue ≤ −10%, created ≥ +5% |
| LEAD | More trips created but a smaller share recovered | recovery% ≤ −5%, created ≥ +5% |

**Squeeze** (`SQUEEZE_RULES`) is deliberately *not* a same-day rule: both legs are 14-day
window trends, because the margin squeeze that matters builds over a fortnight and never shows
up as one bad Tuesday. Revenue ≤ −8% **and** Total Expense ≥ +8% → always CRITICAL.

---

## Good news

The page is exceptions-only with one deliberate exception: **falling cost is reported in
green**, at the foot of its own report block, never competing for the top of the page. Any
`good: 'down'` metric whose 14-day window fell ≥8% qualifies.

---

## Storage

`reporting.ReportExceptions`, partitioned by `reportDate`, created idempotently by
`ensureTable()` in `run-exception.js`. One row per finding plus a `kind='verdict'` header row
carrying the AI verdict, the focus line and the scan counts.

It has its own table rather than sharing `ReportMetrics` because a finding carries z-scores,
streaks, window trends and kind-specific payloads (divergence legs, squeeze legs, stall facts,
the 14-point sparkline trail) that the fixed metric schema has nowhere to put. Kind-specific
data lives in `detailJson`. `service/render-exception.js` reads only this table, so the render
contract holds: **renderers never touch source tables.**

Writes go through `replaceScope()` (DELETE + load job per `(reportDate, reportName)`), so
re-runs are idempotent and never streaming-buffered.

---

## Delivery

`service/notify.js` grain `summary` → GCS (7-day signed URL) → Interakt template.

- **Gate: `SUMMARY_WHATSAPP` (default OFF).** `function.js` runs the rollup and renders the PDF
  every day regardless, but skips the send unless `SUMMARY_WHATSAPP=true` is in the deploy env.
  Held on purpose until the Meta template is approved and the exec audience has been briefed —
  add it to `ENV_VARS` in `deploy.sh` to go live.
- Recipients: **the same exec list as the daily report** (`WHATSAPP_RECIPIENTS`) — no separate
  variable by design; everyone who reads the full report should get the summary ahead of it.
- Template: `WHATSAPP_TEMPLATE_NAME_SUMMARY`, default `daily_exception_summary`. **Set this to
  the approved Meta template name.** Until it is approved the send returns 4xx, which is why
  `function.js` isolates the whole block.
- Body variable `{{1}}` is the formatted date, e.g. `18 Aug, 2026`.
- WhatsApp only — no Drive archive, and it is not appended to the business report PDF.

---

## Known gaps

- **The whole support_tickets report stays excluded** until the rollup emits a per-day
  derivative. Support is covered via `support_funnel` in the meantime.
- **Per-entity alerting** (per agent, per route, per buyer, per state) is out of scope; it
  needs per-entity baselines and a separate page.
- **De-averaged expense values are lumpy** because the source backfills in batches (12 Aug 2026
  alone shows ₹60,824). The *level* is right; day-to-day expense comparisons stay noisy until
  the source reports evenly. Comparing month-to-date totals at the same day-of-month across
  months would be sturdier.
- **Expense figures lag ~1 day** — billing settles late, and `syncGcpCostToTechExp` only fills
  up to day-before-yesterday. Dates are deliberately **not** shifted: moving expense alone
  would misalign it against every other metric on the page. Instead the PDF prints a footnote
  whenever an expense finding appears, stating that an expense value is typically the previous
  day's spend.
