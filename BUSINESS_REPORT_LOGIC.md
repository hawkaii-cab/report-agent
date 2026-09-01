# Daily Business Report — Number Logic (Source of Truth)

> **⚠ Keep this file in sync.** Every time the logic behind any number changes (a SQL view, a filter, a formula, a new/removed metric), update the matching section here **in the same change**. See `CLAUDE.md` → "Logic documentation".
>
> This file documents, for **every number in the daily business report PDF** (`reports/run.js` → `service/render.js`): which BigQuery table it comes from, exactly which conditions are applied, and the formula. Suvidha-family sections are summarised here — full detail lives in `SUVIDHA_LOGIC.md`.

Sections below follow the PDF page order (`service/render.js` → `SECTIONS`).

---

## How to read this file — shared conventions

| Convention | Meaning |
|---|---|
| **IST day** | All day-bucketing is `DATE(<timestamp>, 'Asia/Kolkata')` — never UTC. |
| **% change** | `((today − prior) / ABS(prior)) × 100`. Blank if prior day was 0 or missing. Prior is **recomputed** for `reportDate − 1` from source unless noted. The `ABS` matters only where a metric can go negative (profit, §4): dividing by a raw negative baseline inverts the sign, so a shrinking loss reads as a decline. For non-negative metrics `ABS(prior) === prior` and nothing changes. |
| **GST removal** | Revenue numbers are net of 18% GST (`÷ 1.18`). Collection numbers are always gross. |
| **Collection vs Revenue vs Consumption** | Collection = gross money in (driver payments). Revenue = cabswale's net take. Consumption = money OUT of driver wallets. Wallet top-up = money INTO wallets. |
| **Test drivers** | Wallet-based numbers exclude drivers in `businessDataset.TestingDriverId`. Payments/trips/request tables do **not**. |
| **Trend charts** | 7 daily points (reportDate−6 → reportDate). Dashed tail = 1-day `AI.FORECAST` projection (§26). |
| **Rank in priorValue** | In leaderboard-style sections (routes, guaranteed trips, app usage, support ticket categories, club/challan), `priorValue` stores the **display rank**, not a prior value — no % change there. In the routes section `pctDelta` stores **% share of the day's total**. |

---

## 1. Drivers Benefited (`reports/value-drivers.js` → `value_drivers`)

How many distinct drivers/customers got value that day. View: `reporting.v_value_provided_daily`.

| Number | Source | Logic |
|---|---|---|
| **Driver Value** (`total_unique_drivers`) | `businessDataset.B2bCalls` + 7 Suvidha request tables + `businessDataset.TripsConfirmed` | `COUNT(DISTINCT driverId)` across ALL three streams for the day — globally deduped, so it is **less than the sum of the parts**. |
| **B2C Value** (`b2c_drivers_count`) | `businessDataset.TripsConfirmed` | `COUNT(DISTINCT partnerId)` — drivers who paid a booking-confirmation fee that day. |
| **B2B Value** (`b2b_drivers_count`) | `businessDataset.B2bCalls` | `COUNT(DISTINCT senderId)` per day of `createdAt` — but a day only counts if it had **more than 3 calls total** (`HAVING COUNT(senderId) > 3`, else 0). |
| **Suvidha Value** (`unique_suvidha_drivers`) | 7 Suvidha tables (`SuvidhaBorderTax`, `SuvidhaStateTaxCheck`, `SuvidhaStateTax`, `SuvidhaRcMobileUpdate`, `SuvidhaPuc`, `SuvidhaChallanCheck`, `SuvidhaChallanRequests`) | `COUNT(DISTINCT driverId)` on `createdAt` day (no completion filter). |
| **Value Customers (Phone Exchanged)** (`unique_customers`) | `businessDataset.TripsConfirmed` | `COUNT(DISTINCT phoneNo)` — customers whose number was exchanged. |
| **Repeat (30d / 90d / Lifetime)** (`suvidha_repeat_drivers_*`) | 7 Suvidha tables | Of drivers active on the day, those with any earlier Suvidha request in the window `day−N … day−1` (window **excludes** the day itself). |

---

## 2. Collection (`reports/collection.js` → `collection`)

Gross money in. View: `reporting.v_collection_daily` = all of `businessDataset.Payments` (every category, `SUM(amount)` per `createdAt` IST day) + a Wallet branch used only for suvidhaTax info.

| Number | Logic |
|---|---|
| **Total Collection** (`total_collection`) | `SUM(amount)` over ALL Payments categories for the day. |
| **Subscription Collection** (`subscription_collection`) | `category = 'subscription'`. |
| **Wallet Collection** (`wallet_collection`) | `category = 'wallet'` — wallet top-ups paid through the payment gateway. |
| **Suvidha Collection (Direct)** (`suvidha_collected`) | `category = 'suvidha'` — gross, tax included. |
| **Suvidha Tax Amount** (`suvidha_tax`) | From `v_suvidha_daily` instead: `SUM(SuvidhaTax)` of **completed** requests (see SUVIDHA_LOGIC §1.3) — informational sub-line, not a stack component. |
| **Lead Collection** (`lead_deposit_collected`) | The lead-panel **₹5,000 advance deposits** — `v_lead_model_daily.lead_new_deposits × ₹5,000`. **KPI card only** (Collections group); `reports/collection.js` does not emit it, because the money is already inside `total_collection` via `category = 'others'`. |

### 2.1 Lead Collection — the fourth stream (added 2026-08-18)

**Total Collection sums EVERY Payments category, but only three had a line.** `total_collection`
is defined `cat: null` (`reports/collection.js`), so a category with no breakdown row still lands
in the total and silently widens the gap between the headline and the parts.

That fourth category is **`others`**. It has existed since 2024-08-20 but was a rounding error
(₹1–₹3,000 in a *whole month*) until **2026-08-12**, when the lead-panel ₹5,000 advance deposits
started flowing through it — August alone is ₹116,446. Composition of `others` all-time:
`securityDeposit`/`duty` ₹115,049 (the lead deposits) · untyped legacy ₹4,495 ·
`guaranteedTrip`/`serviceCharge` ₹4,424.

**Reconciliation** — `total − subscription − wallet − suvidha − lead`:

| day | total | `others` | Lead Collection | leftover |
|---|---|---|---|---|
| 2026-08-13 | 208,179 | 25,898 | 25,000 | **+898** ← guaranteed-trip service charges |
| 2026-08-14 | 173,465 | 20,000 | 20,000 | 0 |
| 2026-08-15 | 179,278 | 15,499 | 15,000 | **+499** ← guaranteed-trip service charge |
| 2026-08-16 | 196,099 | 10,000 | 10,000 | 0 |
| 2026-08-17 | 163,038 | 25,000 | 25,000 | **0** |

⚠ **It reconciles to zero on most days but is not guaranteed to.** Two known residuals:
1. **`others` is not purely lead money** — guaranteed-trip service charges ride in the same
   category (₹898 on 08-13, ₹499 on 08-15). Give them their own card if they ever grow.
2. **The card counts deposit ROWS × ₹5,000, not the gateway amount.** On **2026-08-12** that
   reads ₹15,000 against only ₹10,000 of real `others` money (leftover −₹5,000): three rows in
   `LeadAdvanceDeposit`, but one driver's matching `Payments` row carries a ₹5 **test** value.
   This is deliberate — the ₹5,000 business constant is the single source of truth for the
   deposit everywhere (§13), and `LeadAdvanceDeposit.amount` is explicitly not trusted.

⚠ **Lead SALES revenue (`lead_revenue`) is NOT in this group, on purpose.** Every lead purchase
is paid by **wallet debit** (`LeadPayments.paymentDetails_source = 'wallet'`, 110 of 110), so it
never touches `Payments` at all — that money already entered as **Wallet Collection** at top-up
time and leaves as Wallet Consumption. Adding it to Collection would double-count it. It stays a
Revenue-group card.

⚠ **Same `metricKey` as the Leads group's "Deposit Collected" card**, deliberately — one source
of truth, so the two can never print different numbers for the same money. They never appear on
one page: the business report hides the Leads group (`excludeKpiGroups`), and the Lead Model
Report whitelists it and drops Collections. **KPI-card only** — there is no `lead_collection`
metric, no series and no forecast tail; the card resolves the existing key on all three horizons
(`lead_model` prev-day, `month_progress` MTD, `year_progress` YTD), so no rollup change was
needed. It is a **flow**, so it must stay OUT of render's `STOCK_KEYS` (only the *float* is a
level).

⚠ **A refundable deposit is arguably not "collection" at all** — it is the ₹105,000 Deposit
Float Held liability (§13). It is included here because `total_collection` already contains it
and the parts must reconcile to the headline. Excluding it instead would mean changing
`total_collection`, which also feeds Profit and the MTD/YTD pages — a separate decision.

---

## 3. Revenue (`reports/revenue.js` → `revenue`)

Cabswale's net take, five streams LEFT-joined onto a **generated date spine**
(`GENERATE_DATE_ARRAY` over the 7-day window) — not onto any component view.

| Number | Source | Logic |
|---|---|---|
| **Subscription Revenue** (`rev_subscription_revenue`) | `v_subscription_daily` ← `businessDataset.Payments` `category='subscription'` **AND `driverId IS NOT NULL`** | `SUM(amount) ÷ 1.18` |
| **Booking Revenue** (`rev_booking_revenue`) | `businessDataset.TripsConfirmed` | `SUM(amount) ÷ 1.18` |
| **Suvidha Revenue** (`rev_suvidha_revenue`) | `v_suvidha_daily` | `SUM(net_revenue)` — already net inside the view (see SUVIDHA_LOGIC §1.1, incl. the special challan formula). |
| **Guaranteed Trips Revenue** (`rev_guaranteed_trips_revenue`) | `businessDataset.guaranteedTrips` | `SUM(advanceAmount)` where `status = 'completed'`, by `createdAt` day, `÷ 1.18`. |
| **Vendor Revenue** (`rev_vendor_revenue`) | `reporting.v_vendor_revenue_daily` ← `businessDataset.Payments` | `SUM(amount) ÷ 1.18` where `category = 'subscription'` **AND** `driverId IS NULL` **AND** `amount > 5000`, bucketed by `DATE(createdAt,'Asia/Kolkata')`. |
| **Total Revenue** (`total_revenue`) | — | exact sum of the five above. |

### Vendor Revenue (`rev_vendor_revenue`) — the fifth stream

Subscription money paid by **vendors** rather than individual drivers. A vendor payment is
identified by *both* conditions together: `driverId IS NULL` (not attached to a driver
account) **and** `amount > 5000` (above every individual driver plan). `amount > 5000` alone
would misread a driver plan above ₹5,000 as vendor money if one ever launches.

**Subscription and vendor do not overlap** (changed 2026-08-03). `v_subscription_daily` now
excludes every `driverId IS NULL` row, and vendor payments are by definition driver-less, so
the two streams partition the payments cleanly:

```
rev_subscription_revenue = SUM(amount) ÷ 1.18   where driverId IS NOT NULL
rev_vendor_revenue       = SUM(amount) ÷ 1.18   where driverId IS NULL AND amount > 5000
total_revenue            = subscription + vendor + booking + suvidha + guaranteed
```

⚠ **Add the vendor stream; never subtract it out of subscription first.** Subscription no
longer contains it, so a "carve-out" would remove the money twice. Equally, never re-admit
`driverId IS NULL` rows to `v_subscription_daily` while vendor is summed separately — that is
the double-count in the other direction.

⚠ **Driver-less payments at or below ₹5,000 are now dropped from revenue entirely** — they
are neither subscription (no driver) nor vendor (too small). FY-to-date that is 32 payments,
₹12,802 gross / ₹10,849 net, none of them in the last 8 days. This is deliberate: a
subscription attached to no driver is not driver revenue.

Applies identically in `reports/revenue.js`, `month-progress.js`, `year-progress.js` and
`reporting.v_profit_daily` (§4) — so Revenue and Profit never disagree about revenue.
Renders as a breakdown row in the Revenue section **and** as a KPI card in the Revenue group
on KEY METRICS / MONTH-TO-DATE / YEAR-TO-DATE. No trend chart, no forecast series.

⚠ **Both spines must carry the vendor view.** `v_subscription_daily` no longer has a row on a
day whose subscription payments were *all* driver-less, so a vendor day is no longer implied
by a subscription day. `v_profit_daily`'s spine therefore `UNION DISTINCT`s the vendor view,
and `month-progress.js` / `year-progress.js` query vendor **standalone** instead of joining it
onto the subscription-driven query — a join there would silently drop that day's vendor money.

⚠ **Not yet applied to the weekly and monthly reports.** `v_subscription_weekly` /
`v_subscription_monthly` are `SUM` wrappers over `v_subscription_daily`, so they inherit the
driver-less exclusion automatically — but `reports/weekly/*` and `reports/monthly/*` do not
add the vendor stream back. Their Total Revenue is therefore *lower* than the daily report's
by the vendor amount (₹75,424 FY-to-date). Fix by mirroring §3 there.

⚠ **Each stream zeroes independently.** The spine must stay generated. Previously the query
was driven `FROM v_subscription_daily`, so a day with no subscription row dropped the whole
row and reported booking, suvidha, guaranteed *and* total as ₹0. This fired for real on
**2026-07-19**, when the upstream writer began stamping subscription payments as
`category='others'` in `businessDataset.Payments` (from 2026-07-16, fully by 07-17), leaving
`v_subscription_daily` with no row. The same spine fix is applied in the weekly and monthly
mirrors. Never re-point the `FROM` at a component view.

⚠ `rev_subscription_revenue` is still genuinely ₹0 from 2026-07-17 onward — that is the
upstream category-labelling bug (the payments arrive under `others`), not a report bug. It
must be fixed in the ingestion writer, and the affected rows backfilled.

---

## 4. Profit (`reports/profit.js` → `profit`)

View: `reporting.v_profit_daily`.

| Number | Logic |
|---|---|
| **Total Revenue** (`profit_revenue`) | `subscription÷1.18 + vendor÷1.18 + booking÷1.18 + suvidha net_revenue (no extra ÷) + guaranteed completed advance÷1.18` — the same five non-overlapping streams as §3. Equals §3's `total_revenue` exactly. |
| **Total Expense** (`profit_total_expense`) | marketing `total_expense` (§12) + `total_tech_expense` (§13) + `total_other_expense` (§14). |
| **Total Profit** (`total_profit`) | Revenue − Expense (exact). |

⚠ Because all three expense feeds are **monthly-averaged/spread** (see §12–14), profit for every day of a month changes retroactively as expense rows land.

⚠ **Two negative cases, both now handled — do not regress either.**

1. *Missing component.* The view's day spine is the `UNION DISTINCT` of every component's
   dates, so a component with no row contributes 0 rather than deleting the day. Previously
   `rev` was driven `FROM v_subscription_daily` and the final `SELECT` `FROM rev`, so
   **2026-07-19** (no subscription row — see §3) produced no profit row at all and the report
   showed revenue, expense *and* profit as ₹0 — hiding ~₹24.9k of real tech expense and a
   real ₹16.9k loss behind a flat zero.
2. *Negative profit.* `total_profit` legitimately goes negative. `pctDelta` divides by
   `ABS(prior)` so the sign tracks direction: a loss shrinking is positive, a loss deepening
   is negative. See the `% change` row in the conventions table.

**Display:** `total_profit` is the sole member of `SIGNED_RAW_KEYS` in `service/render.js`.
It renders **raw** — never abbreviated to k/L/Cr — with the sign ahead of the symbol
(`-₹16,542`, not `₹-17k`), so the exact size of the shortfall is legible. Every other metric
keeps its existing compact formatting. Add a key here only if it can genuinely go negative.

---

## 5. Consumption / Wallet (`reports/consumption.js` → `consumption`)

Source for all: **`businessDataset.Wallet`**, test drivers excluded, bucketed by `createdAt` IST day (view `v_consumption_daily`).

