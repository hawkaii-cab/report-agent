# Suvidha Report — Number Logic (Source of Truth)

> **⚠ Keep this file in sync.** Every time the logic behind any Suvidha number changes (a SQL view, a filter, a formula, a new/removed metric), update the matching section here **in the same change**. See `CLAUDE.md` → "Logic documentation".
>
> This file documents, for **every number in the Suvidha PDF**: which BigQuery table it comes from, exactly which conditions are applied, and the formula. The sibling file `BUSINESS_REPORT_LOGIC.md` covers the full daily business report.

**Code map:** rollup modules live in `reports/` (`suvidha.js`, `suvidha-per-service.js`, `suvidha-agents.js`, `border-tax-requests.js`, `challan-analytics.js`, `club-analytics.js`, `consumption.js`, `value-drivers.js`, `month-progress.js`, `year-progress.js`), SQL views in `reports/sql/`, PDF layout in `service/render-suvidha.js`.

---

## How to read this file — shared conventions

| Convention | Meaning |
|---|---|
| **IST day** | All day-bucketing is `DATE(<timestamp>, 'Asia/Kolkata')` — never UTC. |
| **% change** | `((today − prior) / prior) × 100`. Shows blank (`null`) if prior day was 0 or missing. Prior is always **recomputed** for `reportDate − 1` from source (not a stored number), unless noted. |
| **GST removal** | "Net revenue" = service charge **÷ 1.18** (18% GST removed). Collections are always **gross** (GST included). |
| **`completedAt` vs `createdAt`** | Suvidha revenue & request counts bucket by the day the request was **completed**. Wallet money, challan analytics, and club analytics bucket by the day the row was **created**. |
| **Test drivers** | Wallet-based numbers exclude drivers in `businessDataset.TestingDriverId`. Payments-based and request-table numbers do **not**. |
| **Rank in priorValue** | In the agents / border-tax / challan / club sections, the stored `priorValue` is a **display rank**, not a prior-day value — those sections show no % change. |

⚠ **`businessDataset.Suvidha*` carries only the COMPLETED requests — it has no failure side.** Verified 2026-08-12 for border tax: all 42,117 `SuvidhaBorderTax` rows join to `production.borderTaxRequests` by `id = docId`, and 15,181 of the 15,186 rows in the last three months carry production `status = 'completed'`. The full request lifecycle — `completed` / `cancelled` / `refunded` / `expired` / `pending` / `paymentInitiated` — lives **only** in `production.borderTaxRequests` (sibling tables: `stateTaxRequests`, `allIndiaTaxRequests`), together with `cancelledDetailsCancelReason` and `cancelledDetailsCancelledByName`.

Consequences, and they are large:
- **Revenue is right, the rate is not.** Revenue must stay on the completed rows (nothing is earned otherwise), but any *completion rate* computed from `businessDataset` is completed ÷ completed ≈ 100% by construction. Border tax reads **97% there and 55% against all created requests** (12 Jul – 11 Aug 2026: 12,251 created, 6,752 completed, 2,220 cancelled, 3,240 refunded).
- **Dedup before counting production.** `production.borderTaxRequests` is a curated one-row-per-request table (80,374 rows / 80,372 docIds — still take `ROW_NUMBER() OVER (PARTITION BY docId ORDER BY updatedAt DESC) = 1`). `production.borderTaxRequestsRaw` is the append-only change log at ~3 rows per request; counting it directly trebles everything.
- **Reasons live on `refunded`, not `cancelled`.** 99.6% of `status = 'cancelled'` rows have a blank reason; the refunded rows carry the free text — and it is free text (`server error` / `Server Error` / `Server Issue` / `site not working` are one cause), so it must be folded into canonical buckets before it means anything.
- **Two funnels now read the production tables** (2026-08-13): the Border Tax and State Tax funnels each **continue into a request tail** — created / completed / cancelled+refunded / expired / pending / payment-initiated / amount-added, counted in requests from `production.borderTaxRequests` and `production.stateTaxRequests`. Appended to the same funnel, not a separate block, so one page shows the end-to-end process. Both funnels **stopped reading `businessDataset` entirely**; their old "Request created" step was really *drivers who already had a completed request*. Shared module `reports/request-lifecycle.js`; full spec in `BUSINESS_REPORT_LOGIC.md` §23c-ii and §23d-ii. Challan is **excluded** — its production table died on 2026-07-17, see §23b. `out/bordertax-performance-2026-08-11.csv` was the first cut of the full picture.