**Refund rule — a refunded charge is dropped at source, not subtracted later.** A refund credit carries the original debit's `walletTxId` in its `referenceId` (exact 1:1 link). A debit counts only while **no refund points at it**; the refund credit is then ignored, so the pair nets to zero on the day the money was actually spent. Refunds are always full-amount (0 partial of 3,040), so dropping the debit is exact, and it stays correct when one debit is refunded twice.
*Why:* the old rule subtracted a refund on the day the **refund** was issued, but ~16% of refunds are issued after their charge day — so a day with few debits went negative and dragged its parent total **below one of its own components** (2026-07-05: `suvidha_consumption` read ₹7,233 while its Border Tax part alone was ₹7,484; `stateTaxRequests` showed −₹275 for a refund of a 07-04 charge). Now every day is ≥ 0 and total ≥ each part.
*Trade-off (accepted):* a refund arriving later retroactively lowers the **original charge's** day, so re-running an old date can differ from the PDF already sent.
*Legacy / unlinked refunds* (no `referenceId`) fall back to the old same-day netting. `referenceId` is populated for **`suvidha` only** (since Apr 2026; 2,999 linked vs 13 unlinked). **`booking` (0 linked) and `others` (13 of 97) do not carry it**, so `others_consumption` can still go negative until the source populates `referenceId` for those categories.

| Number | Condition |
|---|---|
| **Wallet Consumption** (`wallet_consumption`) | `category IN ('booking','suvidha','others')` — money OUT. `walletTopUp` **explicitly excluded**. |
| **Wallet Recharge** (`wallet_topup`) | `category='walletTopUp' AND type='credit'` (view `v_wallet_topup_daily`; credits only, no refund netting). |
| **Booking / Suvidha / Other** (`booking_consumption`, `suvidha_consumption`, `others_consumption`) | per-category splits of Wallet Consumption. |
| **Hold Amount (Guaranteed Trips)** (`guaranteed_hold_amount`) | from `businessDataset.guaranteedTrips`: `SUM(advanceAmount)` where `status IN ('driverAssigned','driverAssigningManually','tripLocked','started')`, by `createdAt` day. **Not** part of Wallet Consumption. |
| **Border Tax / State Tax Check / Challan Check Wallet** (`suvidha_*_wallet`) | `v_suvidha_wallet_daily` subcategory splits — see SUVIDHA_LOGIC §3. |
| **Wallet Lead Consumption** (`lead_wallet_consumption`) | **Not from `Wallet`** — `v_lead_model_daily.lead_wallet_spend` ← `businessDataset.LeadPayments`, `SUM(amount)` where `paymentDetails_status = TRUE` **AND `paymentDetails_source = 'wallet'`**, by `paymentDetails_at` IST day. A **named sub-part of `others_consumption`**, not a fourth sibling. Breakdown label "Lead Panel (part of Other)". |

**Check:** Wallet Consumption = Booking + Suvidha + Other. **Lead is inside Other — do not add it to that sum.**

### 5.1 Wallet Lead Consumption — the wallet side of the lead panel (added 2026-08-18)

Money drivers spend buying leads, funded from their wallet. Rendered as a **Wallet Lead
Consumption** KPI card in the Wallet group on all three horizons, and as a
"Lead Panel (part of Other)" breakdown row in the Wallet section.

⚠ **It cannot be derived from `businessDataset.Wallet`, which is why it reads the lead view
instead.** A lead debit is indistinguishable inside `Wallet`: it lands under
`category = 'others'` with a **NULL `subcategory`** (all 818 rows ever), and
`LeadPayments.paymentDetails_ledgerId` matches **neither** `Wallet.walletTxId` **nor**
`Wallet.referenceId` (0 of 110, both directions). So `others` wallet debits are a strict
**superset** of lead spend — ₹1,727 vs ₹1,498 on 2026-08-17, and ₹7,416 vs ₹946 on 08-13 —
and `LeadPayments` is the only usable source.

⚠ **Therefore it does NOT reconcile into the Booking + Suvidha + Other check.** It is a
sub-part of Other, reported for visibility. Adding it as a fourth term double-counts.

⚠ **Same money as "Lead Sales Revenue" (`lead_revenue`) seen from the wallet side, but a
deliberately SEPARATE key.** `lead_revenue` counts every lead purchase whatever funded it;
`lead_wallet_consumption` counts only the wallet-funded ones. They are equal today
(`paymentDetails_source = 'wallet'` on 110 of 110) and are allowed to diverge later without
either label becoming a lie — the reason the source filter is written into the view rather
than relying on the current data happening to be 100% wallet. Contrast §2.1, where **Lead
Collection** deliberately *reuses* `lead_deposit_collected`: there the two labels describe the
same quantity by definition, here they only coincide.

Values on 2026-08-17: prev day **₹1,498** · month-to-date **₹5,248** · year-to-date **₹5,248**.

Emitted by `reports/consumption.js` (prev-day) and by `month-progress.js` / `year-progress.js`
(MTD / YTD) — the four-place path in CLAUDE.md, minus a forecast entry (no trend chart).

---

## 6. Driver Wallet Analytics (`reports/driver-wallet-balance.js` → `driver_wallet_balance`)

Renamed from "Driver Wallet Balance" on 2026-08-18, when the trend chart was dropped and the
Money Aging table added. The section is now **one headline card + one table, no chart**
(`noChart: true` on the `SECTIONS` entry in `service/render.js`). The report **name** stays
`driver_wallet_balance` — only the display title changed.

It is the **first section in the report**, immediately after the KEY METRICS pages (page 10 of
49 on 2026-08-17: cover, index, prev-day, month-to-date, year-to-date, then this). That is set
purely by its position in the `SECTIONS` array, which is the single source of layout order.

| Number | Logic |
|---|---|
| **Driver Wallet Balance** (`driver_wallet_balance`) | `SUM(balance)` over `businessDataset.currentDriverBalance` **WHERE `balance > 0`, test drivers excluded** — snapshotted into `reporting.t_current_driver_balance_daily`.`total_liability` by a MERGE in `reports/run.js` at rollup time (one row per day, keyed `syncedAt`). |
| **Money Aging** (`dwb_aging_1` … `dwb_aging_7`) | FIFO age distribution of that balance — see §6.1. |

**Redefined 2026-08-18.** The metric used to be `SUM(balance)` with **no filter**, which summed
overdrawn drivers in and so netted them off — a *net position*, not a liability. It is now the
liability: what cabswale actually owes drivers. You do not owe a negative balance.

| | old (to 2026-08-17) | new (from 2026-08-18) |
|---|---|---|
| column | `total_balance` | **`total_liability`** |
| filter | none | `balance > 0`, test drivers excluded |
| 2026-08-17 value | ₹1,06,25,986 | **₹1,09,78,013** |

The step up is ₹3,52,027 — the 2,060 drivers in overdraft that used to be netted off. The
test-driver exclusion is a **no-op** on this table (`businessDataset.currentDriverBalance`
holds none; `production.currentDriverBalance` carries 29 of them worth ₹1,64,557). It is
written into the MERGE anyway so the definition is self-documenting.

**How the card number is built, end to end** (₹1,09,78,013 on 2026-08-17):

```
businessDataset.currentDriverBalance      one row per driver: driverId, balance, syncedAt
        ↓   SUM(balance) WHERE balance > 0 AND driverId NOT IN TestingDriverId
        ↓   reports/run.js MERGE, at rollup time
reporting.t_current_driver_balance_daily  syncedAt, total_balance (old), total_liability (new)
        ↓   SELECT total_liability WHERE syncedAt = reportDate AND total_liability IS NOT NULL
        ↓   reports/driver-wallet-balance.js
ReportMetrics.driver_wallet_balance       → the KPI card + the section headline
```

Both columns are written every day. `total_balance` is kept only so the pre-redefinition
history stays intact and the basis change is auditable; **nothing reads it any more**
(`reports/year-progress.js` was moved to `total_liability` in the same change).

⚠ **`total_liability` CANNOT BE BACKFILLED, and days before 2026-08-18 must stay NULL.**
`currentDriverBalance` is current-state only; there is no frozen per-day balance anywhere
(`DriverDailySnapshot` has no balance column); and replaying `driverWalletTransactions`
misestimates the overdraft component by ~60% (−₹5.66L replayed vs −₹3.52L actual), so any
reconstruction would be invented precision. The reader therefore filters
`total_liability IS NOT NULL` and **skips** those days rather than falling back to
`total_balance` — silently mixing a net position into a liability series would put a fake
~3.3% step in the trend. Practical effect: the first report on the new basis shows **no
prev-day delta** (`pctDelta` returns null against a zero prior), and the delta becomes
meaningful again from the next day's rollup.

⚠ The MERGE reads the **live** balance table at run time and stamps it with `@d` — re-running
an old `REPORT_DATE` overwrites that day's row with **today's** total.

⚠ **`businessDataset.currentDriverBalance` ≠ `production.currentDriverBalance`.** The former
holds 559,231 rows with test drivers already stripped; the latter 559,260 including 29 test
drivers. After both exclusions the populations are identical, which is why the card (reading
businessDataset) and §6.1's aging (reading production) now tie exactly.

### 6.1 Money Aging — FIFO age of the wallet liability (added 2026-08-18)

How long the money in driver wallets has been sitting there. Per driver, ledger **credits**
(`production.driverWalletTransactions`, `type='credit'`) are consumed oldest-first by that
driver's total `debit + hold`; whatever survives is their balance, and each surviving layer is
aged by **its own credit date** against `CURRENT_DATE('Asia/Kolkata')`.

Surviving layers are then **scaled to `production.currentDriverBalance` per driver**
(`remaining × balance / total_remaining`), so the table always ties to the authoritative
balance even where the ledger is incomplete. A driver with a balance but no usable credit
layers falls into slab 7, *unaged (no ledger basis)*.

Cleaning: test drivers (`businessDataset.TestingDriverId`) excluded; one corrupt ledger row
(`transactionId = 'uzZsqATLCwNPmgOvipEa'`) excluded; NULL `partnerId` / `createdAt` / `type`
excluded.

Slabs: `0-15` · `16-30` · `31-90` · `91-180` · `181-365` · `365+` days · `unaged`.

Values on 2026-08-18 (total **₹1,09,78,013**):

| slab | drivers | liability | % |
|---|---|---|---|
| 0–15 days | 906 | ₹3,60,108 | 3.28% |
| 16–30 days | 655 | ₹2,27,427 | 2.07% |
| 31–90 days | 4,261 | ₹15,70,028 | 14.30% |
| 91–180 days | 7,776 | ₹26,38,984 | 24.04% |
| **181–365 days** | **15,334** | **₹61,12,350** | **55.68%** |
| 365+ days | 62 | ₹13,342 | 0.12% |
| unaged | 165 | ₹55,775 | 0.51% |

✅ **The table total now TIES to the card above it** — both are ₹1,09,78,013 on 2026-08-17.
Before the 2026-08-18 redefinition the card was a net position (₹1,06,25,986) and the two
deliberately disagreed by the ₹3,52,027 of overdrafts; putting the card on the liability basis
closed that gap. They read different tables (card → `businessDataset`, aging → `production`)
but identical populations once test drivers are excluded from both.

⚠ **The aging is LIVE, not as-of the report date.** It reads a current-state table and buckets
against today. Re-running an old `REPORT_DATE` returns **today's** aging — the same drift
CLAUDE.md warns about for `production.drivers`. There is no historical balance-by-age snapshot
to reconstruct from; freezing one nightly is the fix if this ever needs history.

⚠ **The `drivers` column does not sum** (29,159 across slabs vs 26,715 distinct drivers
holding a balance). One driver's balance can survive as several FIFO layers of different ages
and is counted in every slab it has money in. The **liability column does sum** — that is the
one the TOTAL row adds. Both caveats are printed under the table in the PDF.

**Storage shape** — three numbers ride on one metric row: `value` = liability,
`priorValue` = driver count (display metadata, **not** a prior-day value — same stash-a-number
precedent as the subscription renewal-rate rows), `insightText` = `pct_of_total` as a string.
`pctDelta` is null: a live snapshot has no prior-day baseline. The `dwb_aging_*` rows are
`section: 'breakdown'` so they reach the renderer, but `reportSection()` filters them out of
the generic breakdown table — they are drawn only by the Money Aging table.

---

## 7. Driver LTV (`reports/driver-ltv.js` → `driver_ltv`)

View: `reporting.v_driver_ltv_daily`. Revenue events (all pre-GST):

- `businessDataset.Payments` `category='subscription'` → `amount ÷ 1.18` (by `createdAt`)
- 6 Suvidha tables `completedAt IS NOT NULL` → `serviceCharge ÷ 1.18`, except `SuvidhaChallanRequests` → the special challan formula (by `completedAt`)
- `businessDataset.TripsConfirmed` → `amount ÷ 1.18`, driver = `partnerId`

Only rows with `driverId IS NOT NULL AND revenue > 0` count. **Guaranteed-trips revenue is NOT included** (unlike §3).

| Number | Logic |
|---|---|
| **Driver LTV** (`driver_ltv`) | cumulative revenue up to the day ÷ cumulative paying drivers (each driver enters the cohort once, on their first positive-revenue day). |

---

## 8. Daily ARPU (`reports/daily-arpu.js` → `daily_arpu`)

Same view & streams as §7.

| Number | Logic |
|---|---|
| **Daily ARPU** (`daily_arpu`) | that day's revenue ÷ that day's distinct paying drivers. |
| **Daily Revenue** (`daily_arpu_revenue`) | `SUM(revenue)` of the day's positive events. |
| **Daily Paying Drivers** (`daily_arpu_drivers`) | `COUNT(DISTINCT driverId)` with revenue > 0 that day. |

---

## 9. Subscription (`reports/subscription.js` → `subscription`)

View: `reporting.v_subscription_daily` ← `businessDataset.Payments WHERE category='subscription' AND driverId IS NOT NULL`, by `createdAt` IST day. "First day" per driver = their earliest-ever subscription payment day.

⚠ **`driverId IS NULL` rows are excluded** (2026-08-03). A subscription attached to no driver
is not a driver subscription: the large ones (> ₹5,000) are vendor money and are reported as
**Vendor Revenue** in §3, the rest (32 rows, ₹12,802 gross FY-to-date) are dropped. This also
repairs New vs Old above — `PARTITION BY driverId` used to lump every driver-less payment into
a single `NULL` partition, counting one as "new" and the rest as renewals of a nonexistent
driver. `v_subscription_weekly` / `v_subscription_monthly` are `SUM` wrappers over this view
and inherit the exclusion.

| Number | Logic |
|---|---|
| **Subscription Revenue** (`subscription_revenue`) | `SUM(amount) ÷ 1.18`. |
| **New User Subscription Revenue** (`new_user_subscription`) | payments made on the driver's first-ever day ÷ 1.18. |
| **Old User Subscription Revenue** (`old_user_subscription`) | payments after the first day ÷ 1.18. **New + Old = Total, exact.** |
| **Active Membership** (`active_membership`) | View `v_membership_daily`: from **2026-05-28** = the frozen midnight snapshot `businessDataset.DriverDailySnapshot.activeMemberships` (count of `production.drivers WHERE membershipActive`). Before that = reconstruction: distinct drivers with a **paid, non-trial** membership period covering the day (`DriversMembershipHistory` ∪ current period in `production.drivers`, period-overlap `start ≤ day ≤ end`). |
| **Expiring `<Mon YYYY>`** (`sub_expiry_m0` … `sub_expiry_m3`) | Subscription expiry outlook — 4 breakdown rows for the report month + the following 3. Population = drivers whose `DATE(membershipEndDate, 'Asia/Kolkata')` falls in that calendar month AND whose `LOWER(membershipPlan)` is one of the explicit paid plans **`plusplan, quarterly, halfyearly, customoffer, monthly, yearly`** (matched case-insensitively, so `halfyearly`/`halfYearly` both count). Any other plan value — trials included — is excluded. The `membershipActive` flag is **deliberately NOT applied**, so a month's count includes paid subs that already lapsed earlier in that month (churn) as well as still-active upcoming ones. **Whole calendar month.** **CURRENT month (m0) is FROZEN** (since 2026-07): `COUNT(DISTINCT driverId)` from **`reporting.SubscriptionExpirySnapshot`** — a driver-level cohort captured **once per month, on the month's first rollup run** (`ensureExpirySnapshot()` in `reports/subscription.js`: reads `production.drivers` live and inserts only if that month has no rows yet; idempotent afterwards). Fix for the drift problem: `production.drivers` is live, and every renewal pushes `membershipEndDate` forward — dropping the driver out of the current month's bucket — so the old live count only shrank through the month and could never answer "how many were due to expire this month as of the 1st". **FUTURE months (m1–m3) stay live** from `production.drivers` (an outlook; each freezes in turn on its own 1st). Fallback: a month with no snapshot rows uses the live count (old drifting behavior — applies only to report re-runs for months predating the snapshot table). **July 2026 was backfilled by reconstruction** (`source='reconstructed'`, 5,154 drivers): live rows still ending in July ∪ `DriversMembershipHistory` periods ending in July that were `updatedAt`-archived on/after Jul 1 (= renewals that happened during July; rows archived earlier were renewed pre-July and were not in the Jul-1 cohort), deduped by driverId. No prior-day baseline (delta shown as "—"). |
| **Renewed of Expiring `<Mon YYYY>`** (`sub_expiry_renewed_m0`) | Of the **frozen expiring cohort** above, how many recharged: `COUNT(DISTINCT driverId)` of snapshot drivers (`snapshotMonth = current month`) who made **any** subscription payment (`businessDataset.Payments`, `category='subscription'`) during that calendar month. Payment-based on purpose — a state-based test ("endDate now past month-end") misses renewals that sync late or start after a lapse. **A true subset of Expiring `<current month>`** — the renewal rate of the cohort is this ÷ the frozen count. Only emitted when a snapshot exists for the month. No prior-day baseline (delta "—"). |
| **Recharged `<Mon YYYY>`** (`sub_renewed_m0`) | **ALL** recharge-again (renewal) payers for the current (report) month — any driver, not just the expiring cohort. `COUNT(DISTINCT driverId)` from `businessDataset.Payments` (`category = 'subscription'`, `driverId IS NOT NULL`) of drivers who made a subscription payment in that month **on a day *after* their first-ever subscription payment** (a renewal, not a first-timer). `firstDate = MIN(payment day) OVER (PARTITION BY driverId)` is computed over **all** history before the month filter, so the new-vs-renewal split is correct. **NOT a subset of the Expiring bucket** (it includes renewals by drivers expiring in later months); it answers "total renewal activity", while **Renewed of Expiring** answers "of those due this month, how many came back". Only the current month is shown. No prior-day baseline (delta "—"). |

### Membership Waterfall (month-to-date) — `mw_*` rows → waterfall chart

Bridges the active-membership stock across the report month: **Opening + New + Win-backs + Renewed − Expired ± Adj = Closing** (always closes — Adj is the computed remainder). Rendered as a floating-step bar chart at the end of the subscription section; the `mw_` rows are excluded from the breakdown table (chart-only). Window = 1st of the report month → report date.

| Bar (`metricKey`) | Logic |
|---|---|
| **Opening** (`mw_opening`) | `v_membership_daily.active_count` on the **1st of the report month** (frozen `DriverDailySnapshot` midnight count — the state at month start). |
| **+ New** (`mw_new`) | Distinct subscription payers in the window whose **first-ever** payment day falls in the window AND who are **NOT** in the month's frozen expiry cohort. (A cohort member's "first" payment is a renewal in substance — their membership predates the payment record — so they land in Renewed instead.) |
| **+ Win-backs** (`mw_winback`) | Distinct **repeat** payers in the window (first-ever payment before month start) NOT in the cohort — drivers who expired in an earlier month and came back. |
| **+ Renewed** (`mw_renewed`) | Distinct cohort drivers with any subscription payment in the window — `sub_expiry_renewed_m0` capped at `payment day ≤ reportDate`. The three payer buckets are a **disjoint partition** of all window payers (split by in-cohort? × first-ever-in-window?). |
| **− Expired** (`mw_expired`) | **GROSS** expiry wave: ALL cohort drivers whose snapshotted `membershipEndDate ≤ reportDate` — including the ones who renewed (they're added back by the Renewed bar). Net churn = Expired − Renewed. |
| **± Adj** (`mw_drift`) | `Closing − (Opening + New + Win-backs + Renewed − Expired)`. Deliberate drift line: opening/closing come from the `membershipActive` flag snapshot while flows come from payments/cohort joins (the flag-vs-paid seam), and movements outside the buckets exist (mid-month cancellations of later-month plans, early renewers not yet due). Kept visible rather than force-balanced so it stays debuggable (~+200 on 2026-07). |
| **Closing** (`mw_closing`) | `active_membership` on the report date (same frozen snapshot as the Active Membership row). |

Chart colors (CVD-validated): slate totals `#334155`, blue inflows `#2563eb`, orange outflow `#ea580c`, gray adjustment `#94a3b8`; every bar direct-labeled with its signed value.

### Renewal Rate — last 3 completed months (`rr_*` rows → two % bar charts)

Two side-by-side bar charts after the waterfall. **Population = the frozen expiry cohorts (`reporting.SubscriptionExpirySnapshot`) of the 3 months BEFORE the report month** (completed months only, so rates are final; Apr/May/Jun 2026 were backfilled by reconstruction — note April is a ~15k outlier from a March `plusplan` promo wave that mostly lapsed, and it is included on purpose). **Renewed** = the cohort driver made any subscription payment (`businessDataset.Payments`, `category='subscription'`) during their **own expiry month**. Rates are **pooled**: `SUM(renewed) ÷ SUM(cohort)` across the 3 monthly cohorts.

| Chart (`metricKey`) | Logic |
|---|---|
| **By plan group** (`rr_plan_quarterly/monthly`) | **Active plans only — the two currently on sale**: **Quarterly** = `quarterly` (90d) and **Monthly** = `monthly` + `plusplan` (both 30-day products, so this merge IS correct; durations verified via median `durationDays` in `DriversMembershipHistory`). Legacy discontinued plans (`yearly` 365d, `halfyearly` 180d) and `customoffer` (no fixed duration) are **excluded from this chart** — their drivers still count in the city/duty charts' cohorts. Bars ordered longest-plan-first. |
| **By top cities** (`rr_city_1..5`) | City = `production.drivers.city` (current value; label = part before the comma; null/empty excluded). **Top 5 by RATE among cities with a pooled cohort ≥ 50 drivers** — the floor keeps tiny towns from posting misleading 100% rates. |
| **By duties received** (`rr_duty_0/1_2/3_5/6p`) | Duty = a row in `businessDataset.TripsConfirmed` (a phone-number exchange — the driver actually received a customer connection; driver column = `partnerId`, ~99.5% of which match `production.drivers.driverId`). Each cohort driver is bucketed by duties received in the **calendar month BEFORE their expiry month** (a June-expiring driver counts May duties): **0 / 1–2 / 3–5 / 6+**. Shows the value-received → renewal correlation. |

`value` = rate in % (1dp). **`priorValue` = pooled cohort size** (display metadata shown in the caption under each chart — the same stash-a-rank precedent as the challan/agents sections, NOT a prior-day value; `pctDelta` stays null). Rows are chart-only (`rr_` prefix is excluded from the breakdown table).

Series only: `subscription_count` = raw payment count per day (no metric row).

---

## 10. Booking (`reports/booking.js` → `booking`)

View: `reporting.v_booking_daily` ← **`businessDataset.TripsConfirmed`** (a row = a phone-number exchange), no filters, by `createdAt` IST day.

| Number | Logic |
|---|---|
| **Booking Revenue** (`booking_revenue`) | `SUM(amount) ÷ 1.18`. |
| **Trips with Phone Exchange** (`trips_phone_exchange`) | `COUNT(DISTINCT tripId)` per day. |

---

## 11. Suvidha sections (`suvidha`, `suvidha_per_service`, `suvidha_agents`, `border_tax_requests`, `challan_analytics`)

Full detail in **`SUVIDHA_LOGIC.md`**. One-line summaries:

- **Suvidha Revenue** — net service-charge revenue of completed requests from 6 request tables; challan payments use `serviceCharge + 2%·amount + 18%·serviceCharge`, everything else `serviceCharge ÷ 1.18`.
- **Per-service** — same, split by service (border tax, PUC, state tax, state tax check, challan requests, challan check).
- **Agents** — all-time completed counters from `businessDataset.cwPartners` + cancelled counts from raw request tables (₹121/sub-₹100 rows excluded for challan).
- **Border tax** — completed requests on the day classified credit / member / non-member; manual (`processType` null or 'manual') vs auto ('auto') over day/WTD/MTD; all-time external requests per team.
- **Challan analytics** — `businessDataset.SubChallanRequests` by **creation** date: funnel on current subStatus, completed challan amount, Virtual/Physical/Online distribution, all-time settlement economics (Cabswale vs Challanwala service charges).

---

## 12. Marketing Expenses (`reports/expense.js` → `expenses`)

View: `reporting.v_expense_daily` ← **`expenses.marketingExpense`** (sheet-backed; columns Date, Google_Ads, Influencer).

**The daily number is NOT that day's spend** — it is the month-to-date total ÷ day-of-month (smoothed). Every day of a month changes retroactively as new spend rows land.

| Number | Logic |
|---|---|
| **Google Ads** (`google_ads`) | MTD `SUM(Google_Ads)` ÷ day-of-month. |
| **Influencer** (`influencer`) | MTD `SUM(Influencer)` ÷ day-of-month. |
| **Total Marketing Expense** (`total_expense`) | Google Ads + Influencer (of the smoothed values). |

---

## 13. Tech Expenses (`reports/tech-expense.js` → `tech_expenses`)

View: `reporting.v_tech_expense_daily` ← **`expenses.techExp`**. Three averaging rules:

| Rule | Vendors | Formula |
|---|---|---|
| **A — usage-billed**: MTD running sum ÷ day-of-month | `google_cloud`, `customer_interakt`, `partner_interakt`, `otp_less`, `cashfree` | like §12 |
| **B — flat monthly**: whole-month total ÷ days-in-month | `invincible`, `digital_ocean`, `claude`, `chatgpt`, `slack`, `gemini`, `whatsapp_tool`, `legality`, `godaddy`, `hiring_portals`, `canva`, `kalakar_io` | constant per day within the month |
| **C — annual amortisation** | `superfone` | trailing-365-day `SUM(Superfone)` ÷ 365 |

- **Total Tech Expense** (`total_tech_expense`) = sum of all vendor daily values.
- A vendor row appears in the PDF only if today's or yesterday's value ≠ 0 (zero vendors are hidden).

**Google Cloud freshness (`google_cloud`).** `techExp` is a daily `CREATE OR REPLACE` mirror of the "Expenses" Google Sheet (`expenses.ext_techExpRaw`); the sheet's `Google cloud` column is filled from the GCP billing export by `service/gcp-sheet.js` (`syncGcpCostToSheet`), which runs **after** the rollup. To stop the report reading a stale/empty cell, `reports/run.js` calls `syncGcpCostToTechExp()` at the **start of every daily rollup** (before any report builds): it MERGEs the billing-export net cost — `SUM(cost)+SUM(credits)`, bucketed **Pacific-time**, identical formula to the sheet — straight into `expenses.techExp.Google_cloud` for settled days (up to **day-before-yesterday**; yesterday isn't settled) whose cell is still `NULL`. It **never overwrites** an existing value, so sheet/manual entries win and the next sheet→techExp rebuild reconciles both stores. Note: GCP restates a day for a while, so a freshly-filled empty day can differ slightly from the sheet's earlier snapshot until the rebuild aligns them.

**Nightly ordering (load-bearing — do not reschedule one leg in isolation).** Four jobs touch `expenses.techExp` every night and only this order is correct:

| IST | Job | Effect on `techExp` |
|---|---|---|
| 04:00 | `syncGcpCostToTechExp()` (`reports/run.js`) | MERGEs settled GCP cost into `Google_cloud` |
| 04:01–04:09 | rollup builds all reports | every section reads the **same** `techExp` |
| ~04:10 | `syncGcpCostToSheet()` (`function.js`) | writes the same figures into the "Tech exp" sheet |
| 05:00 | scheduled query **"Nightly Sync - Tech Exp"** | `CREATE OR REPLACE TABLE techExp` from the sheet — re-affirms, wipes nothing |

The rebuild ran at **04:06 IST** until 2026-08-10, i.e. *between* rows 2 and 3. It therefore dropped the newest day's `Google_cloud` (not yet written to the sheet) **mid-rollup**: §13 Tech Expenses was built before the wipe and §4 Profit after it, so `total_tech_expense` and `profit_total_expense` disagreed even though marketing and other expense were ₹0 and the two must be identical. It went either way on a ~1-second margin — 2026-08-07 (₹4,681 vs ₹1,947) and 2026-08-09 (₹7,057 vs ₹5,144) broke; 2026-08-08 won the race by 1.2 s and looked correct. Moving the scheduled query to 23:30 UTC / 05:00 IST fixed it. If the rollup's start time moves, move that scheduled query too.

---

## 14. Other Expenses (`reports/other-expense.js` → `other_expenses`)

View: `reporting.v_other_expense_daily`. Monthly totals spread **evenly** over all days of their month (`month total ÷ days in month` — constant per day):

| Number | Source table | Column(s) |
|---|---|---|
| **Accounting** (`accounting`) | `expenses.complaincesAndAccounts` (month text like "April 26") | `Accounting` |
| **Legal** (`legal`) | same | `Legal` |
| **Office Rents** (`office_rent`) | `expenses.infra` | Gurgaon + Saharanpur rent |
| **Office Expenses** (`office_expenses`) | same | Gurgaon + Saharanpur expenses |
| **Tax Vendor** (`tax_vendor`) | `expenses.3rdPartyPayments` (by `Date_` month) | `Tax_Vendor` |
| **Total Other Expense** (`total_other_expense`) | — | sum of the five. |

Trademark column is always NULL → excluded. Months with unparseable text are dropped.

---

## 15. Users (`reports/users.js` → `users`)

| Number | Source | Logic |
|---|---|---|
| **Onboarded Users** (`onboarded_users`) | `businessDataset.drivers` via `v_users_daily` | `COUNT(*)` where `onboardedAt IS NOT NULL`, by `onboardedAt` IST day. |
| **Premium Users** (`premium_users`) | `businessDataset.DriverDailySnapshot` | the frozen midnight `premiumDrivers` count for the day (true per-day history — never drifts). Chart series key is `premium_users_daily`. |

---

## 16. Active Users (`reports/active-users.js` → `active_users`)

Source: **`businessDataset.DriverDailySnapshot`** — the only sanctioned per-day activity source (`drivers.lastAccess` is a moving max; the snapshot freezes windowed counts at midnight; `production.driverDailyStats` is retired).

| Number | Snapshot column | Meaning |
|---|---|---|
| **Daily Active Users** (`active_users_daily`) | `activeToday` | drivers whose lastAccess fell on that IST day |
| **Active Users (7 days)** (`active_users_7d`) | `activeUsers7d` | trailing-7-day window as of that midnight |
| **Active Users (30 days)** (`active_users_30d`) | `activeUsers30d` | trailing-30-day window |

⚠ Do not confuse with **Total App Users** (§24a) on the Product Report's KEY METRICS page: that is a distinct-`driverId` count from `production.driverAppScreenCountEvents` (screen events), while these are `lastAccess`-based snapshot counts. The two definitions differ and the numbers will not match.

---

## 17. Trips (`reports/trips.js` → `trips`)

View: `reporting.v_trips_daily` ← **`businessDataset.Trips`** (deduped by `tripId`; a trip belongs to the IST day of its **earliest** row) + **`businessDataset.TripsConfirmed`** (deduped by `tripId`, day of first confirmation).