---

## 1. Suvidha Revenue & Collection (`reports/suvidha.js` → report `suvidha`)

### 1.1 The base view: `reporting.v_suvidha_daily`

One row per IST day × group (`challan` / `non_challan`). Union of **7 source tables**, each filtered to `completedAt IS NOT NULL` and bucketed by `DATE(completedAt, 'Asia/Kolkata')`:

| Source table | Group | Net revenue formula |
|---|---|---|
| `businessDataset.SubChallanRequests` | challan | `amountBreakdown_cabswaleServiceCharge` **as-is** — already ex-GST (`amountBreakdown_gst` is a separate column = 18% of `amountBreakdown_serviceCharge`), so **no ÷1.18 and not the legacy +18%/+2% formula**. Only the **cabswale** share; `_challanWalaServiceCharge` is the partner's cut and is excluded. Filtered to `LOWER(subStatus)='completed'` and bucketed by **`updatedAt`** (this table has no `completedAt`; for a completed row `updatedAt` is effectively the completion time). |
| `businessDataset.SuvidhaChallanRequests` | challan | `ROUND(serviceCharge + (amount × 2%) + (serviceCharge × 18%))` — **special formula**: revenue = service charge + 2% of the challan amount + the 18% GST on the service charge. **No ÷1.18 here.** |
| `businessDataset.SuvidhaChallanCheck` | challan | `serviceCharge ÷ 1.18` |
| `businessDataset.SuvidhaBorderTax` | non_challan | `serviceCharge ÷ 1.18` |
| `businessDataset.SuvidhaPuc` | non_challan | `serviceCharge ÷ 1.18` |
| `businessDataset.SuvidhaStateTax` | non_challan | `serviceCharge ÷ 1.18` |
| `businessDataset.SuvidhaStateTaxCheck` | non_challan | `serviceCharge ÷ 1.18` |

The view also carries per day+group: `SUM(amount)`, `SUM(SuvidhaTax)` (govt tax), `SUM(serviceCharge)` (gross), request count.