| Number | Condition |
|---|---|
| **Trips Created** (`trips_created`) | `COUNT(DISTINCT tripId)` per day |
| **Connected Trips** (`connected_trips`) | max `Connected_Call_Count` > 0 |
| **Tried Trips** (`tried_trips`) | connected = 0 AND customer-triggered call count > 0 |
| **Missed Trips** (`missed_trips`) | connected = 0 AND triggered = 0 |
| **One-Way / Round Trips** (`one_way_trips` / `round_trips`) | earliest non-null `tripType` = 'one-way' / 'round-trip' (NULL type trips counted in Created but neither split) |
| **Trips Confirmed** (`trips_confirmed`) | distinct confirmed tripIds that day |
| **Lead Cost** (`lead_cost`) | MTD-averaged Google Ads (§12) ÷ Trips Created (0 if no trips) |
| **Trip Cost** (`trip_cost`) | MTD-averaged Google Ads ÷ Trips Confirmed (0 if none) |

**Check:** Connected + Tried + Missed = Created.

---

## 17b. Lead Model Analytics (`reports/lead-model.js` → `lead_model`)

The wasted-trip recovery engine: trips nobody called are converted into priced **leads**; drivers pay a fixed **₹5,000 advance deposit** for lead-panel access, and buying a lead unlocks the customer's real number.

⚠ **The panel went LIVE on 2026-08-11 at ~19:00 IST. Everything before that was test data.** `businessDataset.LeadPayments` and `LeadAdvanceDeposit` were **truncated to 0 rows** by the app team at 18:45 / 18:48 IST that day, and on **2026-08-12** the stored history they had produced was deleted from the reporting tables — 750 rows: the whole `lead_model` scope for report dates ≤ 2026-08-10 (302 metrics + 256 series daily, 12 + 84 weekly, 6 + 42 monthly) plus the four `lead_*` keys on `month_progress` / `year_progress` (48 rows). 2026-08-11 was then **recomputed** from the clean sources, so its prior-day deltas no longer measure against test figures. **So: no lead figure before 2026-08-11 exists any more, and none can be reconstructed** — the sources are empty. Do not read the 2026-08-05 → 08-10 zeros as a quiet launch; that history was deleted on purpose.

⚠ **Still uncleaned at source: `production.trips` lead flags.** 19 trips carry `leadAssigned = TRUE` from the test period (none has a `leadAssignedToAt`), spread over 2026-07-29 → 08-11, on days when `processType = 'lead'` is 0. They are **not** in the three truncated tables, so they still count: they inflate the funnel's *Sold* stage, and they push **Wasted-Trip Recovery % (MTD)** — `COUNTIF(leadAssigned) ÷ COUNTIF(processType='lead')` — above 100% (130.8% as of 2026-08-10, which is what makes the 2026-08-11 card read *17%, −87% vs prev day*). Until those flags are cleared in the app database, or the metric is gated to on/after 2026-08-11, that ratio is not trustworthy for August.

📄 **Split into its own report on 2026-08-11.** The business report used to carry all five blocks below across five pages (35–39); it now carries a **one-page summary** and links out. The full section moved to the **Lead Model Report** — the same treatment Suvidha and Product already had. See "Summary vs detail" at the end of this section for exactly what each one shows.

View: `reporting.v_lead_model_daily` ← **`businessDataset.LeadPayments`** (purchases), **`businessDataset.LeadAdvanceDeposit`** (panel deposits + refund requests), **`businessDataset.LeadAdvanceDepositPayment`** (refund ledger), **`production.trips`** (lead lifecycle fields). Day buckets are **event-time**: revenue on `paymentDetails_at`, sold on `leadAssignedToAt`, expired on `leadPriceValidUpto`, deposits on `createdAt` (all IST).

### Headline

| Number | Source | Condition / formula |
|---|---|---|
| **Lead Sales Revenue** (`lead_revenue`) | `LeadPayments` | `SUM(amount)` where `paymentDetails_status = TRUE`, per `paymentDetails_at` IST day |
| **Deposit Float Held** (`lead_deposit_float`) | `LeadAdvanceDeposit` | distinct `driverDetails_id` **as of the report date** — deposit paid on/before it, and the refund not yet *released* back — **× ₹5,000** (business constant `DEPOSIT_AMOUNT`, exported from `reports/lead-model.js`; the table's `amount` column carries test values and is NOT used). Prior value is a real recomputation as of the prior day, so `priorMetricValue()` is no longer used here. |
| **Active Depositors** (`lead_active_depositors`) | `LeadAdvanceDeposit` | the distinct-driver count behind the float |
| **Deposit Collected** (`lead_deposit_collected`) | `v_lead_model_daily` | `lead_new_deposits × ₹5,000` for the day — the **flow** counterpart of the float (money taken in), which is what the MTD/YTD pages sum |
| **Wasted-Trip Recovery % (MTD)** (`lead_recovery_pct`) | `production.trips` | `COUNTIF(leadAssigned = TRUE) ÷ COUNTIF(processType = 'lead')`, month-to-date, **trip-creation-day cohort**. Prior = same formula as of the prior day. |

### KEY METRICS / MTD / YTD "Leads" group

The `Leads` group in `COVER_KPIS` (`service/render.js`) puts four cards on the prev-day, month-to-date and year-to-date horizons: **Lead Sales Revenue**, **Deposit Collected**, **Deposit Float Held**, **Active Depositors**. The first two are flows and are summed over each window by `reports/month-progress.js` / `reports/year-progress.js`. The last two are **levels** — they are in render's `STOCK_KEYS`, which makes their MTD/YTD cards read *"current level"* instead of *"month-to-date"* / *"year-to-date"*, because a deposit **held** is not a monthly accumulation. "Current level" means **as of the report date**, and all three horizons therefore show the same figure.

⚠ **Collected vs Held — different kinds of number, and they are not meant to match.** *Deposit Collected* is a **FLOW**: money taken in on the report day (`lead_new_deposits` × ₹5,000), and it sums over a month. *Deposit Float Held* is a **LEVEL**: money currently sitting with cabswale that could still be refunded, and it does not sum. On 2026-08-12 collected was ₹15,000 (three drivers paid) while the float was ₹10,000, because one of those three — Joy Sarkar — requested and received a refund **16 minutes after depositing**, on the same day.

⚠ **Fixed 2026-08-13 — the float used to read the LIVE `active` flag with no date filter**, so a report for the 12th counted the two drivers who paid on the 13th and showed 4 depositors / ₹20,000 instead of 2 / ₹10,000. Re-rendering an old date kept giving different answers — the same live-table drift `CLAUDE.md` warns about for `production.drivers`. The state is now derived from the **dated** refund columns in all five places that report it (`reports/lead-model.js`, `weekly/`, `monthly/`, `month-progress.js`, `year-progress.js`), which share the exported `ACTIVE_DEPOSITORS_ASOF` query. A depositor counts while: `paymentDetails_status = TRUE`, `DATE(createdAt, IST) <= asOf`, and the refund has not been **released** by then — `refundRequestDetails_payment = 'completed'` at `COALESCE(refundRequestDetails_updatedAt, refundRequestDetails_at)`. A refund merely *requested* does **not** end the float: cabswale still holds the ₹5,000 until it is paid out. The predicate is `IFNULL(..., FALSE)`-guarded so a refund row with a NULL payment status cannot make it NULL and silently drop the depositor.

⚠ **The recovery-flow stages were on `CURRENT_DATE` too.** `flow_expired_*` / `flow_live_*` in `reports/lead-model.js` split on whether the customer had travelled, compared against `CURRENT_DATE('Asia/Kolkata')` — so a re-run of an old date moved the split. Both now compare against `@reportDate` (`<= @reportDate` expired, `> @reportDate` still sellable), which is exactly equivalent for a same-morning run and stable on re-runs.

**Who holds a deposit** (`lead_depositors` section, `metricKey = 'depositor'`): one row per active depositor as of the report date — label `"<name> · <driverId>"`, value ₹5,000, `insightText` = the day they paid, `priorValue` = display rank. This is the named audit trail behind the float card. **Emitted by the rollup but not currently drawn in any PDF.**

**Compact KPI page (`CFG.compactKpiPages`, 2026-08-11).** The three horizons normally get a page each. The Lead Model Report has exactly one KPI group, so that meant three whole pages carrying three near-identical rows of four cards. With `compactKpiPages: true` the three are stacked on **one** page instead: the group is named once, then each horizon gets its **own headline band** above its card row — a full-width filled bar in the group colour (white text, the same device as a section band), naming the horizon on the left and its period on the right:

| Band headline | Period (right of the bar) | Values from |
|---|---|---|
| `PREVIOUS DAY` | `Tuesday, 11 August 2026` | the daily `headline` rows |
| `THIS MONTH · MONTH-TO-DATE` | `August 2026` | `month_progress` |
| `THIS FINANCIAL YEAR · YEAR-TO-DATE` | `FY 2026–27` | `year_progress` |

Values, subtitles and `STOCK_KEYS` handling are unchanged — only the layout differs, and the bands are built from the same `month_progress` / `year_progress` lookups the per-page layout uses. The page heading's title becomes `Prev Day · Month · Year`, its subtitle reads *"as of &lt;report date&gt;"* (a bare date there was read as "the whole page is that day"), and the index row reads *"Key Metrics"* rather than *"Prev Day Metrics"*. Bands are emitted only for the horizons the report actually enables, so a config with `includeYearPage: false` gets two bands, not an empty third. Each band + card row is its own `unbreakable` block, so a headline can never be orphaned from the cards it names.

⚠ **The headline bar is load-bearing, not decoration.** The same four cards repeat three times on this page; the first cut of it labelled the horizons with a hairline rule and 8pt text, and all three rows were read as the prev-day one (2026-08-12 fix). Any restyling has to keep the horizon unmistakable at a glance.

⚠ **Opt-in on purpose.** It is only a saving for a report with one or two KPI groups. The business report puts several groups on each horizon page, so stacking three horizons there would overflow — `DEFAULT_CFG` keeps `compactKpiPages: false` and the per-page layout, and **only `LEAD_CFG` turns it on** (took the Lead Model Report from 11 pages to 9).

### Recovery flow (section `flow`; Sankey bands via `recoveryFlowChart()` in `service/charts.js`)

Stages are a **tree, not a chain**: `called` and `wasted` are the two branches of `created`; `sold` / `expired` / `priced` / `unpriced` all hang off `converted`. Each row therefore names its own parent, so every conversion % is a share of the stage it actually branches from rather than of whichever row precedes it.

All stages count **trips by their IST creation day** (`createdAtTimestamp`, falling back to `createdAt`), so each stage is a strict subset of its parent — unlike the trend series, which are event-time. Emitted as `flow_<stage>_<prev|week|month>`, with `priorValue` = rank, `insightText` = caption, and `unit` = `trips|<parent>`.

| Stage | Parent | Condition |
|---|---|---|
| Trips created | — | all rows of `production.trips` |
| Called (number exchange) | created | `IFNULL(numberExchangedCount, 0) > 0` |
| Wasted (uncalled) | created | `IFNULL(numberExchangedCount, 0) = 0` |
| Converted to leads | wasted | `processType = 'lead'` |
| Priced & listed | converted | `processType = 'lead' AND leadPrice IS NOT NULL` |
| Not yet priced | converted | `processType = 'lead' AND leadPrice IS NULL` |
| Sold (number unlocked) | converted | **payment-backed**: the trip has a successful `LeadPayments` row (`paymentDetails_status = TRUE`, joined on `tripDetails_tripId`). **Changed 2026-08-21** — it used to read `leadAssigned = TRUE`, which was TRUE on 22 trips with no payment (233 assigned vs 211 paid, ₹1,196 of lead value), overstating sales ~10% and never tying to `lead_revenue`. `expired` and `live` use `NOT leadPaid` for the same reason, so sold + expired + live still equals converted exactly. |
| Expired unsold (lost twice) | converted | `processType = 'lead'`, not assigned, `DATE(startDate) < CURRENT_DATE` — the customer has already travelled |
| Still sellable (trip ahead) | converted | `processType = 'lead'`, not assigned, `DATE(startDate) >= CURRENT_DATE` (or no startDate) |

**A lead expires on the customer's TRAVEL DATE, not when `leadPriceValidUpto` lapses.** Once the trip has gone, nobody will ever buy that lead whatever the price validity said. Two consequences worth knowing: Sold + Expired + Still-sellable now equals Converted **exactly** (verified 1 + 86 + 227 = 314 for 2026-08-06), and past days are **stable** — `startDate` never moves, unlike the old rule which re-evaluated `leadPriceValidUpto` against `CURRENT_TIMESTAMP()` on every run and so kept rewriting history. Priced & listed / Not yet priced are a *separate* cut of the same leads (does it carry a price yet), not a third outcome.

**Reading the diagram.** It draws the **previous day** only (the stage table beneath it carries the week and month columns, and its SHARE column is quoted on the same prev-day window so the two can never disagree). The right-hand stack always fills the Wasted band exactly, so it shows four mutually-exclusive fates of a wasted trip: *Sold*, *Expired unsold*, *Still open*, *Never listed* (= `wasted − converted`). **"Still open" is computed inside the chart** as `converted − sold − expired`, which under the travel-date expiry rule is exactly the table's **Still sellable** row. Any non-zero band is floored at 2.6pt so a 3-trip stage stays visible beside a 3,000-trip one — the printed counts are authoritative, not the band widths.

**Labelling a hairline band (2026-08-12).** A band gets its label *inside* itself only when it is ≥11pt tall. Anything thinner is named by a **callout**: the label, in the band's own colour, printed in the free right-hand space of the roomiest band below it, with an L-shaped leader line running back up to the hairline it counts. `Sold` is the one exemption — its caption already sits in the white channel immediately above the stack, touching its own band. Before this, a thin `Expired unsold` band was captioned at the **foot of the chart**, several bands away from the coral hairline it described, so the 12 expired leads read as an unlabelled red line and the caption read as a footnote about nothing. The foot caption survives only as a fallback for when no band below has room for a callout.

⚠ The funnel's Expired and the Marketplace-Health chart's Expired are **different numbers on purpose**: the funnel is a creation-day cohort (of the trips created on the 6th, 86 have since expired), while the chart is a travel-date count (106 leads were due to travel on the 6th and went unsold). Both are correct on their own basis.

⚠ The flow reads `production.trips`, NOT `businessDataset.Trips` (§17) — the lead fields only exist there, so "Trips created" here can differ slightly from §17's `trips_created`.

### Adoption / refund stats (section `breakdown`)

| Number | Formula |
|---|---|
| **Activated ≤7 Days** (`lead_activated_7d_pct`) | depositors whose **first** successful `LeadPayments` purchase came within 7 days of their earliest paid deposit ÷ all paid depositors |
| **Repeat Purchase Rate** (`lead_repeat_rate`) | buyers with ≥2 successful purchases ÷ buyers with ≥1 (all-time) |
| **Refund Requests (MTD)** (`lead_refund_requests_mtd`) | `LeadAdvanceDeposit.refundRequestDetails_refundRequestId IS NOT NULL`, by `refundRequestDetails_at` MTD |
| **Deposit Refunded (MTD)** (`lead_refund_released_mtd`) | `SUM(refundMetaData_amountReleased)` from `LeadAdvanceDepositPayment` `status = 'refunded'`, by `updatedAt` MTD |
| **Refund Rate** (`lead_refund_rate`) | distinct refund-requesting depositors ÷ all paid depositors (all-time) |

### Trend series — three grains, one set of seriesKeys

Six series, emitted at **all three grains under the same `seriesKey`** so the merged report's
day/week/month chart blocks line up without any renderer special-casing:

| seriesKey | What it is |
|---|---|
| `lead_revenue` | successful `LeadPayments.amount`, by payment day (also registered in `forecast.js`) |
| `lead_new_deposits` | paid deposits by `createdAt` day — deliberately **not** filtered on `active`, which flips on refund and would rewrite history |
| `lead_avg_leads_per_buyer` | purchases ÷ distinct paying drivers **in that period** (never a sum of daily ratios) |
| `leads_sold` | leads bought, by **payment day** (`lead_purchases`) — switched off `leadAssignedToAt` on 2026-08-21 so every sold number in the report is money-backed |
| `leads_sold_total` | same figure, emitted as its own key for the **Overall Leads Sold** section and the prev-day / MTD / YTD KPI card |
| `leads_expired` | unsold leads counted on the customer's **travel date** (`DATE(startDate)`), once that date has passed. One bucket therefore mixes leads listed on several earlier days — 2026-08-06 holds 106 leads: 86 listed that day plus 20 listed on the 5th. ⚠ Different date basis from `leads_sold`, so their sum is not a population. |
| `lead_refund_requests` | deposit refund requests, by `refundRequestDetails_at` day |

| Grain | Module | View |
|---|---|---|
| daily (7 days) | `reports/lead-model.js` | `v_lead_model_daily` |
| weekly (7 ISO weeks) | `reports/weekly/lead-model.js` (in `run-weekly.js`) | `v_lead_model_weekly` |
| monthly (7 months) | `reports/monthly/lead-model.js` (in `run-monthly.js`) | `v_lead_model_monthly` |

⚠ The weekly/monthly views are built **from the source tables, not by summing the daily view**: `lead_paying_drivers` is a DISTINCT count, and adding seven daily distinct counts double-counts a driver who bought on more than one day.

⚠ The weekly and monthly charts only fill in once a **complete** period has elapsed since the panel opened on **2026-08-05**. The first complete week is the one ending 2026-08-09 and the first complete month is August 2026 — until then those charts are legitimately flat zero while the daily chart shows real numbers.

### Tables & lists (30-day windows)

- **Top Lead Buyers** (`lead_buyers`, top 10 by spend): status ladder — At risk: nothing in 14+ days · Power buyer: ≥8 leads and bought within 7 days · Repeat: ≥2 leads within 14 days (Slowing if quiet 7+) · New: single purchase.
- **Refund reasons** (`lead_refund_reasons`): driver-entered `refundRequestDetails_reason` (the payment ledger's `refundReason` is a system string carrying only the driver id — not used).

### Chart types

Every trend is a line except **Marketplace Health**, which is a **100% stacked** bar (`stackedBarChart` with `percent: true`): every bar is full height and split into Sold (gold, bottom) and Expired unsold (coral), so the mix stays comparable across periods of very different size. Normalising hides volume, so the period's **raw total is printed above each bar**; without it a bar that is 100% expired out of 1 lead would look identical to one out of 500. A period with no data draws nothing rather than an empty full-height bar, and a segment is only labelled with its share when it is at least 12% (a 1% sliver has no room). The recovery flow is the Sankey band diagram (`recoveryFlowChart`).

### Summary vs detail — the 2026-08-11 split

The rollup is **unchanged**: `reports/lead-model.js` still emits every row documented above, on every `report:run`. Only the *rendering* is scoped, by a single `CFG.leadModelFull` flag in `service/render.js`.

| | Business report (`MERGED_CFG`, and the plain daily) | Lead Model Report (`LEAD_CFG`) |
|---|---|---|
| Renderer | `leadModelSummarySection()` | `leadModelSection()` |
| `leadModelFull` | `false` (the `DEFAULT_CFG` value) | `true` — the only report that sets it |
| Size | **1 page** | **9 pages**, all five blocks |
| Shows | 4 KPI cards · recovery-funnel Sankey (prev day) · one-line verdict · link out | everything in §17b |

**The summary's four KPI cards, in render order:** Deposit Collected → Wasted-Trip Recovery % (MTD) → Deposit Float Held (with the active-depositor count as its sub-line) → Lead Sales Revenue. All four are the same `headline` rows documented above — the summary re-reads them, it does not recompute anything, so a number can never differ between the two reports.

**Not in the summary:** the 9-stage funnel table, the revenue and advance-deposit trend charts, driver adoption and the top-buyer table, marketplace health, and the refund watch. The one-line verdict under the diagram quotes each share against the stage it branches from (wasted÷created, converted÷wasted, sold÷converted), matching the diagram exactly.

**Distribution.** `LEAD_CFG` renders `out/lead-report-<date>.pdf` (`npm run report:lead:pdf`, or `MERGED`/`PRODUCT`-style `LEAD=true`). `function.js` renders and uploads it nightly to its own rolling Drive folder — `REPORT_KINDS.lead` in `service/drive.js`, folder `16AJuNC7URm5lvJUEY-ocTlEpDGHis7A3`, overridable with `DRIVE_LEAD_FOLDER_ID` — pruned to the newest 7 like the other two. The business report's closing page carries a third **"Lead Model Detailed Report"** button (its own row, so three buttons never overflow the width) resolving to `lead-report-latest.pdf`, and the summary block links to the same URL. Both degrade to unlinked text if the folder id is blanked, and the closing-page sentence names only the reports that actually have a button.

Because the detail report is a **filter** over the same section code rather than a fork, summary and detail cannot drift apart — the only thing that changes between them is which of the two functions runs.

### Removed from the report on 2026-08-07

Revenue per Paying Driver (`lead_arpu`), Lead Revenue by Trip Type (`lead_rev_one_way` / `lead_rev_round_trip`), Median Hours to Sell (`lead_hours_to_sell`), the Price Realization by Corridor table, and the "Act on this week" recommendations (`lead_actions`). Everything behind them was removed too — the series, the view columns (`lead_rev_*`, `median_hours_to_sell`), the whole per-corridor query, and the `idle_7d` count — so the rollup emits exactly what the report renders and nothing else.

---

## 18. Routes (`reports/routes.js` → `routes`)

Top-25 leaderboards for the day; label = route, value = count, `priorValue` = rank, `pctDelta` = **% share of the day's total**.

| Block | Source | Logic |
|---|---|---|
| **Customer routes** (`customer_route_1..25`) | `businessDataset.Trips` via `v_customer_routes_daily` | `COUNT(*)` per `LOWER(TRIM(pickup))-LOWER(TRIM(drop))` per `createdAt` day; needs both cities non-NULL; **no tripId dedup**. |
| **Driver routes** (`driver_route_1..25`) | `businessDataset.DriverRoutesCurrent` via `v_driver_routes` | `COUNT(DISTINCT driverId)` per route, day = **`lastUpdatedAt`** (a route counts only on the day it was last touched — current-state table, historical days drift). |

---

## 19. Payment (Plan) Distribution (`reports/payment-distribution.js` → `payment_distribution`)

Source: `businessDataset.Payments WHERE category='subscription'` via `v_payment_distribution_daily`. Plans classified by **exact payment amount** (anything else counts in no bucket):

| Plan | Amount(s) |
|---|---|
| 1 Month (`1_month_plan`) | ₹549 |
| 3 Month (`3_month_plan`) | ₹749 or ₹999 |
| 6 Month (`6_month_plan`) | ₹1299 |
| Yearly (`yearly_plan`) | ₹2099 |

Two windows: **current month-to-date** and **financial-year-to-date** (FY starts 1 April). Counts of payments, no % changes.

---

## 20. State-wise Payment Distribution (`reports/state-wise-payment-distribution.js` → `state_wise_payment_distribution`)

State = the text **after the first comma** of `businessDataset.drivers.city` (rows with empty city dropped). Window = financial-year-to-date, ⚠ anchored to **CURRENT_DATE at run time**, not `REPORT_DATE`.

| Column | Source | Logic |
|---|---|---|
| `count_plans` | `businessDataset.Payments` `category='subscription'` | payment rows per state, FYTD |
| `count_suvidha` | `businessDataset.Wallet` `category='suvidha'` (ALL rows, credits included) + `businessDataset.Payments` `category='suvidha'` | transaction rows per state (no dedup) |
| `count_booking` | `businessDataset.Wallet` `category='booking' AND type='debit'` | debit rows per state |

One state = 3 metric rows; label carries the state name.

---

## 21. Guaranteed Trips (`reports/guaranteed-trips.js` → `guaranteed_trips`)

Source: **`businessDataset.guaranteedTrips`**, always `isTest IS NOT TRUE`, bucketed by `createdAt` IST day. `priorValue` = display rank; no % changes.

**Trips data (bookings created on the report day, split by start date):**

| Number | Condition |
|---|---|
| Total Trip Created | `COUNT(*)` |
| Today Trips | `startDate` day = created day |
| Tomorrow Trips | `startDate` = created day + 1 |
| Future Trips | `startDate` > created day + 1 |

**Bookings bifurcation** — 8 statuses × 3 windows (`_prev` = report day; `_week` = full Mon–Sun week; `_month` = full calendar month; statuses are the row's **current** status, attributed to creation day). `COUNT(DISTINCT tripId)` per: Bookings (all), Pending, Paid, Driver Assigned (⚠ prev-day view also counts `driverAssigningManually`; week/month count only `driverAssigned`), Trip Locked (`tripLocked`), Trip Started (`started`), Trip Completed (`completed`), Cancelled (`cancelled`,`cancelledByDriver`,`cancelledByCustomer`).

---

## 22. Club Analytics (`reports/club-analytics.js` → `club_analytics`)

Source: **`businessDataset.ClubRequests`** by `createdAt` day. Member/non-member split (`partnerDetails_isMember`), status funnel (paymentInitiated → pending → started → completed; cancelled+refunded together), 12h/24h plan split (paid, non-cancelled only), each over prev-day / full week / full month; plus check-in distribution (today / tomorrow / future by `checkInDate`, cancelled excluded). Full detail: `SUVIDHA_LOGIC.md` §8.

---

## 23. Guaranteed Booking Routes (`reports/guaranteed-booking-routes.js` → `guaranteed_booking_routes`)

Source: `businessDataset.guaranteedTrips` via `v_guaranteed_booking_routes_combined`, grouped by `routeId`. Counts bookings excluding `cancelledByCustomer`/`cancelledByDriver` (plain `cancelled` **is** counted; **no isTest filter**). Windows: prev day / this week (Mon-start) / this month — ⚠ all anchored to **CURRENT_DATE at run time**, not `REPORT_DATE`. Top 25 by month count + an "Others" rollup row.

---

## 23b. Challan Drop-off Funnel (`reports/challan-funnel.js` → `challan_funnel`; PDF title "Challan Drop-off Funnel")

📄 **Product Report only** (removed from the business report 2026-08-03 — it is product analytics, not a business number). Same for §23c and §23d; see "Shared funnel renderer" below for how the scoping works.

**One continuous funnel** — the app steps and the payment stages in a single ranked list (section `funnel`, ranks 1–10) drawn as one chart on one shared scale. Two sources feed it, and the measurement unit changes partway down; that change is labelled on every bar rather than hidden.

| Rank | Step label | Unit | Source / condition |
|---|---|---|---|
| 1 | Challan feature opened | `drivers` | `driverAppScreenCountEvents`, `screenName = 'challanNew'` |
| 2 | Vehicle number checked | `drivers` | `driverAppScreenCountEvents`, `screenName = 'challan_new_check_challan_submitted'` |
| 3 | Settlement amount status shown | `drivers` | `driverAppScreenCountEvents`, `screenName = 'challan_settlement_amount_status'` — the lookup returned (amount found or not found) |
| 4 | Hit an error window | `leak` | `driverAppScreenCountEvents`, `screenName = 'challan_error_window'` — red callout, no bar |
| 5 | Contacted support from challan | `exit` | `driverAppScreenCountEvents`, `screenName = 'challan_customer_support'` — amber callout, no bar |
| 6 | Pay Now tapped (payment initiated) | `challans` | `SubChallanRequests`, `TRUE` — i.e. `COUNT(*)` |
| 7 | Payment received (pending) | `challans` | `st != 'paymentinitiated'` |
| 8 | Processing | `challans` | `st NOT IN ('paymentinitiated','pending')` |
| 9 | Completed | `challans` | `st = 'completed'` |
| 10 | Cancelled / refunded / expired | `leak` | `st IN ('cancelled','refunded','expired')` — terminal, red callout, no bar |

`st` = `LOWER(subStatus)`. Sources: **`production.driverAppScreenCountEvents`** (ranks 1–5) and **`businessDataset.SubChallanRequests`** (ranks 6–10).

⚠ **Ranks 3–5 went live 2026-08-11** and had fired **zero** events in `driverAppScreenCountEvents` before that date (verified all-time). They read 0 until the app build carrying them reaches drivers; the steps are wired now so the funnel fills in on its own as the events land. Ranks 4 and 5 are **not stages anyone passes through** — an error window and a way out to support — so they carry the callout kinds and get no bar and no retention percentage.

### Why the unit changes, and what happens at the seam

A driver can have one challan completed and another refunded, so per driver the payment stages **overlap** (30 completed + 14 leaked across only 41 distinct drivers) and distinct drivers stops being a funnel. A sub-challan has exactly one `subStatus`, so it is the honest unit from rank 6 on.

Nothing carries a driver-unit count across the seam. Rank 6 therefore prints **no retention percentage** — `125 challans / 3,600 drivers` is not a ratio — and shows *"unit changes to challans — not comparable to the step above"* instead. Retention percentages are only emitted between two steps that share a unit. (A `bridge` row, "Drivers who paid" = `COUNT(DISTINCT partnerDetails_id)`, previously sat at the seam and supplied that numerator; it was removed on request 2026-08-03. The renderer still filters `unit = 'bridge'` out, so re-rendering a date rolled up before then does not resurrect it.)

### Payment stages are cumulative reached-counts

The lifecycle is **strictly sequential**:

> payment initiated → pending → processing → completed / cancelled / expired / refunded

`subStatus` stores only where a row is **now**, so each stage counts every row that has *reached* it: a row sitting at `completed` necessarily passed through processing, pending and paymentInitiated, and is counted at each. Hence `processing` = challans currently processing **plus** every one that has moved past it. The clauses are written as NOT-IN of the **earlier** states rather than equality on the current one — that is what makes them cumulative.

**"Pay Now tapped" (rank 6) is a stage, not a gap.** Tapping Pay Now fires no screen event — it triggers the backend, which stamps `paymentInitiated`. A sub-challan row exists *only because* that happened, so every row counts and the stage total is simply `COUNT(*)`. The value `paymentinitiated` is still matched explicitly in ranks 7–9, so a row caught still sitting at it is excluded from stages it has not yet reached.

**Arithmetic that must hold:** completed + leak + still-in-flight = payment initiated. On 2026-07-30 (MTD): 77 + 34 + 14 = 125. ✔

### Callouts (renderer-computed, nothing stored)

- **Drop-off** (red) — emitted for `drivers` steps only, where a fall is a genuine like-for-like exit.
- **Still in progress** (amber) — for the payment stages a fall between steps is *not* a loss; the challans are still queued. Current occupancy is the difference between consecutive cumulative stages: `awaiting processing = pending − processing`, `processing now = processing − completed − leak`, `in flight = initiated − completed − leak`. The `leak` in that arithmetic is specifically the one **below the last `challans` bar** (rank 10) — the driver-unit error row at rank 4 is a different population and must never enter the sum.
- **Hit an error window** (red, rank 4) / **Contacted support** (amber, rank 5) — stored rows, drawn where they sit in the journey.
- **Cancelled / refunded / expired** (red, rank 10) — the terminal outcome row.

### Windows, keys, conventions

Prev day / **week-to-date** (Mon → report day) / **month-to-date**, the same windows as Feature Engagement. Distinct-driver counts are computed **per window**, never summed from daily counts (a driver active on several days must count once).

Metric keys are the same on every step — `prev_day_drivers` / `this_week_drivers` / `this_month_drivers` — with `metricLabel` = step label, `priorValue` = **funnel position 1–10**, `insightText` = the caption printed under the step, and `unit` doing double duty as row-kind **and** unit word: `drivers` / `challans` (a bar), `leak` (red failure callout), `exit` (amber diversion callout). Steps are emitted even at zero so the funnel keeps its shape on a quiet day — and, while ranks 3–5 roll out, a zero row is itself the finding. (The `_drivers` key name is historical — from rank 6 on it carries sub-challans.)

A raw-event count (`COUNT(*)` of screen hits, always ≥ drivers because of retries) was emitted for the app steps as `prev_day_events` / `this_week_events` / `this_month_events` and shown as an "EVENTS (MONTH)" table column. Both the column and the three keys were **removed on 2026-08-03**; the funnel is distinct-driver / sub-challan counts only.

Bars share **one scale**, anchored on rank 1. The payment stages are ~3% of it, so their bars are a few points wide and the count prints beside the bar instead of inside it (below 46pt). That smallness is the finding, not a rendering defect. Retention (one decimal below 10%) and all bar geometry are computed in the renderer.

### Caveats

⚠ **Observed `subStatus` values** are `completed`, `refunded`, `processing`, `cancelled`, `pending` (verified by dumping every column of all 125 rows). `paymentinitiated` and `expired` are handled in the clauses above but have not appeared in the data — rows are visible from `pending` onward and the sync is a nightly snapshot of current state, so a status lasting seconds would essentially never be captured. This does **not** affect rank 6, whose count is `COUNT(*)` and therefore complete regardless.

⚠ **`statusUpdateHistory` is unusable** — it arrives with `beforeStatus` and `afterStatus` NULL on all 173 entries (only `at` is populated), which looks like a sync field-mapping bug. It is not needed for the stage counts above (sequence + current status is sufficient), but fixing it would give true per-row transition timestamps and let the funnel report time-in-stage.

⚠ **Cutover:** `challanNew` replaced `challanSuvidhaNew` between **2026-07-13 and 2026-07-15**, and the first sub-challan row is **2026-07-09**. Windows reaching before those dates under-report the funnel — the traffic was still on the old screen (`challanSuvidhaNew` + `challan_suvidha_new_check_challan_submitted`, which this report does **not** count) and the old request table (`production.challanRequests`, which stopped receiving rows on 2026-07-17 and whose `docId` matches **zero** `SubChallanRequests.requestId`).

`partnerDetails_id` on `SubChallanRequests` **is** the driverId (119 of 125 rows join `production.drivers.driverId`; 39 of the 41 payer drivers also have `challanNew` events). See `SUVIDHA_LOGIC.md` §7 (Challan Analytics) for the money-side view of the same table.

⚠ **No Request Lifecycle block — deliberately.** Border tax and state tax gained one on 2026-08-13 (§23c-ii, §23d-ii); challan did **not**, because it has no live production request table to read. Re-verified 2026-08-13: **`production.challanRequests` and `challanRequestsRaw` both end at 2026-07-17** (46,635 / 74,495 rows, first 2026-02-24) and `businessDataset.SuvidhaChallanRequests` ends 2026-07-16. The live table is **`businessDataset.SubChallanRequests`** (2026-07-09 → present, 213 rows), which carries **no `status` column at all** — its state lives in `challanWalaStatus`, `subStatus`, `aiAgentStatus_status` / `aiAgentWorkStatus`, a different vocabulary belonging to the challanWala + AI-agent pipeline that replaced the old flow.

Building the block on `challanRequests` anyway would draw a funnel that flatlines to zero after 2026-07-17 — worse than no block. The intended stage ladder is known and recorded for when the mapping is done: **`paymentInitiated` (money not received) → `amountAdded` (money received, challan still to be filed) → `pending` → `completed` / `refunded` / `expired`**. Note that ladder makes `paymentInitiated` a *pre-payment* state, so a challan lifecycle block should count "created" from `amountAdded` onward, unlike §23c-ii where rank 1 is every row. Blocked on mapping `SubChallanRequests`' status fields onto it.

---

## 23c. Border Tax Drop-off Funnel (`reports/border-tax-funnel.js` → `border_tax_funnel`)

**One continuous funnel** covering the end-to-end process. Ranks 1–14 are app screens in **distinct drivers**; ranks 15+ are the request tail in **requests** (§23c-ii). There is exactly one unit seam, at rank 15, and it is stated where it happens.

The module was re-instrumented on **2026-08-11**, taking the funnel from 4 rows to 16. **Re-ordered 2026-08-13** to the sequence the app actually runs, and the two `businessDataset` request steps were replaced by the production tail.

| Rank | Step label | Unit | Source / condition |
|---|---|---|---|
| 1 | Border tax opened | `drivers` | `driverAppScreenCountEvents`, `screenName = 'borderTaxNew'` |
| 2 | Border tax screen not available | `leak` | `screenName = 'border_tax_screen_not_available'` — blocked before the journey started |
| 3 | Pay-with-Rahi instructions shown | `drivers` | `screenName = 'border_tax_pay_with_rahi_app'` — shown right after the module opens |
| 4 | Membership gate shown | `drivers` | `screenName = 'border_tax_membership_needed'` — **modal on the pay tap**, `compare_rank = 1`, `no_dropoff` |
| 5 | Asked to add wallet money | `drivers` | `screenName = 'border_tax_add_amount_in_wallet'` — **modal, insufficient balance**, `compare_rank = 1`, `no_dropoff` |
| 6 | Payment screen reached | `drivers` | `screenName = 'parentPaymentStatus'` — every formality done, `compare_rank = 1` |
| 7 | Waiting for the amount | `drivers` | `screenName = 'border_tax_waiting_for_amount'` |
| 8 | Payment screenshots submitted | `drivers` | `screenName = 'border_tax_screenshots_submitted'` — **verification** when payment cannot be confirmed |
| 9 | Payment failed | `leak` | `screenName = 'border_tax_payment_failed'` |
| 10 | Payment not received | `leak` | `screenName = 'border_tax_payment_not_received'` |
| 11 | Payment window expired | `leak` | `screenName = 'border_tax_payment_expired'` |
| 12 | Receipt not available | `leak` | `screenName = 'border_tax_receipt_not_available'` |
| 13 | Contacted support from border tax | `exit` | `screenName = 'border_tax_contact_support'` |
| 14 | Auto request raised | `exit` | `screenName = 'border_tax_auto_request'` |
| 15+ | **Request tail** | `requests` | **§23c-ii** — `production.borderTaxRequests` |

**What changed in the order and why.** The Rahi instructions are shown *immediately after the module opens*, so they moved from rank 6 to rank 3. The membership gate and the wallet top-up are **modals raised when the driver taps pay**, so they follow the instructions rather than preceding the payment screen. The payment screen is reached once every formality is done. The screenshot request is a **verification step** used when a payment cannot be confirmed — it belongs right after "waiting for the amount", not at the end of the journey (it was rank 11, implying it was the last thing a driver does).

Every step now comes from **`production.driverAppScreenCountEvents`**; `STEPS` is one ordered array so rank order is array order.

MTD 2026-08-10 (before the new screens went live): 5,657 → 2,207 (39% of opens) → 1,514 (69%) → 1,479 (98%).

⚠ **TWELVE SCREENS WENT LIVE 2026-08-11** — every row above except ranks 1, 5, 12 and 13. All twelve had fired **zero** events in `driverAppScreenCountEvents` before that date (verified all-time), so they read 0 or near-0 until the app build reaches drivers, and any window reaching back past the rollout under-reports them. Read the shape, not the rate, until then.

**Conditional steps (ranks 3, 4).** The membership gate and the wallet top-up prompt are shown **only to the drivers who need them** — a member with a funded wallet never sees either — so they are not links in the chain. Each emits `compare_rank = 1` (a share of module opens, not of the row above) and `no_dropoff = 1` (the renderer must not call the gap below them a drop-off). Rank 5 also carries `compare_rank = 1` for the same reason: the payment screen is not a share of the wallet prompt.

**Scope = the `borderTaxNew` module only.** A legacy `borderTax` screen also exists (~1,595 drivers/month) and is **excluded** — a different module with a different flow, so merging them yields a drop-off nobody can act on. The **older** `border_tax_*` custom events (`border_tax_pay_tapped` 406 drivers, `border_tax_upi_payment_selected` 200, `border_tax_wallet_payment_selected` 123, `border_tax_otp_submitted` 2) are **also excluded**: they fire from both modules in equal measure (193 of the 406 `pay_tapped` drivers saw `borderTaxNew`, and exactly 193 saw the legacy screen), so they are a clean subset of neither. The twelve screens added on 2026-08-11 are new-module only and do not have that problem.

⚠ **`businessDataset.SuvidhaBorderTax` is no longer read by this funnel.** It has **no status column** — only `completedAt` — because it holds only the completed requests (see the ⚠ box at the top of SUVIDHA_LOGIC.md). Its old ranks 12–13 were therefore **mislabelled**: reconciled 2026-08-13 for MTD, its **2,614 rows from 1,699 drivers are exactly production's completed count and its distinct completing drivers**. "Request created 1,699" was really *drivers who already had a completed request*, and "Request completed 1,660" was *those whose completed row also carries a `completedAt` timestamp* — the 39-row gap between the two ranks was a missing-timestamp artefact, not a drop-off. No cancellation could ever appear in either. Replaced by the production tail in §23c-ii.

### 23c-ii. Request tail (`reports/request-lifecycle.js`) — ranks 15+, in **requests**

Added **2026-08-13**. Not a separate block: these stages are appended to the **same** `funnel` section, continuing its rank order, so one page carries the end-to-end journey — module opened → paid → request raised → completed / cancelled / expired / pending. Source is **`production.borderTaxRequests`**, the only place the failure side exists.

**Stage order set by the business 2026-08-13**, as a lifecycle ladder: *created → early failures → money in → being worked → completed → failed*.

| Rank | Stage | Unit | Condition on `ns` |
|---|---|---|---|
| 15 | Request created | `requests` | `TRUE` — the real denominator |
| 16 | Amount missing | `requests` | `ns = 'amountmissing'` |
| 17 | Request failed | `requests` | `ns = 'failed'` |
| 18 | Amount added — awaiting fulfilment | `requests` | `ns LIKE 'amountadded%'` |
| 19 | Pending | `requests` | `ns = 'pending'` |
| 20 | Completed | `requests` | `ns = 'completed'` |
| 21 | **Cancelled + refunded + expired** | `requests` | `ns IN ('cancelled','refunded','expired')` |
| 22 | of which cancelled | `leak` | `ns = 'cancelled'` |
| 23 | of which refunded | `leak` | `ns = 'refunded'` |
| 24 | of which expired | `leak` | `ns = 'expired'` |

`ns` = `IFNULL(LOWER(TRIM(status)), '(none)')`. Every bar carries `compare_rank = 15`, so its percentage is a share of **created**, never of the row above: the outcomes are siblings, not a chain. Ranks 22–24 are `leak` callouts, not bars, so the failures are not double-counted against the combined stage they belong to.

**Cancelled, refunded and expired are ONE stage** — per the business they are the same outcome under three labels: the driver did not get the service and the money went back. The three sub-counts stay visible beneath it.

⚠ **Border tax is DELIBERATELY NOT EXHAUSTIVE.** `paymentInitiated` and `other` were dropped at the business's request, so its outcome stages do **not** add back to Request created. The residual was **1 request** in August 2026 (a lone `paymentInitiated` row) — if that status starts firing again for border tax, the gap grows silently. State tax keeps both stages and still reconciles exactly (1,206 = 1,206).

**Stage lists are per-service** (`STAGE_ORDERS` in `reports/request-lifecycle.js`, selected by the `order` argument to `buildLifecycle`). The two tax services do not share a status vocabulary, so one shared list would either hide a service's biggest bucket or fill the other's funnel with permanent zeroes.

**Rank 15 names both units.** Its caption carries the driver count — *"month to date, 2,514 drivers raised 4,882 requests — 1.94 each"* — because this is where the funnel changes unit. `funnelSection` prints *"unit changes to requests — not comparable to the step above"* at the seam and suppresses drop-off callouts across it (drop-offs fire only for `kind === 'drivers'`).

**Why cancelled and refunded are one stage.** A cancelled request is refunded automatically — two labels, one outcome. Splitting them misleads: over the 30 days to 2026-08-13 the **`refunded`** rows carry the cancellation evidence (2,608 of 3,239 have `cancelledDetailsCancelledAt`, 2,263 a reason) while the **`cancelled`** rows are nearly empty of it (92 timestamps, 6 reasons).

MTD 2026-08-12: **4,882 created → 2,614 completed (54%)**, 2,266 cancelled+refunded (889 + 1,377), 1 pending, 1 payment-initiated.

⚠ **Rank 25 is "Request failed", not "Payment failed".** `funnelSection` groups steps by `metricLabel`, and the border tax app funnel already has a `Payment failed` leak at rank 9. The duplicate label silently merged the two rows into one and dropped a rank — caught on the first render. **Any new stage label must be unique within its section.**

⚠ **Status is normalised**, with prefix matches for the `amountAdded*` and `paymentInitiated*` families — production carries whitespace/spelling variants of one state (challan alone has `amountAdded`, `amountAdded ` and `amountAddedByAgent`), and state tax fires `paymentInitiatedExtra` more than any other status. A status this file has never seen lands in **Other** rather than vanishing.

⚠ **Dedup is mandatory.** `ROW_NUMBER() OVER (PARTITION BY docId ORDER BY updatedAt DESC) = 1` — the curated table is not perfectly unique (28,838 rows / 28,837 docIds over 90 days). The sibling **`*Raw` tables are append-only change logs at ~3 rows per request and must never be counted.**

⚠ **The prev-day column is immature.** Stages bucket by request **creation** day, so a request raised yesterday and finished today still counts as pending for yesterday; the prev-day completion rate always understates. Bars are drawn from the **month** window for that reason.

⚠ **`parentPaymentStatus` is still one route.** QR shown / waiting / receipt all render **inside** it, so rank 5 remains a single counter for the whole payment screen. Ranks 6–11 sit *alongside* it as the individually instrumented moments of that flow, they are not a decomposition of it — a driver can appear in rank 5 and in several of ranks 6–11.

⚠ **Not a strict subset chain.** 363 of the 3,483 requesters (10%) have no `borderTaxNew` event in the window — deep link, or the legacy module. Counts still fall monotonically, so the funnel holds, but rank 12 is not a literal subset of rank 1.

---

## 23d. State Tax Drop-off Funnel (`reports/state-tax-funnel.js` → `state_tax_funnel`)

Same contract as §23c — app screens in **distinct drivers**, then the request tail in **requests**. **Re-sourced 2026-08-13**: the two `businessDataset` request steps were removed and the production tail appended, so the screen steps renumber 1–5 and the tail starts at rank 6. The screen order is unchanged — only border tax's order was corrected.

| Rank | Step label | Unit | Source / condition |
|---|---|---|---|
| 1 | State tax opened | `drivers` | `driverAppScreenCountEvents`, `screenName = 'stateTax'` |
| 2 | Payment method tapped | `drivers` | `screenName IN ('state_tax_upi_payment_tapped','state_tax_wallet_payment_tapped')` — counted **once** per driver across both |
| 3 | Cancelled / refunded | `leak` | `screenName IN ('state_tax_cancel_confirmed','state_tax_refund_confirmed')` — terminal, red callout, no bar |
| 4 | Tapped Rahi Support | `exit` | `screenName = 'state_tax_rahi_support'` — amber callout, no bar |
| 5 | Support request generated | `exit` | `screenName = 'state_tax_support_request_generated'` — amber callout, no bar |
| 6+ | **Request tail** | `requests` | **§23d-ii** — `production.stateTaxRequests` |

MTD 2026-08-12: 3,608 opened → 197 tapped a payment method (5.5%) → 1,206 requests created → 74 completed.

⚠ **Ranks 6–7 went live 2026-08-11** and had fired **zero** events before that date. Support is reachable from **anywhere** in the journey, so the two rows are deliberately **not** slotted between stages — they hang at the bottom with the cancel/refund leak, as amber callouts with no bar and no retention percentage. Rank 7 is the outcome of rank 6, but both are measured independently against nothing: a support request can also be raised without the Rahi Support tap.

**Rank 2 merges UPI and wallet** because the app fires one or the other **at the same call site** — it is a single decision point, not two steps. It records *intent to pay*, not payment success. (July split: UPI 293 drivers, wallet 204.)

**Scope = the pay flow only.** `businessDataset.SuvidhaStateTaxCheck` (the State Tax **Check** service, 796 drivers / 1,225 rows MTD, `status` ∈ `amountAdded` 1,045 / `amountMissing` 180) is a **separate paid service**, not a stage of this one — check and pay share only **41** drivers a month, so inserting it would imply a progression that does not exist. It is excluded.

⚠ **Measurement gap between ranks 2 and 3.** The app is documented as firing `state_tax_request_submitted` when the submit bottom sheet is confirmed — the natural "intent" step immediately before payment method — but that event produces **zero rows** in `production.driverAppScreenCountEvents`. It is not reaching the analytics table, so it cannot be charted. If it starts landing, insert it between ranks 2 and 3.

⚠ **`businessDataset.SuvidhaStateTax` is no longer read by this funnel.** It has **no status column** — only `completedAt` — and ran **100%** completed MTD (141 of 141 rows), which is why its old ranks 3 and 4 were equal: they were two views of the same completed-only set. For state tax the omission was almost the entire service — 148 requests visible against 2,622 in production over the 30 days to 2026-08-13, i.e. **5.6%**. Replaced by the production tail in §23d-ii.

⚠ **Leak is app-event based, not table based.** The cancel/refund counts come from the app dialogs, not from `SuvidhaStateTax` (which has no cancelled state), so the leak is **not** subtractable from ranks 3–4. `state_tax_cancel_refund_confirmed` is documented in the app audit but produces zero rows and is not counted.

### 23d-ii. Request tail (`reports/request-lifecycle.js`) — ranks 6+, in **requests**

Added **2026-08-13**. Same module and same normalisation, dedup rule and caveats as **§23c-ii**; the table differs (**`production.stateTaxRequests`**), the offset differs (state tax has 5 screen steps, so the tail starts at rank 6), and it uses the **`stateTax` stage order** — the same ladder plus two stages border tax drops:

| Rank | Stage | Why it is kept here |
|---|---|---|
| 11 | Payment initiated — money not received | **434 requests, 36% of everything state tax raises** — its single largest bucket, and the service's main finding. Dropping it (as border tax does) would delete that. |
| 17 | Other / unrecognised status | Keeps the stages exhaustive, so state tax reconciles exactly: 1,206 = 1,206. |

**State tax is where this matters most.** `businessDataset.SuvidhaStateTax` saw **148** requests over the 30 days to 2026-08-13 against **2,622** in production — it was showing **5.6%** of the service.

MTD 2026-08-12, and the spread is the finding:

| stage | requests | share of created |
|---|---|---|
| Request created | 1,206 | — (197 drivers tapped a payment method) |
| Completed | 74 | **6.1%** |
| **Cancelled + refunded + expired** | **571** (47 + 305 + 219) | **47%** |
| **Payment initiated — money not received** | **434** | **36%** |
| Amount added — awaiting fulfilment | 118 | 9.8% |
| Amount missing | 9 | 0.7% |

**More than a third of state tax requests never see the money land**, and another 18% simply expire. Only 6% complete. Border tax by contrast ends with 1 pending and 1 payment-initiated out of 4,882.

---

---

## 23e. SOS Funnel (`reports/sos-funnel.js` → `sos_funnel`)

The full alert: a driver starting an SOS through to a nearby driver calling them. All steps `COUNT(DISTINCT driverId)` from `production.driverAppScreenCountEvents` — **no other table is read**.

| Rank | Step label | Unit | `screenName` matched | Share of |
|---|---|---|---|---|
| 1 | SOS started | `drivers` | `sos_countdown_cancelled` **OR** `sos_safe_confirmed` — **derived**, see below | entry |
| 2 | Cancelled during countdown | `drivers` | `sos_countdown_cancelled` | rank 1 |
| 3 | SOS continued | `drivers` | `sos_safe_confirmed` | rank 1 |
| 4 | Help request answered | `helpers` | `sos_help_request_accepted` **OR** `sos_help_request_dismissed` | — (seam) |
| 5 | Accepted the request | `helpers` | `sos_help_request_accepted` | rank 4 |
| 6 | Declined the request | `helpers` | `sos_help_request_dismissed` | rank 4 |
| 7 | Called the driver | `helpers` | `sos_call_driver_tapped` | rank 5 |
| 8 | Accepted, then unable to help | `leak` | `sos_unable_to_help_tapped` — terminal, red callout, no bar | — |

MTD 2026-07-30: **190 → 123 (65%) / 104 (55%) → 850 helpers → 496 (58%) / 376 (44%) → 233 (47%)**; leak 164.

### Two populations, one funnel

Ranks 1–3 are the **driver in distress**; ranks 4–7 are the **nearby helpers** one alert notifies. That is a different and much larger group, which is why the funnel **grows** at rank 4 (104 alerts → 850 helpers). Rank 4 carries `unit = 'helpers'`, so the renderer draws **no percentage** across the seam — 850/104 is a fan-out ratio, not a conversion rate. The bar-scale anchor is the **widest** bar rather than rank 1, so the helper bars fit the track (see "Shared funnel renderer").

### Sibling steps — `compare_rank`

Cancelled and continued are two outcomes of the **same** parent, not a chain; accepted and declined likewise both come off "help request answered". Each such step emits an extra metric row **`compare_rank`** whose value is the rank it is a share **of**. The renderer uses that step as the denominator and names it in the caption (*"65% of SOS started"*), instead of dividing one sibling by the other. Absent on every other funnel, which falls back to the preceding bar. The drop-off callout uses the same base.

⚠ **Rank 1 is DERIVED and is a LOWER BOUND.** The app fires **no `sos_triggered` event** — verified against every `screenName` ever recorded; the SOS module has exactly **8** event names and none is a trigger. A started countdown can only end two ways, so rank 1 is reconstructed as their union: `sos_countdown_cancelled` (aborted) ∪ `sos_safe_confirmed` (fired, driver later confirmed safe). In July that is 123 ∪ 104 = **190**, not 227 — 37 drivers did both on different occasions. It **undercounts** any alert that fired but where the driver never tapped "I'm safe" (resolved by an operator, phone lost, or ignored). **Adding a real `sos_triggered` event is the single most useful change to this module** — it would turn rank 1 from a reconstruction into a measurement and make rank 3 exact.

⚠ **`production.sos` is NOT used**, by instruction and on merit: it stopped syncing after May 2026 (451 rows all-time, none since June), and `production.sos_accepted_drivers` (852 rows) is stale for the same reason. Screen-count events are the sanctioned source.

Not charted: `sosAddContacts` (2,661 drivers all-time) and `sos_emergency_contacts_saved` (861) are **setup**, not part of an alert — a driver saving contacts is not starting an SOS, so folding them in would inflate rank 1 by an order of magnitude.

---

## 23f. Support Request Drop-off Funnel (`reports/support-funnel.js` → `support_funnel`)

Opening the support screen through to a resolved ticket. All steps `COUNT(DISTINCT driverId)`.

| Rank | Step label | Unit | Source / condition |
|---|---|---|---|
| 1 | Support screen opened | `drivers` | `driverAppScreenCountEvents`, `screenName = 'supportTicket'` |
| 2 | Ticket raised | `drivers` | `production.supportTickets`, `driver_id IS NOT NULL`, latest row per ticket |
| 3 | Ticket resolved | `drivers` | same **AND latest `status = 'resolved'`** |
| 4 | Not yet resolved | `leak` | same **AND latest `status != 'resolved'`** — terminal, red callout, no bar |

MTD 2026-07-30: 8,063 → 4,508 (56%) → 4,508 (100%); leak 1.

⚠ **Latest status, not any status.** `production.supportTickets` is a **per-update snapshot** — ~169,758 rows for ~8,440 distinct tickets in July, roughly one row per state change. A naive `status = 'resolved'` counts every ticket that merely *passed through* resolved, and summing raw status counts double-counts massively (raw July counts are resolved 168,933 / open 431 / inProgress 360 / hold 34 — meaningless as ticket counts). Each ticket is reduced to its most recent row via `ROW_NUMBER() OVER (PARTITION BY ticketId ORDER BY updatedAt DESC, createdAt DESC) = 1` before any counting. On that basis July is 8,439 resolved + 1 inProgress.

**Scope = the `supportTicket` screen only.** Support is also reachable from the Raahi assistant chip (`raahi_dev_support_chip_tapped`, 10,435 drivers — *more* than the support screen itself), profile completion (`profile_completion_support_tap`, 3,915), the membership plans screen (`membership_support_tap`, 1,284) and a shared call FAB (`support_call_tapped`, 2,698). Those are entry taps inside **other** modules with different intent, so they are counted where they belong.

⚠ **Rank 2 is NOT a subset of rank 1.** 1,726 of the 4,508 monthly ticket-raisers (38%) never opened the support screen — they arrived through the entry points above. Counts still fall monotonically, so the funnel holds, but the 56% is a ratio of two overlapping populations, not a true conversion.

⚠ `support_query_submitted` is documented in the app audit but produces **zero rows**. Rank 2 uses the ticket table instead — the better source anyway, since it carries status.

Distinct from the existing **§25 Support Tickets** report, which is a category/agent leaderboard over the same table rather than a conversion funnel.

---

## 23g. Cabswale Stay Drop-off Funnel (`reports/stay-funnel.js` → `stay_funnel`)

All steps `COUNT(DISTINCT driverId)` from `production.driverAppScreenCountEvents`. There is **no home-stays table anywhere in BigQuery** (no `homeStays` / `rooms` / `stays` table in any dataset), so app events are the only available source.

The module was re-instrumented on **2026-08-11** with a real **demand-side booking funnel** (ranks 2–5). The old supply-side steps are kept below it (ranks 6–10), so nothing is lost if those events ever start firing.

| Rank | Step label | Unit | `screenName` matched | Share of |
|---|---|---|---|---|
| 1 | Cabswale Stay opened | `drivers` | `homeStays` **OR** `cabswale_stay_home` (once per driver) | entry |
| 2 | Stay details viewed | `drivers` | `cabswale_stay_view_details` | rank 1 |
| 3 | Viewed the stay on a map | `drivers` | `cabswale_stay_view_on_map` | **rank 2**, `no_dropoff` |
| 4 | Book Now tapped | `drivers` | `cabswale_stay_book_now` | **rank 2** |
| 5 | Booking confirmed | `drivers` | `cabswale_stay_confirm_window` | rank 4 |
| 6 | Called an owner or listed a room | `drivers` | `home_stays_owner_called` **OR** `home_stays_listing_submitted` **OR** `home_stays_listing_updated` (once per driver) | **rank 1** |
| 7 | Room listing submitted | `drivers` | `home_stays_listing_submitted` **OR** `home_stays_listing_updated` | rank 6 |
| 8 | Payment method tapped (total) | `drivers` | `home_stays_wallet_payment_tapped` **OR** `home_stays_upi_payment_tapped` | rank 7 |
| 9 | Paid via wallet | `drivers` | `home_stays_wallet_payment_tapped` | **rank 8** |
| 10 | Paid via UPI | `drivers` | `home_stays_upi_payment_tapped` | **rank 8** |

MTD 2026-07-30: 2,671 → 5 → 2 → 0 → 0 / 0. (April 2026 MTD, the only month a payment event ever fired: 4,184 → 2 → 2 → **1** → wallet **1** / UPI **0**.)

⚠ **Ranks 2–5 went live 2026-08-11** and had fired **zero** events before that date. They are the module's real booking funnel — the piece that never existed — and read 0 until the app build reaches drivers.

**Rank 1 is a UNION of the old and new opening screens.** `cabswale_stay_home` replaces `homeStays` as the entry event, so counting only one of them would make the top of the funnel collapse to zero at the cutover and then jump back. Counting both, once per driver, keeps it continuous across the instrumentation change.

**Rank 3 is optional, not a stage.** Viewing the stay on a map is a side action off the details screen — a driver can book without ever opening the map — so it is measured against rank 2 (`compare_rank`) and carries `no_dropoff` so the renderer does not call the gap below it a loss. Rank 4 (Book Now) is measured against the same rank 2 for the same reason: it is the *other* thing you can do from the details screen, not a step after the map.

**Rank 6 compares back to rank 1**, not to rank 5. It opens the supply-side block, which is a different journey — measuring "listed a room" as a share of "booking confirmed" would divide one side of the marketplace by the other.

⚠ **The payment total is a UNION, not wallet + UPI added together.** Rank 8 is `COUNT(DISTINCT driverId)` over both event names, so a driver who tried wallet and then UPI counts **once** in the total while appearing in **both** method rows — ranks 9 and 10 can therefore sum to more than rank 8. Both methods are siblings of the total, not stages after it, so each carries a `compare_rank` row pointing at rank 8 (see "Shared funnel renderer"); without it, "Paid via UPI" would render as a percentage of "Paid via wallet".

⚠⚠ **READ THE SHAPE, NOT THE RATE.** The old **supply-side** conversion events (ranks 6–10) barely fire. All-time since the module's first event on **2026-03-17**:

| Event | Drivers (all time) | First → last seen |
|---|---:|---|
| `homeStays` | 12,016 | 2026-03-17 → current |
| `home_stays_listing_submitted` | 14 | 2026-04-29 → 2026-08-02 |
| `home_stays_owner_called` | 12 | 2026-04-29 → 2026-07-28 |
| `home_stays_wallet_payment_tapped` | **1** | 2026-04-29 only |
| `home_stays_listing_updated` | **0** | never fired |
| `home_stays_upi_payment_tapped` | **0** | never fired |

~12,000 drivers opening the module against **25 lifetime action events** is missing instrumentation, not a 0.2% conversion rate. The two never-seen event names are nonetheless listed in the step definitions, so the funnel begins working on its own the day they start landing — no code change needed.

**Two journeys, one funnel.** The module is a marketplace: a driver looking for a room *browses and books* (ranks 2–5, the new events), while an owner *lists* one and then *pays* (ranks 6–10, the old events). Rank 6 unions both sides ("did anything at all"), which keeps the supply block monotonic; ranks 7–10 then follow the listing side only, because that is the side with a payment step. Without the union, rank 6 would be `owner_called` = 3 against `listing_submitted` = 2 and the funnel would rise.

To make the supply side a real behaviour report: fire the two dead events, confirm the wallet/UPI payment events are wired, and ideally sync the room-listing collection to BigQuery so there is a table-side truth to check the app events against (as §23c/§23d have).

### Shared funnel renderer

📄 **Every funnel is Product Report only** (2026-08-03). `DEFAULT_CFG.excludeSectionNames` lists all six (`challan_funnel`, `border_tax_funnel`, `state_tax_funnel`, `sos_funnel`, `support_funnel`, `stay_funnel`), which the business and plain-daily reports inherit; `PRODUCT_CFG` lists its sections explicitly so the exclusion never reaches it. The rollups still run on every `report:run` and their rows stay in `reporting.ReportMetrics` — only the rendering is scoped, so re-including one is a one-word change.

All six funnels (§23b–§23g) are drawn by the **same** `funnelSection()` in `service/render.js`; `FUNNEL_COPY` (keyed by section name) supplies the per-funnel intro and footnote, and presence in that map is what marks a section as a funnel.

**Three row kinds.** `unit` is the row kind as well as the unit word:

| `unit` | Drawn as |
|---|---|
| `drivers` / `challans` / `helpers` | a funnel **bar** on the shared scale, with a retention percentage |
| `leak` | a **red callout** — a failure the driver hit. No bar, no percentage. |
| `exit` | an **amber callout** — a diversion out of the flow that is not a failure (contacted support, an auto request was raised). No bar, no percentage. |

A callout has no unit word of its own — it inherits the unit of the last bar **above it by rank** (`challans` below the challan payment seam, `helpers` below the SOS population seam, `drivers` elsewhere). Callouts are drawn **inline, in rank order**, immediately under the bar they branch off, so a funnel can carry as many as it has instrumented. (Before 2026-08-11 only one leak was drawn and it was always swept to the bottom; every funnel put its single leak last, so §23e/§23f render unchanged.)

The **still-in-progress** amber callout only fires for a challan-style cumulative lifecycle (3+ same-unit payment bars plus a leak) and is inert for the tax, SOS, support and stay funnels. Its `leak` term is the one **below the last `challans` bar** specifically — §23b now also carries a driver-unit error row higher up, which is a different population.

Five renderer rules the funnels rely on:

| Rule | Behaviour |
|---|---|
| **Unit seam** | When a step's `unit` differs from its base, no percentage is drawn — the caption reads *"unit changes to X — not comparable to the step above"*. Covers both the challan drivers→sub-challans seam (§23b) and the SOS driver→helpers population seam (§23e). |
| **`compare_rank`** | An optional metric row naming the rank a step is a share **of**. Used by §23e (cancelled vs continued, accepted vs declined), §23g (map vs Book Now, wallet vs UPI) and §23c (the conditional gates and the payment screen, all against module opens); the caption then names the denominator (*"65% of SOS started"*). Falls back to the preceding bar when absent. |
| **`no_dropoff`** | An optional metric row suppressing the red drop-off callout under a step. Emitted for a **conditional** screen — one only some drivers are ever shown (§23c membership gate and wallet prompt) or an optional side action (§23g view-on-map). The gap below such a step is not a loss, so naming it a drop-off would invent one. |
| **Dark-baseline fallback** | If the baseline a step compares against has `month = 0`, the renderer walks **up** to the nearest bar in the **same unit** that has fired, and names it in the caption. Without it, one newly instrumented (still-zero) step would blank out the percentage of every live step below it. Same-unit only, so it never steps over a unit seam, and it stops firing on its own as the new events land. A step that is itself still 0 also gets **no drop-off callout** — during a rollout that would print *"everyone left here"*, which is an instrumentation gap, not a drop-off. |
| **Scale anchor** | Bar widths are scaled to the **widest** bar, not rank 1. Identical for a monotonically shrinking funnel; it is what stops §23e overflowing the track when the helper steps exceed the alert count. |

**Adding a screen to a funnel** touches two places, not four (funnels emit no timeseries, so there is no view and no forecast registration): add the step to the report module's step array with its `kind` / `compareTo` / `noDropoff`, and — only if the change needs explaining — extend that funnel's `FUNNEL_COPY` footnote. Ranks are array positions, so inserting a step renumbers everything below it; any `compareTo` pointing past the insertion must be renumbered with it.

---

## 24. Feature Engagement (`reports/app-usage.js` → `app_usage`; PDF title "Feature Engagement")

Source: **`production.driverAppScreenCountEvents`**. `COUNT(DISTINCT driverId)` per feature — unique drivers, not event counts. Windows: prev day / **week-to-date** (Mon → report day) / **month-to-date**. Feature rows carry section `usage_data`.

### 24a. Total App Users (`total_app_users`, section `headline`)

📄 **Product Report only** — a KPI card in the **Users** group on its KEY METRICS page. It is not in the shared `COVER_KPIS` list; `PRODUCT_CFG.extraKpiItems` appends it for that report alone, so the business report's Users group is unchanged.

| Number | Source | Logic |
|---|---|---|
| **Total App Users (Screen Events)** (`total_app_users`) | `production.driverAppScreenCountEvents` | `COUNT(DISTINCT driverId)` over the **whole table** for the report day — **every** `screenName`, not just the 22 mapped features. `priorValue` = the same count for the previous IST day; `pctDelta` is a real prev-day delta (unlike the leaderboard rows below, whose `priorValue` is a rank). |

Two things it is **not**:
- **Not the sum of the feature table.** A driver opens several screens, so the per-feature distinct counts overlap; summing them double-counts. This is a separate whole-table `COUNT(DISTINCT)`.
- **Not §16's Daily Active Users.** `active_users_daily` counts `drivers.lastAccess` via the frozen daily snapshot; this counts drivers that fired a screen event. Different definitions, so the two numbers will not agree and are not expected to.

The renderer scopes the Feature Engagement table to `section = 'usage_data'` (`render.js`, `appUsageSection` call site) so this headline row never appears as a feature row.

Features are a **hardcoded screen mapping** (22 entries; unmapped screens are excluded): rahi→raahiDev, customer duties→customerDutyNew, driver duties→driverDuties, Suvidha→toolScreen, challan→challanSuvidhaNew, insurance→insuranceSuvidha, borderTax, stateTax, Fraud Detection→tools_fraud_check_submitted, Room→homeStays, Food→driverFood, Toll→tollAndDistance, NearBy driver→nearbyDriver, nearBy others→showNearByData, find vehicleDetails, jobs, buy sell car→buySellCar, Help Videos→help_video_opened, Supports→supportTicket, community, Connection→connection, Profile→driverDetails.

---

## 25. Feature Time Spent (`reports/feature-time.js` → `feature_time`)

Time counterpart of Feature Engagement, rendered on the next page. Source: **`production.driverAppScreenTimeEvents`** — the sibling of the count table, with an added `duration` column (**seconds**). Same 22-entry screen→feature mapping and the same three windows (prev day / **week-to-date** / **month-to-date**).

Each cell = **average time a driver spends on that feature** = `SUM(duration) / COUNT(DISTINCT driverId)` (via `SAFE_DIVIDE`), rounded to whole seconds and stored as `value` (unit `seconds`); the renderer formats it as `h/m/s` (e.g. `8s`, `2m 43s`, `1h 05m`). Features ranked by this-month avg time DESC (rank in `priorValue`). Metric keys `prev_day_time` / `this_week_time` / `this_month_time`, section `time_data`. No prior-day % (leaderboard style, like Feature Engagement).

---

## 26. Support Tickets (`reports/support-tickets.js` → `support_tickets`)

Source: **`production.supportTickets`** — **all-time cumulative** (the query ignores `REPORT_DATE` entirely). Dedup by `ticketId` per category.

- Statuses counted: `open`, `inProgress`, `hold`, `resolved`. Other statuses count in totals but no status column (so the four may not sum to total). Status columns are `COUNT(DISTINCT ticketId per status)`; because a ticket can appear under more than one status (it moved through states), the status columns can slightly **exceed** the total/assigned count.
- Categories merged (hardcoded): border tax/state tax/aitp/puc/rc change→**Tax**; profile/photos/intro video→**Profile**; language→**Language**; challan/suvidha→**Challan**; aadhaar/dl→**KYC / Verification**; social→**Social**; anything else passes through raw.
- Headlines = sums across categories; category breakdown = the five counts per category, ranked by total.
- **Agent performance table** (`section 'agent_data'`, keys `agent_assigned` / `agent_resolved` / `agent_open` / `agent_in_progress` / `agent_hold`): grouped by **`assignedTo_name`** (the agent a ticket is assigned to), one row per agent, **ordered by most resolved** (rank in `priorValue`). `assigned = COUNT(DISTINCT ticketId)`; the four status columns use the same distinct-per-status counting as the category table. Unassigned tickets (blank `assignedTo_name`) are excluded. All-time, like the rest of this section.

---

## 26. Cross-cutting machinery

### Month / Year progress pages (`month-progress.js`, `year-progress.js`)
The same money/count definitions as the daily sections, **re-summed over 1st-of-month → report day** (`mtd`) and **1 April (Indian FY) → report day** (`ytd`) directly from the L3 views — true window totals, not sums of daily report rows. `unique_suvidha_drivers` is recomputed as a window-wide distinct (not a sum of daily distincts). Year progress adds `driver_wallet_balance` (point-in-time, §6). No % changes.

### Forecast (`reports/forecast.js`)
One BigQuery `AI.FORECAST` (TimesFM) call over the union of all headline series — 90 days of history ending the day before the report date, horizon 2, 95% confidence. Point 1 (= report day) gives the "expected range" used to flag out-of-range actuals; point 2 (= next day) is drawn as the dashed projection. Series covered: total_collection, total_revenue, subscription_revenue, booking_revenue, the suvidha revenue/collection set, onboarded_users, premium_users_daily, active_users_daily/7d/30d, total_unique_drivers, unique_customers, wallet_consumption, wallet_topup, active_membership, driver_ltv, daily_arpu, total_expense, total_tech_expense, total_other_expense, total_profit. Per-component/vendor series and leaderboard sections are not forecast.

### WTD/MTD partial chart points (`reports/partials.js`)
Flow metrics get an in-progress week-to-date and month-to-date point (`kind 'wtd'/'mtd'`) on the weekly/monthly charts, computed as of the report day. Stock/ratio metrics (LTV, ARPU, active users, premium users) get none. ⚠ its revenue composite divides the **whole** sum (suvidha included) by 1.18, unlike `v_profit_daily` where suvidha net_revenue is not re-divided.


### Overall Leads Sold (`overall_leads` section, `service/render.js`)
A payment-day view of lead sales, rendered right after the State Tax funnel in the business and Lead Model reports. The recovery funnel above it answers "of the trips created on day X, how many sold"; this section answers "how many leads were bought on day X", so a lead listed on the 5th and bought today counts **today**.

- Series `leads_sold_total` at all three grains — `reports/lead-model.js` (7 days), `reports/weekly/lead-model.js` (7 weeks), `reports/monthly/lead-model.js` (7 months). Source is `v_lead_model_daily.lead_purchases` = successful `LeadPayments` bucketed on `paymentDetails_at`.
- KPI card **Leads Sold (paid)** in the `Leads` group, present at all three horizons: prev day from `lead_model`, MTD from `month-progress.js`, YTD from `year-progress.js`.
- ⚠ The monthly chart stays empty until September — the lead model launched 2026-08-12 and the monthly grain only covers **complete** months.
- Not registered in `reports/forecast.js`, so it renders without a dashed forecast tail.


---

## 27. B2C sheet export (`service/b2c-sheet.js`)

Writes the **"B2C Report"** tab of the B2C spreadsheet, newest row first. Runs inside the 04:00 IST daily job (`function.js`, right after the GCP cost sheet sync) for that run's `reportDate`; also runnable by hand with `npm run sheet:b2c`.

Each run **inserts a fresh row directly under the header** for the report day and fills it, so the most recent day is always the top row. If that day already has a row, nothing is inserted and only still-empty cells are filled.

| Sheet column | Source | Definition |
|---|---|---|
| Day | the report date | written as a Sheets date serial, `yyyy-mm-dd` format |
| Currency code | constant | `INR` |
| Cost | **not written** | Google Ads spend, owned by the ads side. `expenses.marketingExpense` is NULL from 2026-08-13 and diverges from the sheet where both have values (₹22,625.62 vs ₹11,784.17 on 08-12), so it is **not** a usable source |
| Cost without GST | sheet formula | `= Cost / 1.18` — the sheet's own existing convention |
| Total Trips | `v_trips_daily.created_trips` | trips created that IST day |
| Phone No Exchange Count | `v_booking_daily.trips_phone_exchange` | `COUNT(DISTINCT tripId)` in `businessDataset.TripsConfirmed` |
| Phone No Exchange | `v_booking_daily.booking_revenue` | `SUM(amount) / 1.18` — pre-GST |
| Leads Sold Count | `v_lead_model_daily.lead_purchases` | successful `LeadPayments` rows, bucketed on `paymentDetails_at` |
| Lead Sales | `v_lead_model_daily.lead_revenue` | `SUM(amount) / 1.18` — pre-GST |
| Total Earned | sheet formula | `= Phone No Exchange + Lead Sales` |
| Profit | sheet formula | `= IF(Cost="", "", Total Earned − Cost)` — the **GST-inclusive** cost |
| Repeat % for Leads | `businessDataset.LeadPayments` | of the leads sold **that day**, the share bought by drivers who took **2+ leads that same day**: group the day's purchases by driver, then `SUM(n WHERE n ≥ 2) / SUM(n) × 100`. Lead-weighted, not driver-weighted — both of a repeat buyer's leads count |
| Depositors count | `businessDataset.LeadAdvanceDeposit` | active depositors **as of** that day: deposit paid on/before it, refund not released on/before it. Same reconstruction as `ACTIVE_DEPOSITORS_ASOF` in `reports/lead-model.js` — never the live `active` flag |
| Total Deposit Amount | derived | depositors × ₹5,000 = the float **held** that day, not the day's intake |

**Profit is deliberately not like-for-like.** Revenue is pre-GST, the cost it subtracts is GST-inclusive (column `Cost`, not `Cost without GST`) — set that way on the sheet owner's instruction on 2026-08-20. It understates profit by the GST on the ad spend (~15% of it). Point the formula at `Cost without GST` to make both sides pre-GST. The `IF` guard blanks the cell while `Cost` is empty, so a day whose ad spend hasn't been entered shows blank instead of reporting the whole day's earnings as profit.

**GST on revenue.** ⚠ Pre-GST here makes `Lead Sales` **1.18× smaller than the report's `lead_revenue` headline (§24)**, which is reported GROSS — `reports/lead-model.js` does not divide. The two are meant to differ; do not "fix" either to match the other.

**`Repeat % for Leads` is same-day and lead-weighted — it is NOT the report's `lead_repeat_rate`.** The sheet column asks "how much of today's lead volume went to drivers who took more than one lead today"; `lead_repeat_rate` (§24) asks "what share of everyone who has ever bought a lead has bought more than once". Both read 2026-08-19 differently and both are right: sheet 84.21% (32 of the day's 38 leads), report 84.85% (28 of 33 lifetime buyers). Do not reconcile them.

Its denominator is the day's total lead purchases, which is exactly the `Leads Sold Count` column, so the two always tie out. Days with no lead purchases at all (1–11 Aug, before the product had buyers) store `0`. Stored as the percentage itself (84.21, not 0.8421) with a `#,##0.0"%"` pattern.

**`Leads Sold Count` ≠ the report's funnel "Sold (number unlocked)".** This column buckets by the day the driver paid; `flow_sold_*` buckets by the trip-creation cohort, so they legitimately differ on any given day. Since 2026-08-21 both are payment-backed, so the only difference left is the date basis — and the sheet's figure now equals the report's `leads_sold_total` KPI exactly (42 on 2026-08-20).

**Write rules.** Never overwrites a filled cell — a cell counts as filled if it has either a value or a formula, so the blank-rendering `Profit` formula is not rewritten each run. Only rows dated ≤ yesterday IST are written (today is incomplete). Self-healing: each run refills whatever is still blank, so a missed run costs nothing. Row 2's `"1 August 2026 - 19 August 2026"` caption has its end date kept in step with the newest row. `B2C_SHEET_DRY=true` prints the plan and writes nothing; `B2C_SHEET_ID` / `B2C_SHEET_TAB` retarget it.

---

## Appendix — Known quirks to remember

1. **Monthly-averaged expenses** (§12–14): daily expense and profit numbers for a month change retroactively as expense rows land.
2. **Run-time anchored views**: state-wise distribution (§20) and guaranteed booking routes (§23) use `CURRENT_DATE`, so re-running an old `REPORT_DATE` gives windows relative to *today*.
3. **Live-table snapshots**: driver wallet balance (§6) freezes the live total at rollup time — old dates can't be faithfully re-run.
4. **Current-status funnels** (guaranteed trips, challan, club, **lead model**): counts shift as requests progress, even for past creation dates. The lead funnel (§24) counts a trip-creation cohort against the LIVE `leadAssigned` flag, so "Sold (number unlocked)" keeps rising through the day — 2026-08-20 read 29 at the 04:00 run and 31 by 11:00. The rendered PDF is a snapshot; a re-run will not reproduce it. Payment-date columns (the B2C sheet's Leads Sold Count) are stable because the event date never moves.
5. **Window styles differ**: app usage & border-tax manual/auto = **to-date**; guaranteed trips, challan, club = **full week/month**; progress pages = to-date.
6. **`driver_assigned` mismatch** (§21): prev-day includes `driverAssigningManually`, week/month don't.
7. **Test-driver exclusion** only on Wallet-based numbers; `isTest` filter missing on guaranteed booking routes.
8. **Driver LTV excludes guaranteed-trips revenue** while Total Revenue includes it.