For `SubChallanRequests` the two non-revenue columns map as: `SuvidhaTax` ← **`amountBreakdown_amount`** (the challan money actually paid, passed to the government — the analogue of the legacy tables' `SuvidhaTax`, so both challan sources feed Suvidha Govt Amount consistently), and `amount` ← `amountBreakdown_totalAmount` (what the driver paid all-in, mirroring the legacy meaning `amount = SuvidhaTax + serviceCharge`). **Do not use `challanAmount`** — that is the challan's *face value* and on some rows exceeds what was actually settled (across completed rows it sums to 63,024 vs `amountBreakdown_amount` 38,834), so it would overstate money that never moved.

### 1.2 Revenue numbers

| Number in PDF | Where from | Logic |
|---|---|---|
| **Total Suvidha Revenue** (`suvidha_total_revenue`) | `v_suvidha_daily` | `SUM(net_revenue)` across both groups for the day. |
| **Taxes Revenue** (`suvidha_taxes_revenue`) | `v_suvidha_daily` | `SUM(net_revenue)` where group = `non_challan` (border tax + PUC + state tax + state tax check). |
| **Challan Revenue** (`suvidha_challan_revenue`) | `v_suvidha_daily` | `SUM(net_revenue)` where group = `challan` (challan payments + challan checks), across **both the current and the legacy challan tables** — see below. |

**Check:** Total = Taxes Revenue + Challan Revenue, always.

⚠ **Challan Revenue spans three tables on purpose — never drop the legacy pair.** Challan
processing moved to `businessDataset.SubChallanRequests` around **2026-07-16**, but drivers on
an older app build keep writing to `SuvidhaChallanRequests` / `SuvidhaChallanCheck`. Both
generations are unioned so revenue is complete whichever app the driver used. The legacy
tables look dead (last rows 2026-07-16 and 2026-07-14) but are a **live tail**, not dead code.
Between 2026-07-17 and 2026-07-19 Challan Revenue reported a false **₹0** precisely because
this view still read only the legacy pair after the migration — while the Challan Analytics
section (§ below, sourced from `SubChallanRequests` via `v_challan_requests_daily`) showed
healthy activity on the same page. If those two sections ever disagree again, suspect a source
table that moved. The three tables share no `id` values, so the union cannot double-count.

The same union is mirrored in `v_suvidha_per_service_daily` under the single
`challan_requests` service tag — keep the two views in step.

### 1.3 Collection numbers

| Number in PDF | Where from | Logic |
|---|---|---|
| **Suvidha Total Collection** (`suvidha_total_collection`) | `v_collection_daily` (from `businessDataset.Payments`) + `v_consumption_daily` (from `businessDataset.Wallet`) | Direct payments with `category='suvidha'` **plus** wallet spend with `category='suvidha'` (debits minus refund credits, test drivers excluded). Gross, GST included. |
| **Suvidha Direct Collection** (`suvidha_direct_collection`) | `businessDataset.Payments` | `SUM(amount)` where `category = 'suvidha'`, bucketed by `DATE(createdAt, IST)`. |
| **Direct Taxes** (`suvidha_direct_taxes`) | `businessDataset.Payments` | Same filter, but only `subcategory IN ('borderTaxRequests','stateTaxRequests','pucRequests','rcMobileUpdateRequests')`. |
| **Direct Challan** (`suvidha_direct_challan`) | `businessDataset.Payments` | `subcategory = 'challanRequests'` **AND amount is NOT ₹121 or ₹24**. Actual challan payments. |
| **Direct Challan Check** (`suvidha_direct_challan_check`) | `businessDataset.Payments` | `subcategory = 'challanRequests'` **AND amount IS exactly ₹121 or ₹24** (the hardcoded challan-check fees). |
| **Suvidha Govt Amount Paid** (`suvidha_tax`) | `v_suvidha_daily` | `SUM(SuvidhaTax)` of completed requests — the government tax/fee passed through (not our revenue). |

### 1.4 Collection split (govt vs revenue)

Both from `collectionSplit()` in `reports/suvidha.js`, summing two sources for `category='suvidha'`:

1. **`businessDataset.Payments`** — `SUM(suvidhaTax)` → govt part; `SUM(suvidhaServiceCharge)` → revenue part. Bucketed by `createdAt` (IST).
2. **`businessDataset.Wallet`** — same two columns, netted: debit rows count **+**, refund credit rows count **−**; test drivers excluded; condition `type='debit' OR (type='credit' AND refund=true)`. (Wallet **consumption** views drop refunded debits instead — see §Wallet Suvidha Consumption below.)

| Number in PDF | Logic |
|---|---|
| **Suvidha Govt Amount Collection** (`suvidha_govt_amount_collection`) | Payments govt + Wallet govt |
| **Suvidha Revenue Collection** (`suvidha_revenue_collection`) | Payments revenue + Wallet revenue |

The Wallet side applies the **same refund rule as `v_consumption_daily`** (refunded charges dropped at source; legacy unlinked refunds netted same-day). That is what keeps Govt + Revenue reconcilable with Total Collection, which reads that view — if the two ever diverge, this is the first place to look.

**Known gaps** — Govt + Revenue should equal Total Collection, but source data breaks it in both directions, and both are shown as-is:
- **Short:** old Wallet rows carry an `amount` with no tax/service-charge split.
- **Over:** a few `Payments` rows carry a bad split — e.g. **2026-07-05** has one `stateTaxRequests` row with `amount = 215` but `suvidhaTax = 858` + `suvidhaServiceCharge = 138`, which alone pushes that day's Govt + Revenue **₹781 above** Total Collection (the other 303 of 304 rows reconcile exactly).

### 1.5 Request counts

All from `reporting.v_suvidha_per_service_daily` (see §2) — counts of **completed** requests (`completedAt IS NOT NULL`), `SUM(request_count)` per service tag:

| Number in PDF | Services counted |
|---|---|
| **Total Requests** (`suvidha_total_requests`) | all services |
| **Taxes Requests** (`suvidha_taxes_requests`) | `border_tax`, `puc` |
| **Challan Check Requests** (`suvidha_challan_check_requests`) | `challan_check` |
| **State Tax Check Requests** (`suvidha_state_tax_check_requests`) | `state_tax_check` |
| **Challan Payment Requests** (`suvidha_challan_payment_requests`) | `challan_requests` |
| **State Tax Payment Requests** (`suvidha_state_tax_payment_requests`) | `state_tax` |

**Check:** the five sub-buckets sum to Total Requests (state tax and state-tax-check have their own buckets, so "Taxes" = border tax + PUC only).

### 1.6 Trend charts

7-day series (reportDate−6 → reportDate) exist for: total/taxes/challan revenue, direct collection, direct taxes, direct challan, direct challan check, total collection. Dashed tail = `AI.FORECAST` 1-day projection (see `reports/forecast.js`).

---

## 2. Per-Service Breakdown (`reports/suvidha-per-service.js` → report `suvidha_per_service`)

### 2.1 The view: `reporting.v_suvidha_per_service_daily`

Same 6 source tables and `completedAt IS NOT NULL` filter as §1.1, but tagged per service:

| Service tag | Source table | Wallet-paid column |
|---|---|---|
| `border_tax` | `businessDataset.SuvidhaBorderTax` | `amount` where `payment_source='wallet'` |
| `puc` | `businessDataset.SuvidhaPuc` | — |
| `state_tax` | `businessDataset.SuvidhaStateTax` | — |
| `state_tax_check` | `businessDataset.SuvidhaStateTaxCheck` | — |
| `challan_requests` | `businessDataset.SubChallanRequests` (current app) **+** `businessDataset.SuvidhaChallanRequests` (legacy app) — both under this one tag; see §1.1 | — |
| `challan_check` | `businessDataset.SuvidhaChallanCheck` | `amount` where `checkingPaymentSource='wallet'` |

### 2.2 Numbers per service (Border Tax, PUC, State Tax, State Tax Check, Challan Requests, Challan Check)

| Number | Formula |
|---|---|
| **`<Service>` Revenue** (`svc_<svc>_revenue`) | `SUM(net_revenue)` — ÷1.18, except challan_requests which uses the special challan formula (§1.1). |
| **`<Service>` (incl. GST)** (`svc_<svc>_gross`) | `SUM(serviceCharge)` gross. For challan_requests gross = revenue (same formula). |
| **`<Service>` Collection** (`svc_<svc>_collection`) | `SUM(amount)` — full amount incl. govt fees. |
| **`<Service>` Wallet Paid** (`svc_<svc>_wallet_collection`, only border_tax & challan_check) | `SUM(walletAmount)` per the wallet-paid column above. |

7-day revenue series per service.

---

## 3. Suvidha Wallet numbers (`reports/consumption.js` → report `consumption`)

The Suvidha PDF "Wallet" block reads these keys from the consumption report. All from **`businessDataset.Wallet`**, always excluding test drivers (`driverId NOT IN businessDataset.TestingDriverId`), bucketed by `DATE(createdAt, IST)`.

**Refund rule — a refunded charge is dropped, never subtracted on a later day.** A refund credit holds the original debit's `walletTxId` in its `referenceId` (exact 1:1 link; `suvidha` is fully linked — 2,999 vs 13). A debit counts only while **no refund points at it**; the refund credit is then ignored. Because refunds are always full-amount, dropping the debit is exact.
*Why this matters here:* the old rule netted a refund on the day it was **issued**, so a day whose charge happened earlier went negative and pulled the parent below a child — on 2026-07-05 `suvidha_consumption` showed ₹7,233 while **Border Tax alone was ₹7,484**, because `stateTaxRequests` sat at −₹275 (a refund for a 07-04 charge) and `challanRequests` at −₹48. With the fix: Border Tax ₹7,484 + Challan Check ₹120 + PUC ₹72 = **₹7,676** total — no negatives, and the total always ≥ every part.
*Trade-off (accepted):* a later refund retroactively lowers the original charge's day. *Legacy* refunds with no `referenceId` keep the old same-day netting.

| Number in PDF | View | Condition |
|---|---|---|
| **Wallet Suvidha Consumption** (`suvidha_consumption`) | `v_consumption_daily` | `category = 'suvidha'` |
| **Border Tax Wallet** (`suvidha_border_tax_wallet`) | `v_suvidha_wallet_daily` | `category='suvidha' AND subcategory='borderTaxRequests'` |
| **State Tax Check Wallet** (`suvidha_state_tax_check_wallet`) | `v_suvidha_wallet_daily` | `category='suvidha' AND subcategory='stateTaxRequests'` |
| **Challan Check Wallet** (`suvidha_challan_check_wallet`) | `v_suvidha_wallet_daily` | `category='suvidha' AND subcategory='challanRequests'` — in the Wallet table this subcategory means **challan check** (drivers can only pay the check fee from wallet, never the full challan). |

---

## 4. Unique / Repeat Drivers (`reports/value-drivers.js` → report `value_drivers`)

**Suvidha driver universe** = UNION of 7 raw request tables (bucketed by **`createdAt`**, no completion filter): `SuvidhaBorderTax`, `SuvidhaStateTaxCheck`, `SuvidhaStateTax`, `SuvidhaRcMobileUpdate`, `SuvidhaPuc`, `SuvidhaChallanCheck`, `SuvidhaChallanRequests` (all in `businessDataset`).

| Number in PDF | Logic |
|---|---|
| **Unique Suvidha Drivers** (`unique_suvidha_drivers`) | `COUNT(DISTINCT driverId)` across the 7 tables for the day (via `v_value_provided_daily`). |
| **Repeat (Last 30 Days)** (`suvidha_repeat_drivers_30d`) | Of the drivers active on the report day: how many ALSO had any Suvidha request in the previous **30 days** (window is `day−30 … day−1`, i.e. **excludes the day itself** — a first-time driver counts in no repeat bucket). |
| **Repeat (Last 90 Days)** (`suvidha_repeat_drivers_90d`) | Same, window `day−90 … day−1`. |
| **Repeat (Lifetime)** (`suvidha_repeat_drivers_lifetime`) | Same, window = any date before the day. |

---

## 5. Suvidha Agents (`reports/suvidha-agents.js` → report `suvidha_agents`)

**All-time / current-state numbers** — no per-day window, no % change; agents are ranked (rank stored in `priorValue`).

### 5.1 Completed counts — source `businessDataset.cwPartners`

- Filter: `deleted IS NOT TRUE`. Agents with total 0 are dropped. Values are **cumulative counters** synced nightly by a cron (may be empty between syncs).
- Columns read (schema-adaptive — only if the column exists): `aitpCompletedReqCount`, `pucCompletedReqCount`, `stateTaxCompletedReqCount`, `borderTaxCompletedReqCount`, `challanCompletedReqCount`; total = sum of those present.
- Keys: `agent_aitp_completed`, `agent_puc_completed`, `agent_state_tax_completed`, `agent_border_tax_completed`, `agent_challan_completed`, `agent_total_completed`. The agent's **name** is the metric label.

### 5.2 Cancelled counts — all-time, from raw request tables

| Number | Source | Exact condition |
|---|---|---|
| `agent_border_tax_cancelled` | `production.borderTaxRequests` | `status IN ('refunded','cancelled') AND assignedPartnerName IS NOT NULL`, `COUNT(*)` per agent |
| `agent_challan_cancelled` | `production.challanRequestsRaw` | `status IN ('refunded','cancelled') AND amountTotalAmount != 121 AND amountTotalAmount > 99` — excludes the ₹121 check fee and sub-₹100 rows so only real challan **payment** cancellations count |
| `agent_total_cancelled` | both | sum of the two |

---

## 6. Border Tax Requests (`reports/border-tax-requests.js` → report `border_tax_requests`)

No % changes — `priorValue` holds display rank.

### 6.1 Request classification (report day)

Source: `production.borderTaxRequests` LEFT JOIN membership = "driver has ANY row ever in `businessDataset.DriversMembershipHistory`" (all-time, **not** 'active member on that day').

Filter: `status = 'completed' AND DATE(completedAt, IST) = reportDate`. Classification:

| Number | Condition |
|---|---|
| **Credit Request** (`bt_credit_requests`) | `paymentSplitServiceCharge = 'credit'` |
| **Normal Request** (`bt_normal_requests`) | `paymentSplitServiceCharge = 'payment'` AND driver is/was a member |
| **Non-Member Request** (`bt_non_member_requests`) | `paymentSplitServiceCharge = 'payment'` AND driver never a member |
| **Other / Unclassified** (`bt_other_requests`) | anything else (e.g. null paymentSplitServiceCharge) |
| **Total Requests** (`bt_total_requests`) | sum of the four above |

### 6.2 Manual vs Auto processing

Same source & completed filter. **Manual** = `processType IS NULL OR processType = 'manual'`; **Auto** (AI-processed) = `processType = 'auto'`.

Windows: **Prev Day** = the report day; **This Week** = Monday of the report week → report day (week-to-date); **This Month** = 1st of month → report day (month-to-date). Keys: `bt_manual_requests_prev_day/_wtd/_mtd`, `bt_auto_requests_prev_day/_wtd/_mtd`.

**Check:** Manual + Auto (prev day) = Total Requests.

### 6.3 External Request Analytics (per team)

Source: `businessDataset.SuvidhaBorderTax` (holds only completed requests) + `businessDataset.SuvidhaTeams` for names. **All-time cumulative**, no date filter.

- **Total External Requests Completed** (`bt_ext_completed_total`) = `COUNTIF(externalRequest IS TRUE)` over the whole table.
- **Per team** (`bt_ext_team_<n>`) = same count joined `ON b.teamId = t.teamId`, one row per team (teams with 0 still shown), ordered by count.

---

## 7a. Challanwala (`reports/challanwala.js` → report `challanwala`)

Added **2026-08-13**. Answers one question: of the challans drivers hand us, which side actually finishes the job — Cabswale in-house, or the Challanwala partner? Both parties are reported on **identical stages** so they compare directly, and the partner's own approval pipeline is broken out so a rejection can be attributed rather than just counted.

View **`reporting.v_challanwala_daily`** ← `businessDataset.SubChallanRequests`, one row per (IST `createdAt` day × settlement party). Every column is a `COUNTIF` or `SUM`, so the module rolls day/week/month by summing rows — each sub-challan has exactly one created day and one party, so summing never double-counts.

⚠ **TESTING DRIVERS ARE EXCLUDED** (`businessDataset.TestingDriverId`, 30 ids) — and here it changes the story, not just the totals. Of 213 raw rows **31 are test traffic**, and **all six `cancelled` rows and all six `pending` rows are test-only**. Reporting the raw table invents a cancellation problem that does not exist: in live data **nothing has ever been cancelled**, failures surface as `refunded`. Two further rows carry a NULL partner (one is literally `id = 'test123'`) and drop out with them — `partnerDetails_id NOT IN (...)` is NULL-rejecting, which is the behaviour we want. **§7's `v_challan_requests_daily` does NOT yet apply this filter**, so its counts still include test traffic.

**Grain.** One row = one SUB-challan. A driver's request can carry several: 180 sub-challans / 102 requests / 92 drivers over 2026-07-15 → 2026-08-12 (1.76 per request).

**Sections** (each metric × prev day / week-to-date / month-to-date, suffix `_prev` / `_week` / `_month`):

| Section | Contents |
|---|---|
| `headline` | handled · completed · refunded · processing · pending · cancelled · completion rate · avg hours to settle |
| `party` | the same stages + rate + turnaround, for `cabswale` and `challanwala` separately |
| `pipeline` | Challanwala's own states: APPROVAL_APPROVED, COMPLETED, ASSIGNED_TO_CHALLANTEAM, START_WORKING_ON_CHALLAN, PENDING, ADMIN_REJECTED, CHALLANTEAM_REJECTED |
| `ai_agent` | agent completed / failed / cancelled — **cabswale side only**, no partner row has ever carried an agent status |
| `routing` | challan type × party |
| `money` | face value · charged · reduction · collected · Cabswale SC · Challanwala SC · GST · gateway · refund exposure |

**`challanWalaStatus` is an EMPTY STRING, not NULL, on cabswale rows** — it is the partner's field and is only meaningful where `settlement_by = 'challanwala'`. Its two rejection states map **exactly** onto the refunds: `ADMIN_REJECTED` + `CHALLANTEAM_REJECTED` = the refunded count, every time.

⚠ **Two different amounts, and they do not always agree.** `challanAmount` is the challan's **face** value; `amountBreakdown_amount` is what the driver was **charged**. They match on 119 of the 131 completed live sub-challans — and on **every single** challanwala/Online row — but on **12 rows** (9 Virtual court, 3 Physical court, all cabswale-settled) the charge is far below face, **₹45,100** lower in total. That is either a genuine court reduction or a data problem. Both figures are carried and the gap is reported as its own metric (`completed_reduction`, `completed_reduced_n`); **do not book it as revenue or as a driver saving until it is confirmed with ops.** With this split the money reconciles on both sides: charged + Cabswale SC + Challanwala SC + GST + gateway = collected.

**Turnaround** is stored as `completed_hours_sum` + `completed_hours_n`, never as a pre-computed average, so the module can average correctly over any date range.

**Findings on the first run** (live, 2026-07-15 → 2026-08-12): Cabswale settled 110 sub-challans at a **90% completion rate** and a 20 h median; Challanwala handled 70 at **46%**, with 36% still processing and a 28 h median. Routing is near-total: **every Online challan goes to the partner, and 105 of 117 Virtual court challans stay in-house.** Cabswale's service charge is earned on **both** sides (₹15,400 in-house + ₹5,700 on partner-settled).

---

## 7. Challan Analytics (`reports/challan-analytics.js` → report `challan_analytics`)

⚠ **This section does NOT exclude testing drivers** — see §7a. Its counts include the 31 test rows, which is where all six `cancelled` and all six `pending` sub-challans come from.

### 7.1 The view: `reporting.v_challan_requests_daily`

Source: **`businessDataset.SubChallanRequests`**, one row per IST day of **`createdAt`** × challan type × settlement party.

- **Challan type**: keyword match on `type` — contains VIRTUAL → `Virtual`, PHYSICAL → `Physical`, ONLINE → `Online`, else `Other`.
- **Settlement party**: `LOWER(TRIM(settlementBy))`, empty → `unknown`.
- Funnel counts on **current** `subStatus`: `pending`, `processing`, `completed`, `cancelled`/`refunded` (folded together).
- `completed_challan_amount` = `SUM(challanAmount)` where `subStatus='completed'`.
- Service charges: `cabswale_sc = SUM(amountBreakdown_cabswaleServiceCharge)`; `challanwala_sc = SUM(amountBreakdown_challanWalaServiceCharge)` **forced to 0 when `settlementBy='cabswale'`**.

### 7.2 Time windows — important!

All windows are on the **creation date** of the request, and the funnel shows the request's **current** status:

| Window | Meaning |
|---|---|
| Prev | requests created on the report day |
| Week | requests created in the **full Mon–Sun week** containing the report day (not week-to-date) |
| Month | requests created in the **full calendar month** (not month-to-date) |

### 7.3 Numbers

| Block | Keys | Logic |
|---|---|---|
| **Funnel** | `pending_/processing_/completed_/cancelled_refunded_` × `prev/week/month` | count of requests created in the window currently in that subStatus |
| **Amount Collected** | `challan_amount_prev/week/month` | `challanAmount` (the fine itself) of currently-completed requests created in the window |
| **Type Distribution** | `challan_type_1/2/3_` × window — **pinned: 1=Virtual, 2=Physical, 3=Online** | count of requests created in the window per type; all three always shown even at 0; `Other` rows are **dropped from this block** (but still count in funnel/amount) |
| **Settlement Analytics** | `challan_settle_<rank>_count/_cabswale_sc/_challanwala_sc/_total_sc` | **ALL-TIME** per settlement party: challan count, Cabswale service charge, Challanwala service charge, total SC = sum of both. Business rule: settled by Cabswale → Challanwala SC = 0; settled by Challanwala → both SCs apply. |

---

## 8. Club Analytics (`reports/club-analytics.js` → report `club_analytics`)

### 8.1 The view: `reporting.v_club_requests_combined`

Source: **`businessDataset.ClubRequests`**, one row per IST day of **`createdAt`**.

Status meanings: `paymentInitiated` = created/unpaid → `pending` = paid, not checked in → `started` = checked in → `completed` = checked out; `cancelled`/`refunded` shown together as Cancelled.

### 8.2 Windowed numbers (`<key>_prev / _week / _month`)

Same window semantics as Challan (§7.2): creation-date based, **full** Mon–Sun week / **full** calendar month.

| Block | Number | Condition |
|---|---|---|
| Request bifurcation | **Member Requests** (`member_*`) | `partnerDetails_isMember IS TRUE` |
| | **Non-Member Requests** (`nonmember_*`) | `partnerDetails_isMember IS NOT TRUE` (NULL = non-member) |
| Funnel | **Payment Initiated / Pending / Started / Completed** | `status =` that value |
| | **Cancelled** (`cancelled_*`) | `status IN ('cancelled','refunded')` |
| Plan bifurcation | **12 Hours** (`plan_12h_*`) | `plan_duration=12 AND plan_durationType='hours'` **AND `status IN ('pending','started','completed')`** — unpaid & cancelled bookings excluded |
| | **24 Hours** (`plan_24h_*`) | same with `plan_duration=24` |

**Check:** Member + Non-Member = sum of the five funnel stages (same window).

### 8.3 Check-in distribution (snapshot as of the report day)

Direct on `businessDataset.ClubRequests`, filter `status IN ('paymentInitiated','pending','started','completed')` (cancelled/refunded excluded; note unpaid **included** here, unlike plan bifurcation). Buckets on `DATE(checkInDate, IST)`:

| Number | Condition |
|---|---|
| **Today's Check-ins** (`checkin_today`) | check-in date = report day |
| **Tomorrow's Check-ins** (`checkin_tomorrow`) | = report day + 1 |
| **Future Check-ins** (`checkin_future`) | > report day + 1 |

Past-dated check-ins are counted nowhere.

---

## 9. Month / Year Progress blocks (`reports/month-progress.js`, `reports/year-progress.js`)

Same definitions as the daily numbers above, **re-summed over the whole window** from the L3 views (so a true window total, independent of which days the rollup ran):

- **Month progress** (`mtd`): 1st of the report month → report day.
- **Year progress** (`ytd`): Indian financial year — 1 April → report day (Jan–Mar belongs to the FY that started the previous April).

Suvidha keys included: all §1 collection/revenue/split numbers, request counts, wallet keys (§3), and `unique_suvidha_drivers` — the latter recomputed as `COUNT(DISTINCT driverId)` over the raw 7 request tables for the whole window (**not** a sum of daily uniques — a driver active on 5 days counts once).

No prior values / % changes on progress numbers.

---

## Appendix A — All hardcoded values in Suvidha logic

| Value | Where | Meaning |
|---|---|---|
| `÷ 1.18` | all net-revenue formulas | 18% GST removal |
| `amount × 2% + serviceCharge × 18%` | `SuvidhaChallanRequests` revenue | challan payment revenue formula (rounded to ₹) |
| `₹121, ₹24` | Direct Challan vs Challan Check split; agent cancelled counts | the known challan-check fee amounts |
| `> ₹99` | agent challan cancelled | drops sub-₹100 rows |
| `('borderTaxRequests','stateTaxRequests','pucRequests','rcMobileUpdateRequests')` | Direct Taxes | pinned Payments subcategory list |
| Virtual / Physical / Online | Challan type distribution | pinned display order 1/2/3; `Other` hidden |
| `plan_duration 12 / 24 hours` | Club plan bifurcation | pinned plan tiers |

## Appendix B — Gotchas

1. **Bucketing dates differ by section**: revenue/requests → `completedAt`; wallet, challan analytics, club analytics, unique drivers → `createdAt`. A request created Monday and completed Tuesday appears in Tuesday's revenue but Monday's challan funnel.
2. **Challan/Club week & month windows are the FULL week/month**, not to-date; Border-tax manual/auto and app-usage use **to-date** windows. Progress blocks are to-date.
3. **Funnels reflect current status** — re-running an old date re-reads today's status of those requests, so funnel history can shift as requests progress.
4. **Test-driver exclusion applies only to Wallet-side numbers** — direct Payments and the request tables include everyone.
5. **`suvidha_agents` counters** come from a nightly-synced cumulative table (`cwPartners`), not from the request tables — they can lag until the sync runs.
