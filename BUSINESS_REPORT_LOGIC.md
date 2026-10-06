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
| **Subscription Revenue** (`rev_subscription_revenue`) | `v_subscription_daily` ← `businessDataset.Payments` `category='subscription'` **AND `driverId IS NOT NULL`**, **plus** `v_membership_wallet_daily` (membership bought with wallet balance — see §3.1) | `(SUM(gateway amount) + SUM(wallet membership amount)) ÷ 1.18` |
| **Booking Revenue** (`rev_booking_revenue`) | `businessDataset.TripsConfirmed` | `SUM(amount) ÷ 1.18` |
| **Suvidha Revenue** (`rev_suvidha_revenue`) | `v_suvidha_daily` | `SUM(net_revenue)` — already net inside the view (see SUVIDHA_LOGIC §1.1, incl. the special challan formula). |
| **Guaranteed Trips Revenue** (`rev_guaranteed_trips_revenue`) | `businessDataset.guaranteedTrips` | `SUM(advanceAmount)` where `status = 'completed'`, by `createdAt` day, `÷ 1.18`. |
| **Vendor Revenue** (`rev_vendor_revenue`) | `reporting.v_vendor_revenue_daily` ← `businessDataset.Payments` | `SUM(amount) ÷ 1.18` where `category = 'subscription'` **AND** `driverId IS NULL` **AND** `amount > 5000`, bucketed by `DATE(createdAt,'Asia/Kolkata')`. |
| **Total Revenue** (`total_revenue`) | — | exact sum of the five above (so the wallet-membership term flows into it through Subscription Revenue). |

### 3.1 Membership bought with wallet balance — folded into Subscription Revenue (added 2026-08-27)

Drivers can pay for a membership plan out of their wallet balance instead of the payment
gateway. That money **never reaches `businessDataset.Payments`**, so before this change it was
missing from Subscription Revenue, Total Revenue and Total Profit entirely.

| | |
|---|---|
| **Source** | `reporting.v_membership_wallet_daily` (see §5.2 for its filter and caveats) |
| **Formula** | added to the gateway gross, then the combined figure `÷ 1.18` |
| **On 2026-08-26** | gateway ₹62,802 + wallet ₹15,268 = ₹78,070 gross → **₹66,161** net (was ₹53,222; **+₹12,940**) |

**It is not a double count.** Verified on 2026-08-26: **0 of the 32** wallet-membership drivers
had a subscription `Payment` that day, and the two channels use different price lists — wallet
₹499 / ₹449 / ₹549, gateway ₹549 / ₹999. The populations are disjoint.

**Gross in the Wallet section, net here — deliberately.** The same money appears twice on
different bases: **₹15,268 gross** as the Wallet Membership Consumption KPI (a Consumption
number — §5.2) and **₹12,940 net** inside Subscription Revenue. That is the standing
Collection/Consumption-is-gross, Revenue-is-net convention, not a discrepancy.

⚠ **Three places carry this term and MUST stay in lockstep**, or Total Profit stops matching
Total Revenue:
1. `reports/revenue.js` — the `subOf()` helper (prev-day).
2. `reports/sql/v_profit_daily.sql` — the subscription term in `joined`, **and** the
   `v_membership_wallet_daily` entry in its `spine` (a day whose only subscription money was a
   wallet membership has no `v_subscription_daily` row and would otherwise vanish).
3. `reports/month-progress.js` / `reports/year-progress.js` — `v.rev_subscription_revenue`,
   which reuses the Wallet block's already-queried gross so the two cards cannot diverge.

`reports/forecast.js` carries it too, in the `total_revenue` and `subscription_revenue` legs of
`SERIES_UNION`, so the projection is fitted to the metric it actually forecasts.

⚠ **KNOWN DRIFT — the weekly and monthly reports do NOT carry this term yet.**
`reports/weekly/revenue.js`, `reports/monthly/revenue.js` and `reports/weekly/month-progress.js`
still read `v_subscription_weekly` / `v_subscription_monthly`, which are plain SUM wrappers over
the gateway-only `v_subscription_daily`. So a week's Subscription Revenue in the weekly/merged
PDF is **lower** than the sum of that week's daily figures, by the wallet-membership net for
those days. Fixing it is the same one-line change in each of those three modules; it was left
out on 2026-08-27 because the request scoped to the daily business report. Do it before anyone
reconciles the merged report against the dailies.

⚠ **It is deliberately NOT folded into `v_subscription_daily` itself.** That view still means
"gateway subscription payments", so the **Subscription section** (§9, incl. the new/old-user
split, the membership waterfall and renewal rates), **Driver LTV** (§7) and **Daily ARPU** (§8)
are unchanged by this and remain gateway-only. Widening the view instead is the alternative if
those sections should ever include wallet-funded memberships — it was considered and rejected on
2026-08-27 to keep the blast radius small.

---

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

Source for all: **`businessDataset.Wallet`**, test drivers excluded, bucketed by `createdAt` IST day (view `v_consumption_daily`) — **except the two named sub-parts of `others`**, Wallet Lead Consumption (§5.1) and Wallet Membership Consumption (§5.2), which cannot be identified inside `Wallet` and read their own sources.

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
| **Wallet Membership Consumption** (`membership_wallet_consumption`) | **Not from `Wallet`** — `v_membership_wallet_daily.amount` ← `production.driverWalletTransactions`, `SUM(amount)` where **`type = 'debit'` AND the membership-message rule of §5.2** (the new flow's fixed message, or a pre-2026-09-16 agent note minus the three non-sale exclusions), test drivers excluded, by `createdAt` (already an IST `DATE`). A **named sub-part of `others_consumption`**, not a fourth sibling. Breakdown label "Membership (part of Other)". |
| **Membership Purchases (Wallet)** (`membership_wallet_purchases`) | `v_membership_wallet_daily.purchases` — `COUNT(*)` over exactly the same filter. The volume behind the money above. Unit `count`, not ₹. |

**Check:** Wallet Consumption = Booking + Suvidha + Other. **Lead and Membership are both inside Other — do not add either to that sum.**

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

### 5.2 Wallet Membership Consumption — membership bought from the wallet (added 2026-08-27)

Money drivers spend buying a **membership plan** with their wallet balance, plus the number of
memberships that spend bought. Rendered as **two** KPI cards — **Wallet Membership Consumption**
(₹) and **Membership Purchases (Wallet)** (count) — in the Wallet group on all three horizons
(prev day / month-to-date / year-to-date), and as two breakdown rows in the Wallet section.

| | |
|---|---|
| **Source** | `production.driverWalletTransactions` (view `reports/sql/v_membership_wallet_daily.sql`) |
| **Filter** | `type = 'debit'` **AND** (the new flow's fixed message **OR** a legacy free-text note minus three exclusions — the SQL is below), `partnerId` not in `businessDataset.TestingDriverId` |
| **Bucket** | `createdAt` — a `DATE` column that is **already IST**, so no `DATE(x, 'Asia/Kolkata')` call |
| **Formulas** | `membership_wallet_consumption = SUM(amount)` · `membership_wallet_purchases = COUNT(*)` |
| **Live since** | 2026-08-25 (the first day is test-driver rows only; first real day 2026-08-26) |
| **GST basis** | **GROSS — GST-inclusive**, no `÷ 1.18`. It is a Consumption number, so it follows the Collection/Consumption convention, not the Revenue one. The debits are round list prices (₹499 ×97, ₹449 ×29, ₹549 ×11), i.e. what the driver actually paid. On 2026-08-26 that is ₹15,268 gross / ₹12,940 pre-GST. |

⚠ **It cannot be derived from `businessDataset.Wallet`, which is why it reads the production
ledger instead.** A membership debit is indistinguishable inside `Wallet`: it lands under
`category = 'others'` with a **NULL `subcategory`**, and `Wallet` has **no message column at
all** — the only field that names the transaction is `driverWalletTransactions.msg`. Same
situation as §5.1, different escape hatch.

⚠ **Therefore it does NOT reconcile into the Booking + Suvidha + Other check.** It is a
sub-part of Other, reported for visibility. Verified by joining `transactionId` →
`Wallet.walletTxId`: **every** membership debit that has reached `Wallet` is there under
`category = 'others'` (38 of 38 matched rows on 2026-08-27), and the amounts tie exactly once
test drivers are out of both (2026-08-26: 32 txns / ₹15,268 on both sides). Adding it as a
fourth term double-counts.

⚠ **THE NEW FLOW'S OWN LOGIC, ADDED 2026-09-18.** The membership-from-wallet flow now writes a
**fixed** message, in one of three shapes and nothing else:

| Message | What it is |
|---|---|
| `Membership purchase (27 days)` | a pro-rata plan — the day count varies with what is left of the plan |
| `Membership purchase` | the plain full-plan message |
| `membership` | the bare one |

They are matched as **their own branch**, anchored over the whole message, so the flow's output is
recognised on its own terms and **can never be dropped by one of the free-text exclusions** that were
written for hand-typed notes. The regex takes **any** day count and either case, so a new pro-rata
plan length needs no code change — only a genuinely new *wording* would.

**The handover is visible in the data**: the last hand-typed agent note is **2026-09-15**, the first
`(N days)` and bare `membership` rows are **2026-09-16**, and from that day **100% of membership
wallet debits match the fixed message** (26 rows 09-16, 25 rows 09-17, 13 by midday 09-18 — legacy
branch zero on all three). So the free-text branch is now **history**: it is kept because the numbers
before 2026-09-16 depend on it, not because it still catches anything. **A free-text row appearing
after the handover means an agent went around the flow** — worth a look, not a silent miss.

**It moved no number.** Every one of the three fixed messages already contained "member" and tripped
none of the exclusions, so the rule returns exactly what it returned before the split — 706 rows /
₹3,41,307 all-time, ₹2,84,316 FY 2026-27 to 18 Sep, **zero days differing**. The change buys
explicitness and immunity from the heuristics, not a restatement. `service/campaign-sheet.js` carries
the same two-branch predicate (verified: the same 562 drivers since 2026-08-26, no difference).

⚠ **WIDENED 2026-09-17 FROM `msg = 'Membership purchase'` TO EVERY MEMBERSHIP DEBIT.** The view is
now the **single definition** of "a membership bought from wallet", shared by all three consumers —
this card (previous-day, **month-to-date and financial-year**), §39's GST Wallet Subscription stream,
and `service/campaign-sheet.js` (which duplicates the predicate because it needs rows per driver).
**One number everywhere**, on the owner's decision; the brief split introduced earlier the same day
is gone.

The exact match only ever saw the in-app button and missed two whole classes:
1. **the same in-app flow on a pro-rata plan** — `Membership purchase (27 days)` and friends, live
   from 2026-09-16. A literal list would need extending by hand for every new day-count.
2. **back-office conversions** — an agent moves a driver's idle wallet balance into a membership and
   types the note themselves (`for membership`, `convert into membership plan`, `charge for
   membership`, ~40 spellings). Real memberships, really paid for from wallet.

Together these are **₹67,747 of the ₹2,69,865** FY 2026-27-to-17-Sep total.

**A rule, not a list, and the two were proven equivalent (2026-09-17):** the predicate returns
exactly the 689 rows / ₹3,31,795 that the owner's explicit 43-string list returns, and unlike a list
it cannot silently miss a new spelling. **Do not replace it with a literal `IN (...)`.**

```sql
type = 'debit' AND (
  -- (a) the new flow, from 2026-09-16: its fixed message, any day count, either case
  REGEXP_CONTAINS(TRIM(msg), r'(?i)^membership(\s+purchase)?(\s+\(\s*\d+\s*days?\s*\))?$')
  -- (b) history, to 2026-09-15: free-text agent notes, minus the three non-sale exclusions
  OR (
    LOWER(msg) LIKE '%member%'
    AND STRPOS(msg,'+91') = 0
    AND LOWER(msg) NOT LIKE '%another number%'
    AND LOWER(msg) NOT LIKE '%this no%' AND LOWER(msg) NOT LIKE '%this number%'
    AND LOWER(msg) NOT LIKE '%transfer from membership%'
    AND LOWER(msg) NOT LIKE '%bonus%'
  )
)
```

⚠ **The three exclusions are the point of the rule** — membership debits that are **not a sale**,
₹7,846 together: a membership **moved to another phone number** (17 rows, already sold and counted
once), `transfer from membership` (money coming back out), and `monthly Membership Bonus cab coins`
(a grant, no consideration).

⚠ **Not a double-count against Subscription, checked row by row.** 23 rows share a driver-day with a
subscription `Payments` row, but **19 of the 23 are complementary halves of one sale** — wallet ₹500
+ scanner ₹49 = the ₹549 plan, which the agent notes say outright (`...and difference amount charged
on scanner`). Both halves are consideration and both belong in the base. Only **4 rows (₹1,498,
₹229 of GST)** are genuinely ambiguous.

⚠ **No cutoff date**, by the owner's decision 2026-09-17 — and none is needed now. The new process
landed on **2026-09-16**, its logic is branch (a), and the back-office spellings stopped the day
before, so branch (b) went quiet by itself rather than needing a date nobody would remember to set.

⚠ **Historically** `msg = 'Membership purchase'` was matched EXACTLY, not with `LIKE '%member%'`. That exact
string is the system-generated message from the in-app "pay for membership from wallet" flow.
The free-text messages that merely mention membership — `'convert into membership plan'`,
`'transferred to membership '`, `'He wants to take the 549/- membership plan.'` and **155 distinct
one-off spellings in all**, going back to 2025-09-28 — are **manual back-office wallet adjustments
typed by support agents**, not this product flow. A `LIKE '%member%'` match would fold 226 hand-keyed
rows worth ₹1,18,084 into a metric that is supposed to measure product usage.

⚠ **No refund netting.** `production.driverWalletTransactions` has no `refund` / `referenceId`
columns, so the drop-the-refunded-debit rule that `v_consumption_daily` applies (see the refund
rule above) **cannot** be applied here — a refunded membership purchase stays counted. There are
no membership refunds to date; if the flow starts issuing them, the view has to move to a source
that carries the link.

⚠ **`businessDataset.Wallet` lags this table by up to a day**, which is another reason to read
the production ledger: on 2026-08-27 only 6 of that day's 25 membership debits had synced across,
while the production table already had all 25. The 04:00 IST rollup reports the *previous* day, by
which point `Wallet` has caught up — but reading production removes the dependency entirely.

Values on 2026-08-26: prev day **₹15,268 / 32 purchases** · month-to-date **₹15,268 / 32** ·
year-to-date **₹15,268 / 32** (the flow was two days old, so all three horizons coincide).

Emitted by `reports/consumption.js` (prev-day) and by `month-progress.js` / `year-progress.js`
(MTD / YTD) — the four-place path in CLAUDE.md, minus a forecast entry: with two days of history
`AI.FORECAST` has nothing to fit, and there is no trend chart for it yet. Add it to
`reports/forecast.js` `SERIES_UNION` once the series has a few weeks behind it.

---

## 6. Driver Wallet Analytics (`reports/driver-wallet-balance.js` → `driver_wallet_balance`)

Renamed from "Driver Wallet Balance" on 2026-08-18, when the daily trend chart was dropped and
the Money Aging table added. On 2026-08-27 a **weekly** trend chart was added back (§6.2), and on
2026-09-22 a **daily** (7-day) and a **last-30-days** chart beneath it (§6.4), so the section is now
**one headline card + one table + three liability charts** (weekly → daily → 30 days).
`noChart: true` is still set on the `SECTIONS` entry in `service/render.js` — it suppresses the
*generic* chart stage, and all three charts are drawn by a dedicated block just before that early
return. The report **name** stays `driver_wallet_balance` — only the display title changed.

It is the **first section in the report**, immediately after the KEY METRICS pages (page 10 of
49 on 2026-08-17: cover, index, prev-day, month-to-date, year-to-date, then this). That is set
purely by its position in the `SECTIONS` array, which is the single source of layout order.

| Number | Logic |
|---|---|
| **Driver Wallet Balance** (`driver_wallet_balance`) | `SUM(balance)` over `businessDataset.currentDriverBalance` **WHERE `balance > 0`, test drivers excluded** — snapshotted into `reporting.t_current_driver_balance_daily`.`total_liability` by a MERGE in `reports/run.js` at rollup time (one row per day, keyed `syncedAt`). |
| **Money Aging** (`dwb_aging_1` … `dwb_aging_7`) | FIFO age distribution of that balance — see §6.1. The final column shows the percentage change in each bucket's liability versus the report snapshot 30 days earlier; it is blank until that historical snapshot exists. The TOTAL row uses the frozen overall liability history while bucket history is accumulating. |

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

### 6.2 Weekly trend chart (added 2026-08-27)

Series `driver_wallet_balance_weekly`, emitted by `reports/driver-wallet-balance.js`, drawn by
the dedicated block in `service/render.js` (search `driver_wallet_balance_weekly`).

| | |
|---|---|
| **Source** | `reporting.t_current_driver_balance_daily.total_liability` — the SAME basis as the headline card, so chart and card always agree |
| **Bucket** | ISO week, Monday start. Point stamped on the week's **Monday**; `formatWeekLabel()` prints the week-ending date |
| **Value** | the **week-CLOSING level** — the latest day present in that week |
| **Lookback** | 8 weeks |

**A balance is a stock, so a week's value is a LEVEL, never a sum of seven days.** Summing the
dailies would produce a number ~7× the real liability and mean nothing.

**Weeks with no frozen row are skipped, not zero-filled** — the same rule as the daily series,
and it matters more here because `total_liability` genuinely does not exist before 2026-08-17.

**Measured history is short**: `total_liability` has been frozen only since 2026-08-17, so on
2026-08-26 only **two** weeks are real — w/c 17 Aug (₹1,10,18,073) and the running w/c 24 Aug
(₹1,10,13,050). It gains one real point every Monday. The four weeks before those are
**reconstructed** — see §6.3.

**The y-axis is ZOOMED to the data range, not anchored at 0** (`yScale: true`, added to
`miniTrendChart` for this chart). A liability sits near ₹1.1Cr and moves fractions of a percent
a week; on the default 0-based axis it is a flat line pinned to the top and the trend the
section exists to show is invisible. The truncation is made evident by labelling every tick.
`yScale` stays **off** by default — for a FLOW (revenue, spend, counts) the 0-based axis is
correct, because the height is the magnitude.

**It also passes its own `valueFormatter`** (lakhs to 2dp — `110.18L`). The shared `fmtShort`
keeps one decimal, which collapses the whole band to `1.1Cr`, so all seven axis ticks and both
point labels printed the identical string. The formatter drives the axis **and** the point
labels together; letting them disagree on precision is worse than either alone.

### 6.3 Reconstructed weeks (added 2026-08-27)

Series `driver_wallet_balance_weekly_est`, four weeks (w/c 20 Jul → 10 Aug), drawn as a
**dashed grey segment** that joins the solid measured line. Built by `WEEKLY_SQL` in
`reports/driver-wallet-balance.js`.

**What is actually being estimated — and it is not the trend.**

```
total_liability = SUM(balance) WHERE balance > 0     <- what we owe
total_balance   = SUM(balance) over everyone         <- a NET position
difference      = the overdraft pool, |SUM(balance < 0)|  ~ ₹3.5L, ~3.3% of the total
```

`total_balance` is a **real frozen daily snapshot back to mid-June** — not estimated at all — and
it carries the entire **shape** of the trend. The only unknown for a past week is the overdraft
pool. So this is a small additive correction onto real data, **not a fabricated series**.

**How the overdraft pool is estimated.** Replaying `driverWalletTransactions` overstates it by
~60% (§6 / the `run.js` MERGE comment). But the error is a stable **level** offset, not a shape
error — replayed overdraft moved 5.56L → 5.70L across 8 weeks while the actual moved
3.52L → 3.57L; **both essentially flat**. So a single factor `k`, fitted across every week where
both bases are known, rescales the replay onto the real basis:

```
reconstructed = total_balance + replay_overdraft * k       k ~ 0.62116
```

| Week of | Real `total_balance` | Reconstructed | Actual `total_liability` | Error |
|---|---|---|---|---|
| 20 Jul | ₹103.70L | ₹107.17L | — | — |
| 27 Jul | ₹104.60L | ₹108.09L | — | — |
| 3 Aug | ₹105.41L | ₹108.91L | — | — |
| 10 Aug | ₹106.19L | ₹109.70L | — | — |
| **17 Aug** | ₹106.63L | **₹110.18L** | **₹110.18L** | **−0.005%** |
| **24 Aug** | ₹106.56L | **₹110.14L** | **₹110.13L** | **+0.005%** |

⚠ **That 0.005% is IN-SAMPLE** — `k` is fitted on those same two weeks, so treat it as a floor
on the error, not the true out-of-sample accuracy. The honest bound is structural: even if the
overdraft estimate were off by **20%**, the reconstructed total moves only **~0.66%**, because
96.7% of it is the real frozen `total_balance`.

⚠ **Capped at 4 weeks** (`EST_WEEKS`). The calibration is fitted only on the overlap, so
confidence degrades the further back it runs. More weeks of `total_balance` exist (to mid-June)
if a longer window is ever wanted — raise `EST_WEEKS`.

⚠ **Nothing is written back to `t_current_driver_balance_daily`.** That table stays
authoritative and its pre-2026-08-18 `total_liability` stays NULL, per the `run.js` MERGE
comment. The estimate lives only in `ReportTimeseries`, under its own seriesKey, so a reader
can always tell an estimate from a reading.

⚠ **The estimates are recomputed on every rollup and will drift**, because the replay reads
`driverWalletTransactions` live and `k` is refitted as more real weeks arrive. Expect small
changes to past points between runs; they are estimates, not frozen history.

---

**The running week renders as a dashed "now" marker**, not a solid point: render pops the last
point when its `pointDate` equals `weekStartMonday(reportDate)` and passes it as
`miniTrendChart`'s `partial`, so a 3-day-old week is never misread as a finished one. While
fewer than 4 points exist the caption says the history is still filling in — a 2-point chart
otherwise reads as broken rather than new.

### 6.4 Daily Trend and Last 30 Days charts (added 2026-09-22)

Two charts directly **below** the Weekly Trend, both drawn by the same dedicated block in
`service/render.js` (search `Liability trends`).

| | Daily Trend | Last 30 Days |
|---|---|---|
| **Series** | `driver_wallet_balance` (existing, now drawn) | `driver_wallet_balance_30d` (new) |
| **Window** | the 7 IST days ending on the report date | the 30 IST days ending on the report date |
| **Value** | that day's frozen liability — a **level**, never a sum | same |
| **Labels** | every point | every point whose date is printed — every 3rd day, counted back from the latest |

**Why not a label on all 30 days (changed 2026-09-22, on request):** the plot is ~426pt wide, so a
day gets ~15pt, while a date ("25 Aug") or a value ("108.65L") needs ~25pt — labelling every day
overprints. Dates are therefore printed on an even stride of about ten (every 3rd day at 30 points,
every day while the series is short), and each **dated** point carries its value, directly above
its date. The first version labelled only the highest, lowest and latest point; that read as too
sparse and was replaced.

**Source** — `reporting.t_current_driver_balance_daily.total_liability`, the same basis as the
headline card and the weekly chart, read by **one** query in `reports/driver-wallet-balance.js`
over the widest (30-day) window. Both series are cut from that one read, so they agree by
construction, and the last point of each **equals the card**. Measured readings only — nothing in
either chart is reconstructed (unlike §6.3's weeks).

**Why a separate 30-day key rather than widening `driver_wallet_balance`:** that key has always
been a 7-point series, and it keeps that contract so no other reader changes shape.

**Missing days are gaps, not zeros.** The rollup skips a day with no frozen row (a ₹0 liability
would draw as a fake crash). The renderer then lays the points on a **dense calendar** with a
`null` for each missing day, which draws as a **break** in the line — a category axis built from
the points alone would silently join across the hole. The caption adds "Breaks mark days with no
reading" whenever one is present. **Leading** empty days are trimmed instead: before 2026-08-17
the metric did not exist, which is the start of the record, not a hole. So for report dates
before 2026-09-15 the 30-day chart is shorter than 30 days, and its caption says "Only N days so far".

**The "Change over the window" line** above the 30-day chart is `latest − first reading`, with
the % from `pctDelta`, and prints **both endpoint values** — the date stride counts back from the
latest, so the first reading is usually undated and unlabelled, and this line is where the
starting level is read. Ink, not green/red: a rising liability
is neither good nor bad on its own (`reports/anomaly.js` rates it `neutral`).

Both charts inherit the weekly chart's stock treatment: y-axis **zoomed to the data range**
(`yScale: true`) and values in **lakhs to 2dp** (`110.18L`). `miniTrendChart` gained three
opt-in options for them, all default-off so every other chart renders byte-identically:
`labelMode: 'axis'` (value labels only on dated points — the axis and the labels share one
predicate, so they cannot drift apart), `xLabelEvery` (an even date stride anchored on the latest
day — about ten dates at 30 points) and `insetFirstLabel` (keeps a label on the y-axis from
overprinting the tick labels).

⚠ **A flat step is not always a flat day.** The rollup freezes whatever `currentDriverBalance`
holds at 04:00 IST, so a night the balance sync misses repeats the previous day's figure. 17 and
18 Sep 2026 both read ₹1,09,28,708 to the rupee — consistent with the missed 19 Sep 02:00 sync.

**No `AI.FORECAST` tail.** `miniTrendChart` draws no forecast, so the series is deliberately not
in `reports/forecast.js` `SERIES_UNION`.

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
| *(view column only)* `phone_exchanges` | `COUNT(*)` per day — **every** paid exchange. Several drivers can unlock the same trip and each pays, so this is ≥ `trips_phone_exchange` (14–20 Sep 2026: 282 vs 273). Not shown in the report; it feeds the B2C sheet's Phone No Exchange Count (§27). |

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

The weekly/monthly wrappers (`v_trips_weekly` / `v_trips_monthly`) carry the same columns; the merged report's THIS WEEK / THIS MONTH columns read them directly in `service/render.js`.

| Number | Condition |
|---|---|
| **Trips Created** (`trips_created`) | `COUNT(DISTINCT tripId)` per day |
| **Connected Trips** (`connected_trips`) | max `Connected_Call_Count` > 0 |
| **Tried Trips** (`tried_trips`) | connected = 0 AND customer-triggered call count > 0 |
| **Missed Trips** (`missed_trips`) | connected = 0 AND triggered = 0 |
| **Google Ads Trips** (`google_ads_trips`) | earliest non-null `attribution_trafficSource` ∈ (`google_ads`, `googleads_ads`) — the second is a typo variant the tracker emits for the same source |
| **Organic Trips** (`organic_trips`) | `created_trips - google_ads_trips` — a **residual**, so any trip with no attribution recorded counts as organic |
| **One-Way / Round Trips** (`one_way_trips` / `round_trips`) | earliest non-null `tripType` = 'one-way' / 'round-trip' (NULL type trips counted in Created but neither split) |
| **Trips Confirmed** (`trips_confirmed`) | distinct confirmed tripIds that day |
| **Lead Cost** (`lead_cost`) | MTD-averaged Google Ads (§12) ÷ Trips Created (0 if no trips) |
| **Trip Cost** (`trip_cost`) | MTD-averaged Google Ads ÷ Trips Confirmed (0 if none) |

**Check:** Connected + Tried + Missed = Created. Google Ads + Organic = Created (organic is defined as the residual).

⚠ **Attribution capture began 2026-09-01.** Every trip created before that day has `attribution` / `attribution_trafficSource` NULL in `businessDataset.Trips` (507,826 rows), so **Google Ads Trips reads 0 and Organic Trips reads 100% of Created for every pre-September day** — that is a tracking gap, not an organic surge. Coverage is also still partial on the days that do have it (2026-09-01: 340 of 942 trips tagged; 2026-09-02: 576 of 806), and because Organic is the residual, those untagged trips inflate Organic rather than showing as unknown. Read the split as a floor on Google Ads share until tagging reaches ~100%.

The `attribution` column itself is a raw JSON string (`{"trafficSource":"google_ads","utm_source":"googleads","utm_medium":"cpc","utm_campaign":…,"gclid":…}`); the view reads the flattened sibling column `attribution_trafficSource`, never the JSON.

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

**Distribution.** `LEAD_CFG` renders `out/lead-report-<date>.pdf` (`npm run report:lead:pdf`, or `MERGED`/`PRODUCT`-style `LEAD=true`). `function.js` renders and uploads it nightly to its own rolling Drive folder — `REPORT_KINDS.lead` in `service/drive.js`, folder `16AJuNC7URm5lvJUEY-ocTlEpDGHis7A3`, overridable with `DRIVE_LEAD_FOLDER_ID` — pruned to the newest 7 like the other two. ⚠ Pruning can only remove a file the Drive writer **owns**: `canDelete` and `canTrash` are both FALSE for a non-owner, so the 20 reports uploaded across these three folders by `vivek.rawat@cabswale.in` before the 2026-09-08 identity change are permanently stuck. Since 2026-09-18 `cleanupOldReports()` skips them up front and reports a count instead of retrying 20 doomed deletes every morning; removing them for good is a human action by their owner. The rolling window itself is unaffected — everything uploaded since the change is owned by the writer and prunes normally.

⚠ **The three `<prefix>-latest.pdf` files are RECLAIMED automatically** (`uploadReport()`, 2026-09-18). Each was *created* once — suvidha and product on 2026-07-30, lead on 2026-08-19 — by `vivek.rawat@cabswale.in`, and only ever had its content replaced since, so it kept that owner while every dated file beside it is owned by the writer. Editor covers a content update, which is why nothing ever failed, but an unowned `-latest` is a single point of failure: if that account is suspended the three closing-page buttons die together. Editor *does* grant `canRename`, so on the first run after this change the old file is renamed to `<prefix>-latest-superseded-<date>.pdf` and a fresh `-latest.pdf` is created under the writer. One-shot — the replacement is owned, so later runs take the plain update path — and it re-arms by itself if the identity changes again.

⚠ **The superseded file is renamed, not deleted, on purpose.** Reports already WhatsApp'd carry the OLD fileId in their buttons; leaving it live (it keeps the folder's `anyone: reader`) means those links still open a copy frozen at that date rather than 404ing. Today's PDF is pushed into it immediately before the rename, so even the report rendered minutes earlier in the same run opens the correct file. The new name matches neither `kind.latestName` nor `kind.nameRe`, so neither the `-latest` lookup nor pruning ever touches it again — it is inert clutter only its owner can remove. **A new `-latest.pdf` inherits `anyone: reader` from its folder** (verified against a dated file created by the writer), so the public link keeps working without an explicit permission call. The business report's closing page carries a third **"Lead Model Detailed Report"** button (its own row, so three buttons never overflow the width) resolving to `lead-report-latest.pdf`, and the summary block links to the same URL. Both degrade to unlinked text if the folder id is blanked, and the closing-page sentence names only the reports that actually have a button.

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

> ⚠⚠ **The "money went back" half of that rule does NOT hold for the `cancelled` rows.** Verified
> 2026-09-01 over August 2026 (§37): of the 2,346 finally-`cancelled` requests, **2 carry a
> `paymentDetailsTransactionId`** and **2,338 reach their final state in under one second** (p50 and
> p90 both 0s) — against 3,506 of 4,019 `refunded` rows with a payment transaction and a median 475s
> to final. The cancelled rows are **shells: the request was written, the payment never completed,
> the row closed instantly.** Nothing was taken, so nothing was refunded. That is also the real reason
> their whole cancellation block is empty — no reason, no agent, no timestamp — which had been read as
> missing instrumentation.
>
> Consequence for rank 21: it currently reads **6,365 for August when the true "money returned" count
> is 4,019**. The other 2,346 are a *checkout-abandonment* problem, not a refund problem, and 629 of
> them were re-raised for the same vehicle within 24h and **completed**, so they are not even lost
> business. Splitting rank 21 into "refunded (money returned)" and "abandoned before payment" is a
> business-definition change and has NOT been made — raise it before changing the funnel.
>
> ⚠ `cancelled` is ALSO a transient state: in `borderTaxRequestsRaw`, **3,747 of the 4,019**
> finally-refunded requests passed *through* `cancelled` on the way to `refunded`. The funnel dedups
> to the final state, so those are counted once as refunded and are not in the cancelled 2,346 — the
> two buckets share **zero** docIds. `expired` is transient too: 273 August requests show it in the
> log and **none** ends there, which is why rank 24 reads 0.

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

Source: **`production.supportTickets`** — **month-to-date**: tickets **raised** (`DATE(createdAt, 'Asia/Kolkata')`) from the 1st of the report month through the report day. (Until 2026-09-11 this section was all-time and ignored `REPORT_DATE`.)

- **One row per ticket, at its latest status.** The table holds one row per ticket *update*, so each ticket is reduced to its most recent row (`QUALIFY ROW_NUMBER() OVER (PARTITION BY ticketId ORDER BY updatedAt DESC, remarksCount DESC) = 1`) before counting. Status columns are `COUNTIF(status = …)` over those rows, so `open + inProgress + hold + resolved` = total (any other status would count in the total only). The old distinct-per-status count let a ticket that moved open → resolved count in both columns.
- ⚠ The status is the ticket's **current** one (as of the last sync), not its status at the end of the report day — the table does not keep every version, so an as-of cut would drop tickets whose only row is newer. Re-running an old date therefore shows that month's tickets at today's status.
- Categories merged (hardcoded): border tax/state tax/aitp/puc/rc change→**Tax**; profile/photos/intro video→**Profile**; language→**Language**; challan/suvidha→**Challan**; aadhaar/dl→**KYC / Verification**; social→**Social**; anything else passes through raw.
- Headlines (`total_tickets` = tickets raised, `total_open`, `total_in_progress`, `total_hold`, `total_resolved`) = sums across categories; category breakdown = the five counts per category, ranked by total.
- **Agent performance table** (`section 'agent_data'`, keys `agent_assigned` / `agent_resolved` / `agent_open` / `agent_in_progress` / `agent_hold`): the same month-to-date ticket set grouped by the latest **`assignedTo_name`**, for **three agents only, in this fixed order: `Raahi Auto`, `himani (A)`, `tanisha (B)`** (rank in `priorValue`; exact-name match — the older `Himani Sharma` / `Tanisha` logins and the 3-ticket `Raahi` account are not merged in). An agent with no tickets still gets a row of zeros. `assigned = COUNT(*)` of that agent's tickets. Unassigned tickets are not in this table; in practice a ticket gets its assignee when it is resolved, so every resolved ticket appears under one of the three agents (1–10 Sep 2026: 1,231 resolved = 674 + 200 + 357) and the unassigned remainder is the open queue.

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
| Phone No Exchange Count | `v_booking_daily.phone_exchanges` | `COUNT(*)` in `businessDataset.TripsConfirmed` — **every paid exchange**, so a trip unlocked by three drivers counts 3. Owner's decision 2026-09-21; until then it was `COUNT(DISTINCT tripId)` (trips, not exchanges), and every existing row from 1 Aug 2026 was corrected in place that day. It pairs with the Phone No Exchange amount next to it, which always summed every exchange. |
| Phone No Exchange | `v_booking_daily.booking_revenue` | `SUM(amount) / 1.18` — pre-GST |
| Leads Sold Count | `v_lead_model_daily.lead_purchases` | successful `LeadPayments` rows, bucketed on `paymentDetails_at` |
| Lead Sales | `v_lead_model_daily.lead_revenue` | `SUM(amount) / 1.18` — pre-GST |
| Total Earned | sheet formula | `= Phone No Exchange + Lead Sales` |
| Profit | sheet formula | `= IF(Cost="", "", Total Earned − Cost)` — the **GST-inclusive** cost |
| Subscription Revenue | `businessDataset.Payments` | `SUM(amount)` where `category = 'subscription'`, bucketed by `createdAt` IST day, then divided by 1.18 to exclude GST. These are gateway payments (Razorpay/UPI); wallet membership purchases are excluded. This standalone column is not included in Total Earned or Profit. |
| Repeat % for Leads | `businessDataset.LeadPayments` | of the leads sold **that day**, the share bought by drivers who took **2+ leads that same day**: group the day's purchases by driver, then `SUM(n WHERE n ≥ 2) / SUM(n) × 100`. Lead-weighted, not driver-weighted — both of a repeat buyer's leads count |
| Depositors count | `businessDataset.LeadAdvanceDeposit` | active depositors **as of** that day: deposit paid on/before it, refund not released on/before it. Same reconstruction as `ACTIVE_DEPOSITORS_ASOF` in `reports/lead-model.js` — never the live `active` flag |
| Total Deposit Amount | derived | depositors × ₹5,000 = the float **held** that day, not the day's intake |
| Refund Count | `businessDataset.LeadAdvanceDepositPayment` | deposits **refunded out** that day: `status = 'refunded'`, bucketed on `DATE(updatedAt, IST)` |
| Refund Amount | `businessDataset.LeadAdvanceDepositPayment` | `SUM(refundMetaData_amountReleased)` for those rows — the ledger's own released figure, never count × ₹5,000 |

**Profit is deliberately not like-for-like.** Revenue is pre-GST, the cost it subtracts is GST-inclusive (column `Cost`, not `Cost without GST`) — set that way on the sheet owner's instruction on 2026-08-20. It understates profit by the GST on the ad spend (~15% of it). Point the formula at `Cost without GST` to make both sides pre-GST. The `IF` guard blanks the cell while `Cost` is empty, so a day whose ad spend hasn't been entered shows blank instead of reporting the whole day's earnings as profit.

**GST on revenue.** ⚠ Pre-GST here makes `Lead Sales` **1.18× smaller than the report's `lead_revenue` headline (§24)**, which is reported GROSS — `reports/lead-model.js` does not divide. The two are meant to differ; do not "fix" either to match the other.

**`Repeat % for Leads` is same-day and lead-weighted — it is NOT the report's `lead_repeat_rate`.** The sheet column asks "how much of today's lead volume went to drivers who took more than one lead today"; `lead_repeat_rate` (§24) asks "what share of everyone who has ever bought a lead has bought more than once". Both read 2026-08-19 differently and both are right: sheet 84.21% (32 of the day's 38 leads), report 84.85% (28 of 33 lifetime buyers). Do not reconcile them.

Its denominator is the day's total lead purchases, which is exactly the `Leads Sold Count` column, so the two always tie out. Days with no lead purchases at all (1–11 Aug, before the product had buyers) store `0`. Stored as the percentage itself (84.21, not 0.8421) with a `#,##0.0"%"` pattern.

**`Leads Sold Count` ≠ the report's funnel "Sold (number unlocked)".** This column buckets by the day the driver paid; `flow_sold_*` buckets by the trip-creation cohort, so they legitimately differ on any given day. Since 2026-08-21 both are payment-backed, so the only difference left is the date basis — and the sheet's figure now equals the report's `leads_sold_total` KPI exactly (42 on 2026-08-20).

**The two Refund columns are money that LEFT, not refunds requested (added 2026-09-10).** A driver asking for their ₹5,000 back does not move these columns; the payout does. That is what makes them reconcile with the two Deposit columns above — a depositor leaves the float on the day the refund is **released**, so `Depositors count` falls on exactly the days `Refund Count` rises. The request-side series is much larger and lives in `v_lead_model_daily.refund_requests` (§24): **23 requested against 10 paid as of 2026-09-09, ₹115,000 vs ₹50,000** — do not read one as the other.

⚠ **Bucketed on the ledger row's `updatedAt`**, matching `reports/lead-model.js`'s `refund_released_mtd`. If a refunded row is ever touched again its `updatedAt` moves forward and the refund re-dates to the later day; because filled cells are never overwritten, the original day would keep its figure and the new day would count it too. Not observed so far — watch for it if the ledger ever gains a post-refund edit.

⚠ **The header row is self-creating.** `ensureHeaders()` appends any column in `ADDABLE` that the sheet does not carry yet, immediately right of the last non-empty header cell, and copies the neighbouring header's formatting. That is how `Refund Count` / `Refund Amount` arrived at **N3 / O3** on 2026-09-10 with 40 days backfilled (80 cells) and every pre-existing cell untouched. A `B2C_SHEET_DRY=true` run prints the headers it *would* add and skips those columns in the fill pass, because their `COLUMNS` entries are `onlyIf`-guarded on the header existing.

⚠ The sheet's hand-maintained **`Total` row does not sum the new columns** — the script owns dated rows only and never writes it.

**Write rules.** Never overwrites a filled cell — a cell counts as filled if it has either a value or a formula, so the blank-rendering `Profit` formula is not rewritten each run. Only rows dated ≤ yesterday IST are written (today is incomplete). Self-healing: each run refills whatever is still blank, so a missed run costs nothing. Row 2's `"1 August 2026 - 19 August 2026"` caption has its end date kept in step with the newest row. `B2C_SHEET_DRY=true` prints the plan and writes nothing; `B2C_SHEET_ID` / `B2C_SHEET_TAB` retarget it.

---

## 28. B2C trip-level export (`service/b2c-trips-sheet.js` + `reports/sql/analysis/b2c_trips_monthly.sql`)

`npm run sheet:b2c-trips` writes **one Google Sheet per calendar month** into the Drive folder
`1mL-hlNvSRsTB_02Fx9fkrcWHCZm81H6-`, named `B2C Trips <YYYY-MM>` with a single tab named `<YYYY-MM>`.
Row 1 is a caveat banner, row 2 the headers, then **one row per B2C trip**, 21 columns.

This is the only ROW-LEVEL export in the report agent; §27 (`service/b2c-sheet.js`) is its aggregated
sibling — one row per *day*, not per trip. The two are independent and are meant to differ (see the
GST and date-basis notes below).

Not part of the 04:00 IST job. It is a manual, fully re-runnable bulk export: each run **rewrites**
its month's tab from source, which is what keeps late-settling columns (a lead sold weeks after the
trip, a second number exchange) correct.

`B2C_TRIPS_DRY=true` prints the month plan and row counts and writes nothing.
`B2C_TRIPS_MONTHS=2026-04,2026-05` limits the run. `B2C_TRIPS_FOLDER_ID` retargets the folder.

**Population — no B2C filter exists or is needed.** B2C vs B2B is a separate-tables split, not a
column: every row in `production.trips` is a B2C trip. `tripType` there is `one-way` / `round-trip`
and is **not** a B2B/B2C discriminator; the B2B marketplace lives in `production.leads` /
`businessDataset.B2bCalls`, keyed on `leadId`, and is untouched here. Trips whose date is null
(22 rows) are excluded — they cannot be filed to a month.

**Source is `production.trips`, not `businessDataset.Trips`.** Verified 501,742 rows = 501,742
distinct `tripId`, so it needs no `GROUP BY`. The mirror carries neither `numberExchangedCount`,
`quotationsAcceptedCount` nor `callMetaConnectedCallCount`, and holds duplicate rows per trip.

**Bucketing.** `IFNULL(DATE(createdAtTimestamp,'Asia/Kolkata'), createdAt)` — `createdAt` is a bare
DATE, `createdAtTimestamp` the real instant. Same coalesce as `reports/lead-model.js:104`.

### Columns

| # | Column | Source table | Filter / formula |
|---|---|---|---|
| 1 | Trip ID | `production.trips` | `tripId` (row key) |
| 2 | Customer ID | `production.trips` | `customerId` |
| 3 | Pickup City | `production.trips` | `INITCAP(LOWER(TRIM(customerPickupCity)))` |
| 4 | Drop City | `production.trips` | `INITCAP(LOWER(TRIM(customerDropCity)))` |
| 5 | Trip Created At (IST) | `production.trips` | `IFNULL(DATETIME(createdAtTimestamp,'Asia/Kolkata'), DATETIME(createdAt))` |
| 6 | Quotations Sent | `production.trips` | `IFNULL(quotationsAcceptedCount, 0)` |
| 7 | Highest Quotation | `reporting.TripQuotations` | `maxQut` — hand-loaded, partial coverage |
| 8 | Lowest Quotation | `reporting.TripQuotations` | `minQut` — hand-loaded, partial coverage |
| 9 | Avg Quotation | `reporting.TripQuotations` | `ROUND(avgQut, 2)` — hand-loaded, partial coverage |
| 10 | Total Calls | `production.trips` | `IFNULL(callMetaTriggerCallCount, 0)` — all call attempts |
| 11 | Calls Connected | `production.trips` | `IFNULL(callMetaConnectedCallCount, 0)` |
| 12 | Calls Missed | `production.trips` | `GREATEST(total − connected, 0)` |
| 13 | Triggered by Driver | `production.trips` | `IFNULL(callMetaDriverTriggeredCallCount, 0)` |
| 14 | Triggered by Customer | `production.trips` | `IFNULL(callMetaCustomerTriggeredCallCount, 0)` |
| 15 | Number Exchanged | `businessDataset.TripsConfirmed` | a row exists for the trip |
| 16 | Number Exchange Count | `businessDataset.TripsConfirmed` | `COUNT(*)` per `tripId` |
| 17 | Number Exchange At (IST) | `businessDataset.TripsConfirmed` | `MIN(createdAt)` — the FIRST exchange |
| 18 | Number Exchange Amount (INR) | `businessDataset.TripsConfirmed` | `SUM(amount)`, **gross incl. GST** |
| 19 | Sold As Lead | `businessDataset.LeadPayments` | a row with `paymentDetails_status = TRUE` exists |
| 20 | Lead Amount (INR) | `businessDataset.LeadPayments` | `MAX(amount)`, gross |
| 21 | Lead Purchased At (IST) | `businessDataset.LeadPayments` | `MIN(paymentDetails_at)` |

Both join CTEs are pre-aggregated to one row per `tripId`, so neither `LEFT JOIN` can fan the trip
grain out.

### Quotation amounts — frozen, not synced

`Highest / Lowest / Avg Quotation` come from **`reporting.TripQuotations`**. **Nothing syncs it** — it
was hand-loaded twice on 2026-08-26 and is now a frozen table. The loader (`service/load-trip-quotations.js`,
`npm run load:quotations`) was **removed on 2026-09-24** as no longer needed, so no new trips will
gain quotation values; the table itself is left in place and the export still reads it.

Both sources were already aggregated per trip (`tripId, maxQut, minQut, avgQut`); the export **passes
those through and does not aggregate**.

⚠ **It lives in `reporting.`, not `businessDataset.`**, because `businessDataset` tables are owned by
the Firestore sync (`bwi-cabswalle/functions/process/bigQuerySync.js`) and a hand-loaded table there
could collide with it. If the app team ever syncs quotations natively, repoint
`reports/sql/analysis/b2c_trips_monthly.sql` at that table and delete this one.

### How the table was built (both passes on 2026-08-26)

| Pass | Source | Rows | Coverage |
|---|---|---|---|
| 1 | CSV dump | 44,819 | 8.9% — almost all in 2026-06 / 2026-07 |
| 2 | merge of `testing1.qut_trip_stats` | +393,333 → **438,152** | **87.0%** |

⚠ **The second pass was a MERGE, not a replace, and that mattered.** `qut_trip_stats` (436,216 trips)
is *not* a superset: **1,936 trips existed only in the CSV, 1,932 of them in 2026-07**. Replacing
outright would have cut that month from **91.7% → 55.9%**. Insert-missing-only kept them, and also left
the 42,883 trips present in both sources on their **original** values — including the **1,305** where
the two sources disagree on `maxQut`. Verified after the merge: those 1,305 still hold the CSV value.

**⚠ A blank quotation cell means "not loaded", NOT "no quotations on this trip".**

| Month | Trips | With quotations | | Month | Trips | With quotations |
|---|---|---|---|---|---|---|
| 2025-08 | 1,044 | 473 (45.3%) | | 2026-03 | 50,909 | 47,885 (94.1%) |
| 2025-09 | 5,027 | 4,216 (83.9%) | | 2026-04 | 58,876 | 52,678 (89.5%) |
| 2025-10 | 20,109 | 15,085 (75.0%) | | 2026-05 | 66,700 | 56,221 (84.3%) |
| 2025-11 | 27,968 | 24,051 (86.0%) | | 2026-06 | 43,920 | 38,485 (87.6%) |
| 2025-12 | 66,881 | 61,795 (92.4%) | | 2026-07 | 5,402 | 4,953 (91.7%) |
| 2026-01 | 77,021 | 72,680 (94.4%) | | **2026-08** | **15,107** | **1 (0.0%)** |
| 2026-02 | 63,811 | 59,137 (92.7%) | | **Total** | **502,775** | **437,660 (87.0%)** |

**2026-08 remains uncovered** — neither source contains it.

### ⚠ Values are stored AS-IS — no outlier filtering

By request. The merged source holds implausible amounts that will skew any average or chart built on
these columns:

- **8 trips above ₹10 crore**, the largest **₹54,84,85,45,45,454**
- 40 above ₹10 lakh, 415 between ₹1 lakh and ₹10 lakh
- **486 below ₹100**, including values of ₹1, ₹2 and ₹10

Filter downstream if that matters. The loader also drops a NULL `tripId` and de-duplicates the source
(`qut_trip_stats` had 436,217 rows over 436,216 distinct ids) before inserting.

⚠ **A `NOT IN` against this source silently returns nothing** because of that NULL `tripId` — use
`LEFT JOIN … IS NULL` or `EXCEPT DISTINCT` instead. That trap produced a wrong "zero rows affected"
result during this work before it was caught.

The join is grain-safe: June returned 43,920 rows before and after adding quotations. Sanity-checked
on the CSV load: no row has `minQut > maxQut`, and no `avgQut` falls outside `[minQut, maxQut]`.

The 2026-08 gap is confirmed as expected by the data owner; it is a property of the dump, not a bug in
this export.

**Where the amounts are NOT available.** No native per-quotation amount exists anywhere in
`production` or `businessDataset` — verified against live data, not just schema:

- `production.trips.amount` — **0 on 463,779 of 501,742 trips (92%)**, min `-1`. Not a quotation.
- `production.driverWalletTransactions.quotationPrice` — `-1` on every row, `tripId` empty.
- `businessDataset.TripFares` / `production.tripFarePrice` — vehicle-class base-fare **bands** shown
  to the customer, not what any driver quoted.
- `production.tripsRaw` (3.4M snapshots) — `quotationsAcceptedCount` moves over time but `amount`
  never does (1 distinct value per trip), so even the event log carries no quotation price.
- `production.driverDailyStats.quotation` — wrong grain (per driver per day) and a retired table.

**`Quotations Sent` is a different thing from the three amount columns.** It is
`production.trips.quotationsAcceptedCount` — quotations **ACCEPTED**, not strictly sent, and it is
populated for every trip regardless of whether the dump covers it. Do not silently relabel it, and do
not expect it to agree with the amount columns' coverage.

### ⚠ `trips.callsCount` is unsound and is deliberately unused

Measured over 330,073 trips (2026 onward) joined to the real per-call log `production.realTimeCall`:

| | trip counter | actual call log |
|---|---|---|
| `callsCount` | **0.70 avg** | 3.68 call rows per trip — **broken, do not use** |
| `callMetaConnectedCallCount` | 1.08 avg | 1.05 avg — **exact match on 254,243/330,073 trips (77%)** |
| derived missed (`trigger − connected`) | 1.63 avg | 1.67 avg — within 2.4% |

The `callMeta*` counters are sound and are what columns 10–14 use. `realTimeCall` is not the primary
source because it only begins 2025-11-26 and would leave the 54,148 trips created Aug–Nov 2025 (11%)
blank. Note these are **call counts**, a different question from §17's trip-level
Connected/Tried/Missed *trip* buckets — do not expect them to tie.

### ⚠ Conventions that will otherwise be misread

**Amounts are GROSS (GST-inclusive)**, matching `TripsConfirmed.amount` and `LeadPayments.amount`
directly. §27's B2C sheet divides the same figures by 1.18 — the two are deliberately 1.18× apart.

**Rows are a trip-CREATION cohort, but columns 15–21 are as of the export run**, not as of the trip
date. Re-running an old month can legitimately move those columns. This is the same dual-basis trap
noted in the Appendix.

**A trip can have several number exchanges** — 48,979 `TripsConfirmed` rows over 46,982 `tripId`s —
so column 16 is often > 1 and `COUNT(*) ≠ COUNT(DISTINCT tripId)`. Column 17 is the FIRST exchange
only; column 18 is the SUM across all of them.

**Lead detection is payment-backed, never `production.trips.leadAssigned`.** That flag is TRUE on
~22 trips with no successful payment (429 flagged vs 407 paid), which is why commit `36f25ab` moved
the whole report off it.

**Lead columns are empty before 2026-08-11**, when the panel launched and `LeadPayments` was
truncated. No earlier lead data exists or can be reconstructed. All 407 paid leads to date sit on
trips created in 2026-08.

**Cities are raw customer input and are not canonicalised** — `Delhi` ≠ `New Delhi`, and some rows
carry Devanagari names that can never match their Latin twins. `INITCAP` only tidies casing.
Pickup/drop city is blank on a small tail of older trips (160 of 1,044 in 2025-08, ~0 from 2026-06).

### Sheet mechanics

Auth is **OAuth-as-user** via `driveClient()` in `service/drive.js` — the target is a My Drive
folder, and Google grants service accounts zero storage quota, so an SA cannot create a file there at
all. That client's `drive` scope also authorises the Sheets API, so one client covers both. Run
`node service/drive-auth.js` once if `DRIVE_OAUTH_REFRESH_TOKEN` is missing.

**One spreadsheet per month, not one file with month tabs**, because Google caps a spreadsheet at
10 million cells: all 501,720 dated trips × 21 columns is 10.5M and would not fit. The largest month
(2026-01, 77,021 rows) is ~1.6M cells.

Writes are `RAW` in 5,000-row chunks (data, not formulas — `USER_ENTERED` would coerce numeric-looking
trip ids and mangle city names starting with `=`). Because `RAW` stores values verbatim, datetimes are
converted to **Sheets serial numbers** (days since 1899-12-30, time as the fraction — the same
convention as `dateSerial()` in §27) and counts to real numbers; passing them as strings would leave
text cells that ignore their number format and sort alphabetically. The grid is resized before the
write (a new sheet defaults to 1000 rows and rejects anything past it), the tab is cleared first so a
shrinking month leaves no stale tail, and an existing month's spreadsheet is reused by name so its
URL stays stable across re-runs.

---

## 29. B2B calls by route (`service/b2b-routes-sheet.js` + `reports/sql/analysis/b2b_calls_by_route.sql`)

`npm run sheet:b2b-routes` writes one spreadsheet **"B2B Calls by Route"** (tab `Routes`) into the
Drive folder `1LYoRNl0xVpfNX8L5YoUBHcMi-FLRxkbY`. Row 1 is a caveat banner, row 2 the headers, then
**one row per directional lead route**, sorted by call volume. Two columns only:

| # | Column | Source | Formula |
|---|---|---|---|
| 1 | Route | `businessDataset.Leads` | `CONCAT(from_city, ' -> ', to_city)` |
| 2 | Calls | `businessDataset.B2bCalls` | `COUNT(*)` — every call, **not** distinct leads or drivers |

Manual and fully re-runnable: each run rewrites the tab from source and reuses the spreadsheet by
name, so its URL stays stable. `B2B_ROUTES_DRY=true` prints coverage and the top 10 and writes
nothing; `B2B_ROUTES_MIN_CALLS=5` drops the long tail; `B2B_ROUTES_FOLDER_ID` retargets the folder.

Shares its Sheets machinery with §28 via `service/sheet-export.js`.

**Grain.** `B2bCalls` is one row per B2B driver-to-driver call: `(createdAt, leadId, senderId,
receiverId)`. Each call is attributed to its lead's route and counted. A driver calling the same lead
five times counts five — `Calls` is deliberately **not** distinct, and repeat calls are the norm:
1,629,100 calls spread over only 1,113,611 distinct (lead, caller) pairs, so about a third of all
calls are a driver re-ringing a lead they already called.

**The raw count is safe to trust — there are no duplicate rows.** All 1,629,100 rows are distinct on
`(leadId, senderId, receiverId, createdAt)`, and among the 1,466,137 rows that carry a `leadId` every
such tuple appears exactly once (max multiplicity 1). Nothing is double-counted, and the `QUALIFY`
guard on the lead side means the join cannot inflate it either.

**Routes are directional and are never folded.** `Delhi -> Jaipur` and `Jaipur -> Delhi` are separate
rows and are never summed. This is the point of the breakdown: they behave very differently
(`Delhi -> Chandigarh` 31,362 calls vs `Chandigarh -> Delhi` 16,210).

### ⚠ There is no call status for B2B calls

**Connected / missed / triggered cannot be reported per route.** `businessDataset.B2bCalls` records
only that a call happened, and so does its production source `production.calls`. A full scan for
`%callstatus%` / `%connected%` / `%missed%` / `%triggered%` columns across the warehouse returns only:

- `production.trips.callMeta*`, `businessDataset.Trips.*` — **B2C** trips, keyed on `tripId`
- `production.realTimeCall.callStatus` — the **B2C** call log, keyed on `tripId`
- `production.driverDailyStats.call_connected` / `call_missed` — per driver per **day**, and a
  retired table (`CLAUDE.md`)

None is keyed on a B2B `leadId`, so none can be attributed to a route. Splitting calls by outcome
here requires an upstream change: record the call result on `B2bCalls`.

### Join and coverage

`businessDataset.Leads`, not `production.leads`. Measured `leadId` coverage of the 1,629,100
`B2bCalls` rows:

| Lead table | Calls matched | Leads |
|---|---|---|
| `businessDataset.Leads` | **1,429,488 (87.7%)** | 5,087,189 |
| `production.leads` | 621,380 (38.1%) | 327,811 |
| either | 1,432,499 (87.9%) | — |

`production.leads` adds only 3,011 calls over `businessDataset.Leads`, so the second join is not
worth its cost. 199,612 calls (12.3%) are excluded because no route can be resolved, and the two
causes are very different — the script counts them separately and prints both into the banner, so the
shortfall is never silent:

| Reason | Calls |
|---|---|
| **No `leadId` on the call row at all** (155,858 NULL + 7,105 empty) — could never be attributed to any route | 162,963 |
| Has a `leadId`, but no matching row in `Leads` — a genuine data gap | 36,649 |
| **Total excluded** | **199,612** |
| **Counted in the sheet** | **1,429,461** |

The first bucket is 82% of the shortfall, so most of the gap is calls that simply never carried a
lead reference — not a broken join.

`businessDataset.Leads` holds one row per `leadId`, but a `QUALIFY ROW_NUMBER()` guard is kept so a
future duplicate cannot silently multiply call counts.

### City parsing

`businessDataset.Leads` stores `pickUpLocation` / `dropLocation` as a single string shaped
`"<place> <state>, <city>, <state>"` — e.g. `"Indrapuri Patna Bihar, Patna, Bihar"`. The **second**
comma-separated part is the real city; the first would split Patna into `"Indrapuri Patna"`.
4,740,394 of 5,087,189 rows have that 3-part shape. 303,474 rows have no comma at all, and for those
the whole string is the city — hence the `ARRAY_LENGTH` fallback. Together these resolve a route for
**1,429,461 of the 1,429,488 matched calls (99.998%)**.

⚠ **City names are raw user input and are NOT canonicalised.** `Delhi` and `New Delhi` stay distinct
rows, as do Gurugram / Noida / Faridabad despite being one travel market. Some values are Devanagari
or Tamil and can never match their Latin twins, and the tail contains free-text noise (emoji, styled
Unicode, "👉available Ajmer"). `INITCAP` only tidies casing.

**The tail is long and noisy.** Of 56,359 routes, 39,213 have ≥2 calls, 19,429 have ≥5 and 10,368
have ≥10. The 19,429 routes at ≥5 calls already cover 95.0% of all routed calls, so
`B2B_ROUTES_MIN_CALLS=5` is the recommended setting for analysis; the default of 0 keeps everything.

**Window.** `B2bCalls` starts 2026-02-21 IST — there is no B2B call history before that date.

---

## 30. Driver route demand (`service/driver-routes-sheet.js` + `reports/sql/analysis/driver_routes_top5.sql`)

`npm run sheet:driver-routes` writes one spreadsheet **"Driver Routes — Top 5"** (tab `Drivers`) into
the Drive folder `1hejtGX8AuFlwDZ6rOqmqzbShMY4njyXf`. Row 1 is a caveat banner, row 2 the headers,
then **one row per driver** — 390,176 of them.

| # | Column | Source | Notes |
|---|---|---|---|
| 1 | Driver ID | both sources | union key |
| 2 | B2C Preferred City | `businessDataset.DriverRoutes.preferedCity` | a single city, not a route |
| 3–7 | B2C Route 1–5 | `businessDataset.DriverRoutes.route1..route5` | `"From_To"` re-rendered with an arrow |
| 8–12 | B2B City 1–5 | `businessDataset.DriverNotificationCities.city1..city5` | single cities |
| 13 | B2C Routes Total | `businessDataset.DriverRoutes` | non-empty of `route1..route10` (max 10) |

Manual and fully re-runnable: each run rewrites the tab from source and reuses the spreadsheet by
name, so its URL stays stable. `DRIVER_ROUTES_DRY=true` prints the coverage breakdown and a sample
and writes nothing; `DRIVER_ROUTES_FOLDER_ID` retargets the folder. Shares its Sheets machinery with
§28 and §29 via `service/sheet-export.js`.

### Two demand signals, both one row per driver

| | **B2C** — `businessDataset.DriverRoutes` | **B2B** — `businessDataset.DriverNotificationCities` |
|---|---|---|
| What it means | routes the driver demands for B2C trips | cities the driver asks to be notified about |
| Grain | one row per driver | one row per driver |
| Size | 137,383 drivers | 385,563 drivers |
| Shape | `preferedCity`, `route1..route10` (`"From_To"`) | `city1..city5` |

⚠ **B2B values are single CITIES, not from→to routes** — there is no direction to report on that side.

### ⚠ Column order IS the rank — no sorting happens here

Both tables already store the driver's current top five in column order, most recent first, so
`route1..route5` and `city1..city5` are read **verbatim**. There is no `createdAt` to sort on, no
tie-break to invent, and no ordering decision for this export to get wrong. Do not add one.

### ⚠ Deliberately NOT `production.driverRoutes`

`businessDataset.DriverRoutes` is *derived from* the production table and is the sorted,
one-row-per-driver form of it. The production table is a raw **event log** — 875,726 rows over
429,619 `routeId`s with `operationType` in create / created / update / delete — which must be deduped
per `routeId` and filtered for deletes before it means anything (200,085 route IDs carry a delete;
`active` is useless for detecting them, since 191,988 of those delete rows still say `active = TRUE`).

An earlier version of this export read the production table directly and applied its own
oldest-five ordering. It was replaced on purpose. **Do not "fix" it back.**

⚠ `businessDataset.DriverRoutesCurrent` is also not used: despite the name it never processes
deletes, so 177,129 of its 406,646 `routeId`s are routes production has already removed.

### Population and coverage

Every driver appearing in **either** table. A driver with only one side gets a row with the other
side blank; a blank cell means the driver has nothing in that slot, never a lookup failure.

| | Drivers |
|---|---|
| Total rows | 390,176 |
| With at least one B2C route | 136,822 |
| With at least one B2B city | 385,563 |
| With both sides populated | 132,219 |
| With a B2C preferred city | **23,646 (only 17% of the 137,383)** |

`preferedCity` is sparse by nature, not broken — which is why it is one context column rather than
the basis of the B2C side.

### Text quality

⚠ **Raw user input, not canonicalised.** `Delhi` / `New Delhi` / `delhi` stay distinct, and some
values are Devanagari (`दिल्लीएयरपोर्ट_चंडीगढ़`). A few are not places at all — one driver has an
Instagram URL in `route1`. The notification cities are mostly clean: of 1,797,995 non-empty cells only
1,206 contain a digit and 148 are pure pincodes.

B2C routes are stored as `"From_To"` and rendered by turning the **first** underscore into ` -> `,
anchored with `REGEXP_REPLACE(r, r'^([^_]*)_', r'\1 -> ')`. A plain `REPLACE` would also split a drop
side containing one (`"Delhi_Yamunanagar, Chandigarh"`). Verified across all 545,953 non-empty
`route1..route5` cells: 545,945 hold exactly one underscore, 8 hold more (0.0015%, where the split can
land wrong, e.g. `"current_location_Delhi"`), and **none** hold zero — so the rule is effectively
exact.

### Note on the sheet grid (fixed here, applies to every bulk export)

Sheets enforces its **10,000,000-cell cap against the intermediate grid**, not just the final one. A
freshly created spreadsheet is 1,000 × 26, so growing it to 390,178 rows *before* narrowing it to 13
columns is rejected at 10.14M even though the target is only 5.07M. `writeGrid()` in
`service/sheet-export.js` therefore resizes in two steps — **shrink, then grow** — which keeps the
intermediate no larger than either endpoint. This only bites above ~385k rows, which is why §28 and
§29 never hit it.

---

## 31. Financial-year metric export (`service/finance-fy-export.js`)

`npm run finance:fy -- 2025` writes **31 CSVs, one per metric**, into the Drive folder
`Finance/FY <year>` and a local FY summary at `out/finance/FY<yy>-<yy>_summary.csv`.
`FINANCE_FY_DRY=true` writes locally and uploads nothing. Folder ids are mapped in `FY_FOLDERS`;
add a row there for a new year.

Per-metric file shape, matching the pre-existing FY 2026-27 folder exactly:

```
Date,Month,Value
2026-03-01,March 2026,350499.00     <- daily rows, ascending inside the month
,March 2026 TOTAL,10855420.00       <- one TOTAL row per month, blank Date
```

Month blocks run **newest first** (March 2026 … April 2025), full calendar months, zero-filled,
2 dp. A complete year is 365 days + 12 TOTAL rows = 377 rows. Uploads replace the file in place, so
URLs stay stable across re-runs.

### The one rule for revenue and GST

Confirmed to the rupee on every stream against the existing FY 2026-27 files:

```
Revenue = gross Collection / 1.18          GST = Revenue * 0.18
```

`Total Revenue` sums the four revenue-bearing streams only — subscription, booking, suvidha
**service charge**, lead. Wallet top-ups and the suvidha tax pass-through are **not** revenue.

### Metric definitions

| Metric | Source | Formula |
|---|---|---|
| Collection | `v_collection_daily` | `SUM(amount)`, all categories |
| Subscription / Wallet / Others / Suvidha Collection | `v_collection_daily` | `SUM(amount)` for that `category` |
| **Booking Collection** | `businessDataset.Wallet` | `type='debit' AND category='booking'` |
| Suvidha Tax Collection | `v_collection_daily` | `SUM(suvidhaTaxPayments)` |
| Suvidha Service Charge Collection | `v_collection_daily` | suvidha collection − suvidha tax |
| Lead Collection (gross, feeds Lead Revenue) | `v_lead_model_daily` | `lead_revenue` |
| *Revenue (each stream)* | — | that stream's collection `/ 1.18` |
| *GST (each stream)* | — | that stream's revenue `* 0.18` |
| Wallet Consumption | `businessDataset.Wallet` | all `type='debit'` |
| Booking / Suvidha / Misc Wallet Consumption | `businessDataset.Wallet` | debit of `booking` / `suvidha` / `others` |
| Lead Wallet Consumption | `v_lead_model_daily` | `lead_wallet_spend` |
| Marketing / Google Ads / Influencer | `v_expense_daily`, falling back to `production.expenses` | see below |
| Tech Expenses | `v_tech_expense_daily` | `total_tech_expense` |
| Google Cloud | `v_tech_expense_daily` | `google_cloud` |
| Tools & Platform | `v_tech_expense_daily` | `total_tech_expense − google_cloud` |
| Total Expenses | — | marketing + tech |
| Driver Wallet Balance | `reporting.ReportMetrics` | stored `driver_wallet_balance` per `reportDate` |

### ⚠ Three definitions that look obvious and are wrong

Each was tested against the FY 2026-27 files and rejected on the numbers. Do not "fix" them back
without re-running that comparison:

- **Booking Collection is not `businessDataset.TripsConfirmed`** — 38 of 122 days differ. It is the
  wallet booking debit, i.e. numerically the *same series* as Booking Wallet Consumption.
- **Suvidha Tax Collection is not `v_collection_daily.suvidhaTax`** — 121 of 122 days differ, because
  that column also carries the wallet-side tax. It is `suvidhaTaxPayments` (Payments side only).
- **Suvidha Revenue is not `v_suvidha_daily.net_revenue`** — 3× too small. It is the suvidha service
  charge collection `/ 1.18`, like every other stream.

### ⚠ Two marketing tables that do not overlap

`expenses.marketingExpense` (behind `v_expense_daily`) starts **2026-04-01**. The legacy
`production.expenses` ran **2025-07-24 → 2026-01-04** and then stopped. FY 2025-26 marketing spend
exists **only** in the legacy table — ₹33,12,676 ads + ₹6,91,000 influencer — so reading the view
alone reports the whole year as zero. The export prefers the view and falls back to the legacy table;
because the ranges are disjoint this cannot double-count. Note the legacy table holds **raw daily**
amounts while the view is monthly-averaged.

### ⚠ Expense views are monthly-averaged, so daily values move

Both `v_expense_daily` and `v_tech_expense_daily` spread a month's spend across its days
(`sum(month) / mtd`). Daily figures therefore change retroactively as expense rows land — this is the
Appendix's "monthly-averaged expenses" quirk. Only the **monthly totals** are stable; the daily
distribution is not. Re-generating FY 2026-27 today reproduces every non-expense metric but shifts
the expense series (sum within 2–19%, individual days by more).

### ⚠ Driver Wallet Balance has no reconstructable history

The authoritative source, `production.currentDriverBalance`, is a **live current-state table with no
history** (see `reports/driver-wallet-balance.js`). The only historical record is the daily rollup's
stored `driver_wallet_balance` metric in `reporting.ReportMetrics`, which begins **2026-05-17** — so
FY 2025-26 has none and the file is all zeros. Reconstructing the balance as cumulative wallet
credits − debits was tried and **overstates it ~2.5×** (₹116cr against a true ₹47cr over the same
window), so it is deliberately not used.

### FY 2025-26 coverage — a zero usually means "not recorded yet"

Each source started at a different time, so most zeros are absence of data, not absence of activity.
The run prints `days with data` per metric for exactly this reason.

| Metric group | FY total | Days with data |
|---|---|---|
| Collection | ₹5,54,42,471 | 365/365 |
| Subscription Collection / Revenue / GST | ₹3,88,94,616 / ₹3,29,61,539 / ₹59,33,077 | 365/365 |
| Wallet Collection | ₹1,31,28,329 | 258/365 |
| Booking Collection / Revenue / GST | ₹43,02,954 / ₹36,46,571 / ₹6,56,383 | 218/365 |
| Suvidha Collection (Tax + Service Charge) | ₹34,15,761 (₹26,90,475 + ₹7,25,286) | 54/365 |
| Others Collection | ₹3,765 | 47/365 |
| Total Revenue / Total GST | ₹3,72,22,759 / ₹67,00,097 | 365/365 |
| Wallet Consumption (Booking/Suvidha/Misc) | ₹57,26,218 (₹43,02,954 / ₹9,44,126 / ₹4,79,138) | 227/365 |
| Marketing (Google Ads + Influencer) | ₹40,03,676 (₹33,12,676 + ₹6,91,000) | 160/365 |
| **Lead Revenue / GST / Wallet Consumption** | **₹0** | **0/365** — panel launched 2026-08-11 |
| **Tech / Google Cloud / Tools & Platform** | **₹0** | **0/365** — `expenses.techExp` starts 2026-04-01 |
| **Driver Wallet Balance** | **₹0** | **0/365** — no stored history before 2026-05-17 |

Eleven internal identities are checked after every run and all hold for FY 2025-26, e.g.
`Collection = Subscription + Wallet + Others + Suvidha`,
`Total GST = Total Revenue × 0.18`,
`Wallet Consumption = Booking + Suvidha + Lead + Misc`,
`Booking Collection = Booking Wallet Consumption`.

**Subscription Advance is not produced by the FY export**, which has no way to reconstruct it — it
comes from the live `production.drivers` table. The daily refresh does write it, as an accumulating
`Subscription_Advance.csv`, from 2026-08 on (see below).

---


### Daily refresh (`service/finance-daily.js`)

`npm run finance:daily` rebuilds the **current month** in both places the numbers live, from a single
query so they cannot drift apart:

1. the 36 metric CSVs in `Finance/FY <year>/<Month>/`
2. that month's column in the **Cabswale Financials Monthly** spreadsheet
   (`1a05u15wdEPIMmR0n6ZG8mpeGpWqQOt9RwrC9UsPFI2k`, tab `Monthly Metrics`)

`npm run finance:daily -- 2026-07` targets a specific month; `FINANCE_DAILY_DRY=true` prints the plan
and writes nothing. Runs inside the **04:00 IST job** (`function.js`), so neither output is ever more
than a day behind. Re-running is idempotent — the month is rebuilt from source each time.

**⚠ Data goes up to YESTERDAY IST, never today.** Today is still accumulating, so including it would
make figures fall as often as they rise. Days after yesterday are written as `0.00` so each file still
spans the full calendar month.

**⚠ A no-argument run also closes out the PREVIOUS month for the first 3 days of a new month**
(`CARRY_DAYS` / `monthsInScope()`), and this is what keeps a month from losing its final day. Because
data stops at yesterday, the last run that sees August is the 31 Aug one, which reads only through the
30th; on 1 Sep the month rolls to September, whose `readTo` (31 Aug) precedes its `from` (1 Sep), so
that run logs "month has not started yet" and writes **nothing at all** — leaving August frozen a day
short, permanently, since every later run targets September. Found 2026-09-01, when the August column
and CSVs still stopped at 30 Aug and were rebuilt by hand with `npm run finance:daily -- 2026-08`.
Three days rather than one so a single failed 04:00 run does not lose the month-end again. Re-running
a settled month is free (pure overwrite from source); `Subscription_Advance.csv` is the exception and
accumulates, so a carry-back run only fills days still missing from it. **Each month is isolated: a
per-month failure comes back in the returned `failed` array instead of throwing — alert on that
array.** An explicit month argument still refreshes only that month.

**⚠ A NEW MONTH CREATES ITS OWN COLUMN AND FOLDER — no human ever adds them.** On the 1st the new
month has no complete day yet, so there is nothing to write, but the run still builds the empty
structure before returning: the month's column in the sheet and its folder in `Finance/FY <year>/`.
The figures start landing the next day.

| What | How it is created |
|---|---|
| The month's **column** in *Cabswale Financials Monthly* | `ensureMonthColumn()`. Row 1 runs **newest first** — A is the metric labels, B the latest month, older months to the right — so a new month is **inserted at B**, not appended. Position is computed from the parsed headers (immediately left of the first older month), so a backfilled month lands in its right place too. Inserted with `inheritFromBefore:false` so it takes its formatting from the month it displaced; with `true` it would inherit the label column A and every figure would land unformatted. Header text is the full `September 2026` form. |
| The month's **folder** under `Finance/FY <year>/` | `findFolder()` — already created on demand, unchanged. |
| The **FY folder** itself, each 1 April | `fyFolderFor()`. `FY_FOLDERS` is now only a cache of known ids; an unlisted FY is found by scanning the Finance folder for a name carrying the right **year pair**, and created as `FY <y> - <y+1>` if absent. The three existing folders are spelled three different ways (`FY 2024 -2025`, `FY 2025 - 2026`, `FY 2026 -2027`), which is why the match is on the year pair and never on an exact string. Previously an unlisted FY threw `no Drive folder mapped for FY …` and the job died every 1 April until the map was edited by hand. |

**⚠ A month header is a DATE, not text.** Every header cell holds the 1st of its month as a Sheets
serial under a `mmmm yyyy` DATE format (checked 2026-09-01: `C1` = 46235 = "August 2026",
right-aligned). A new column is written the same way — `monthHeaderCell()` — because a plain string
renders identically but is a different type, left-aligned and invisible to anything reading row 1 as
dates. The header *matchers* read the formatted value, so both forms are found either way.

Inserting a **duplicate** month column is the one failure that would corrupt the sheet, so two
matchers must both miss before a column is created: the header parser (`monthKeyOf`, which
understands `Apr 2026` and `March 2026` alike) and the older loose match on first-three-letters +
year, which catches a decorated header like `Aug 2026 (final)`. Verified 2026-09-01: the sheet holds
no formulas (checked `A1:C55`), so shifting columns cannot break a reference.

The per-month **spreadsheets** of the bulk exports (`sheet:b2c-trips`, `sheet:b2c-calls`) were
already self-creating — `openOrCreate()` in `service/sheet-export.js` makes the month's file the
first time it is exported. A month with no rows yet is skipped with a warning rather than given an
empty spreadsheet, and picked up on the next weekly run.

---

### Back-filling a past financial year (`service/finance-sheet-backfill.js`)

```
npm run finance:backfill -- 2025                            FY 2025-26 → its 12 sheet columns
FINANCE_BACKFILL_DRY=true    npm run finance:backfill -- 2025   print the plan, write nothing
FINANCE_BACKFILL_FORCE=true  npm run finance:backfill -- 2025   also overwrite cells that hold a value
FINANCE_BACKFILL_CREATE=true npm run finance:backfill -- 2025   also add a column the sheet lacks
```

Fills a whole FY's columns from the metric CSVs already in that year's Drive folder. Run once on
2026-09-01 for **FY 2025-26**, whose twelve columns (`Apr 2025` … `March 2026`, sheet columns S→H)
were entirely empty: **372 cells written**, 31 rows × 12 months.

**⚠ It reads the Drive CSVs and recomputes nothing.** The FY folder is the published record of that
year; re-deriving those months from BigQuery could quietly disagree with it, since several metrics
come from live tables that have since moved on (Subscription Advance, Wallet Balance). The year files
are already grouped into month blocks, each closed by `,<Month YYYY> TOTAL,<v>` — or `MONTH-END` for
the stock metrics, which must never be summed — so the script takes those published closing rows
rather than re-adding the daily column. A block with no
closing row falls back to summing (flows) / last non-zero (stocks) and says so in the output.

**Verified before writing**, all 21 metrics whose FY totals are documented in §"FY 2025-26 coverage"
above: each one's 12 monthly values sum to the published total to the rupee (Collection ₹5,54,42,471,
Total Revenue ₹3,72,22,759, Total GST ₹67,00,097, Wallet Consumption ₹57,26,218, Marketing
₹40,03,676, …), and `Collection = Subscription + Wallet + Others + Suvidha` holds in all 12 months.

**Non-empty cells are kept** unless `FINANCE_BACKFILL_FORCE=true`, so a re-run writes 0 cells and a
hand-typed figure is never silently replaced. Rows are matched by their column-A label exactly as the
daily job does — a moved row is skipped, not overwritten. `Subscription Advance` (row 51) has no CSV
before 2026-08 and is left blank. **A zero in these columns means the metric was not being recorded
yet**, not that nothing happened: Suvidha has 2 months of data out of 12, Booking 8, Google Ads 5,
Wallet Balance 0 (no stored history before 2026-05-17) — the coverage table above is the reference.

**⚠ A month with no column is SKIPPED, not created** (unless `FINANCE_BACKFILL_CREATE=true`).
Creating columns belongs to the daily job, for months that are just starting; a *past* month with no
column is normally one that predates the business, and inventing one would add an empty column nobody
asked for. FY 2024-25 is the case in point: the sheet has no April/May/June 2024 columns and there is
no data for those months either.

#### FY 2024-25, done 2026-09-01 — the folder was empty and had to be generated first

The `FY 2024 -2025` Drive folder contained **zero files**, so there was nothing to read. It was
generated with `npm run finance:fy -- 2024` (36 CSVs, the same command that produced the other
years), then the sheet was filled from it — **279 cells**, 31 rows × 9 months.

**Only nine of the twelve months are in the sheet, and the data itself starts in August 2024:**

| Months | Column | What is there |
|---|---|---|
| Apr–Jun 2024 | *no column* | No data either (all metrics 0.00) — skipped, nothing added |
| Jul 2024 | AB | Column exists, every metric 0.00 — written as zeros |
| Aug 2024 – Mar 2025 | AA → T | Real figures |

**Only five metrics are non-zero for the whole year**, because nothing else was being recorded yet:
Collection ₹1,02,47,222 · Subscription Collection ₹1,02,47,202 · Others Collection ₹20 · Total =
Subscription Revenue ₹86,84,069 · Total = Subscription GST ₹15,63,133 (224 days with data out of
365). Booking, Suvidha, Lead, wallet consumption, every expense line and Wallet Balance are all
genuinely zero across FY 2024-25 — the products and feeds did not exist. Verified after writing: the
sheet's Aug 2024 → Mar 2025 row sums equal those FY totals exactly.

The sheet contract (`ROW_MAP`, the column matcher, `ensureMonthColumn`) is **imported from
`service/finance-daily.js`, never re-declared** — one owner, or a renamed row would be honoured by
one script and ignored by the other.

**The sheet is fed by these CSVs.** Verified 2026-08-26: 30 of 31 cells in the sheet's August column
equalled that metric's closing row in the August folder exactly. The job therefore writes both from
one read.

### Subscription Advance (row 51) — maintained from August 2026 on

The unexpired portion of subscriptions **recharged during the month**, as of the run date: a driver
who recharges a 30-day plan on 20 Aug has 24 days left on 26 Aug, so `549 × 24/30` is advance —
money taken for service not yet delivered.

```
SUM(membershipAmount × daysRemaining ÷ planDuration)
  FROM production.drivers
 WHERE membershipActive
   AND membershipAmount IN (549, 999)      -- the 1-month and 3-month plans
   AND membershipAmount > 0
   AND membershipStartDate within the month, and ≤ as-of
   AND membershipEndDate > as-of
   AND driverId NOT IN businessDataset.TestingDriverId
```

Verified against the published August figure of **₹10,28,670**: this formula **brackets** it —
₹10,10,172 as of 21 Aug and ₹10,45,850 as of 22 Aug. It does not tie exactly, and cannot, for the
reason below.

⚠ **`production.drivers` is a LIVE current-state table.** It holds only each driver's *current*
membership, so yesterday's figure cannot be recomputed today — the same drift `CLAUDE.md` warns about
for that table. `businessDataset.DriversMembershipHistory` is **not** a substitute: it held only
**14 paid memberships (₹8,586)** starting in Aug 2026 against an actual figure near ₹10 lakh.

⚠ **Consequently `Subscription_Advance.csv` is ACCUMULATED, never rebuilt.** Every run reads the
existing file, carries all previously written days forward, and fills in only the as-of day. Rewriting
it the way the other 36 files are rewritten would erase the history permanently. It closes with
`MONTH-END` (a balance, not a sum), so it behaves like `Driver_Wallet_Balance` for parsing.

⚠ **Only from 2026-08 on.** `SUBSCRIPTION_ADVANCE_FROM` gates it: earlier month folders deliberately
have **no** `Subscription_Advance.csv` (April–July keep 36 files; August has 37), and for an earlier
month the job skips row 51 with a warning rather than overwriting the manual value.

**⚠ Six sheet rows are never written** — nothing in the warehouse produces them, and they are
maintained by hand: `Vendor Advanced Collection` and the five `Rahul …` rows.
The job also **verifies each row's label in column A before writing it** and skips (with a warning)
any row whose label has moved, rather than writing a number into the wrong metric.

`Wallet Balance` (row 50) IS written, as a stock: the month's figure is the **latest** value, not a
sum. It and `Driver_Wallet_Liability` close their CSV with `MONTH-END` rather than `TOTAL`.

The month's column is located by **matching the header text**, not a hard-coded letter, and tolerates
the sheet's abbreviations (`Apr 2026` vs `April 2026`).

### ⚠ Two defects this work exposed — both fixed, both worth remembering

**1. The `bal` CTE fanned out and doubled every month TOTAL.** `reporting.ReportMetrics` is keyed by
`(reportDate, reportName, metricKey)`, and `driver_wallet_balance` is stored under **two** reportNames
— `driver_wallet_balance` and `year_progress` — from 2026-05-17. Joining it without aggregating
returned **two rows per date**, doubling every one of the 36 files. Symptom to recognise: duplicate
daily rows and a TOTAL exactly 2× the sum of the visible days. Fixed with `GROUP BY reportDate`; the
job now also **refuses to write** if the query returns duplicate dates.

> Blast radius was nil: the FY 2025-26 upload predates 2026-05-17 entirely (0 ReportMetrics rows in
> that window), and regenerating it after the fix produced **31/31 byte-identical files**. The Drive
> FY 2026-27 files were the originals, never overwritten by this exporter.

**2. `Others Collection` double-counted lead deposits.** Lead panel deposits (₹5,000 each, from
2026-08-12) are booked into `Payments category='others'` **and** reported separately as
`Lead_Deposit_Collection`. Counting both inflated the metric ~180×: through 2026-08-23 raw `others`
was ₹2,61,446, of which ₹2,60,000 was 52 deposits — leaving the ₹1,446 the published sheet actually
showed. Netting the deposits off reproduces **1,446** exactly, and leaves Apr–Jul unchanged at
**3,738**. FY 2025-26 is unaffected (the lead panel launched after that year ended).

### The five metrics beyond the core matrix

Now derived too, so all 36 files refresh daily. Definitions verified exactly against the pre-existing
FY 2026-27 files:

| Metric | Definition |
|---|---|
| `Wallet_Top_up` | `businessDataset.Wallet`, `category='walletTopUp'` |
| `Leads_Sold_count` | `v_lead_model_daily.lead_purchases` |
| `Lead_Collection` | `v_lead_model_daily.lead_revenue` (gross) |
| `Lead_Deposit_Collection` | `v_lead_model_daily.lead_new_deposits × 5,000` |
| `Driver_Wallet_Liability` | stored `driver_wallet_balance`, **only from 2026-08-17** |

⚠ `Driver_Wallet_Liability` is the balance card **as redefined on 2026-08-17** (`SUM(balance)` where
`balance > 0`, test drivers excluded). Before that date the redefined figure did not exist, so it is
deliberately left null rather than back-filled with the old-definition balance — which also
reproduces the original file (₹1,09,78,013 on 2026-08-17).

### Metrics `finance:fy` does not produce

The FY folders hold **36** metric files while `finance-fy-export.js` derives only **31**. The other five,
with the definitions confirmed against the FY 2026-27 files should they ever be needed:
files should they ever be needed:

| Metric | Definition | Verified |
|---|---|---|
| `Wallet_Top_up` | `businessDataset.Wallet`, `category='walletTopUp'` | exact match |
| `Leads_Sold_count` | `v_lead_model_daily.lead_purchases` | exact match |
| `Lead_Collection` | `v_lead_model_daily.lead_revenue` (gross) | exact match |
| `Lead_Deposit_Collection` | `v_lead_model_daily.lead_new_deposits × 5,000` | matches (₹5,000 = `DEPOSIT_AMOUNT`) |
| `Driver_Wallet_Liability` | post-2026-08-18 liability card | **only 4 days stored (17–20 Aug)** — not reconstructable |

### ⚠ Two block-closing suffixes, not one

Each month block ends with a closing row, and **which suffix it uses depends on whether the metric is
a flow or a stock**:

| Metric type | Closing row | Why |
|---|---|---|
| Flow (collections, revenue, GST, expenses …) | `,<Month> TOTAL,<sum>` | the month's sum |
| **Stock** (`Driver_Wallet_Balance`, `Driver_Wallet_Liability`) | `,<Month> MONTH-END,<value>` | summing a daily balance would be meaningless |

Any code that parses these files must strip **both** suffixes when deriving the month. Stripping only
`TOTAL` makes the two stock metrics' closing rows look like a distinct month — during this work that
produced 10 month groups instead of 5 before it was caught. `monthKey()` handles both.

Verified after the split: `Collection`, `Total_Revenue`, `Suvidha_Tax_Collection` and
`Driver_Wallet_Balance` each reconstruct **byte-identically** (158 rows) when their five month files
are concatenated.

---

## 32. B2C call export (`service/b2c-calls-sheet.js` + `reports/sql/analysis/b2c_calls_monthly.sql`)

`npm run sheet:b2c-calls` writes **one Google Sheet per calendar month** into the Drive folder
`186g_qIReMOdfB86m7DhpI_4__rYsqIwT` ("B2C Calls"), named `B2C Calls <YYYY-MM>` with a single tab
named `<YYYY-MM>`. Row 1 is a caveat banner, row 2 the headers, then **one row per call**, 7 columns.

`B2C_CALLS_DRY=true` prints the month plan and writes nothing; `B2C_CALLS_MONTHS=2026-05,2026-06`
limits the run; `B2C_CALLS_FOLDER_ID` retargets the folder. Each run rewrites its month's tab in
full and reuses the existing spreadsheet by name, so URLs stay stable. Shares its Sheets machinery
with §28–§30 via `service/sheet-export.js`.

| # | Column | Source |
|---|---|---|
| 1 | Call ID | `businessDataset.B2cCalls.callId` (row key) |
| 2 | Trip ID | `production.realTimeCall.tripId`, joined on `callId` |
| 3 | Driver ID | `businessDataset.B2cCalls.driverId` |
| 4 | Customer ID | `businessDataset.B2cCalls.customerId` |
| 5 | Call Date | `businessDataset.B2cCalls.createdAt` |
| 6 | Trip Created Date | `production.trips`, `IFNULL(DATE(createdAtTimestamp,'Asia/Kolkata'), createdAt)` |
| 7 | Transcript | `JSON_VALUE(businessDataset.B2cCalls.transcript)` |

### Three tables, because no single one carries everything

| Table | Provides | Note |
|---|---|---|
| `businessDataset.B2cCalls` | call, driver, customer, transcript | 403,335 rows, 2025-11-26 … 2026-08-25. **Has no tripId.** |
| `production.realTimeCall` | the only `callId → tripId` bridge | joins **100%** of B2cCalls rows on `callId` |
| `production.trips` | the trip's creation date | |

### ⚠ Bucketed on the TRIP's creation date, not the call date

A June call on a May trip lands in the **May** sheet. Both dates are exported so either view is
available, but the monthly split follows the trip — which is also why a call whose trip has no
creation date cannot be placed at all.

### ⚠ Calls with no resolvable trip are dropped

By request, and there are two distinct causes:

| Reason | Calls |
|---|---|
| `callId` exists in `realTimeCall` but carries **no tripId** | 9,462 (2.3%) |
| Has a `tripId`, but that trip is **not in `production.trips`** | 1,137 |
| Duplicate `callId` rows collapsed (403,335 rows over 402,065 ids) | ~1,244 |
| **Exported** | **391,492 across 11 months** |

Row counts therefore do **not** tie to `businessDataset.B2cCalls`; that is intended. Switching the
inner `JOIN`s in the SQL to `LEFT JOIN`s would keep those rows with blank cells instead.

`B2cCalls` holds duplicate `callId`s, so the query applies
`QUALIFY ROW_NUMBER() OVER (PARTITION BY callId ORDER BY createdAt) = 1` — without it a call could be
counted twice.

### ⚠ Transcript is a JSON column holding a plain string

Not an object and not an array — verified, **zero** rows are JSON arrays. `JSON_VALUE` unwraps it to
the raw conversation text: `ड्राइवर: …` / `कस्टमर: …` lines separated by newlines, mostly Hindi in
Devanagari. Using `TO_JSON_STRING` instead would keep the surrounding quotes and turn every newline
into a literal `\n`.

Lengths: p50 **339** characters, p99 **4,871**, max **76,707**. A Google Sheets cell caps at
**50,000**, so the 8 transcripts above that are truncated by the export script with a visible
`…[truncated]` marker — the SQL keeps the full value for any other consumer. **22,675 of 403,335
calls have no transcript at all**; those cells are blank, which means "none stored", not "empty
conversation".

### Monthly volumes (by trip creation month)

| Month | Calls | | Month | Calls |
|---|---|---|---|---|
| 2025-10 | 13 | | 2026-04 | 49,083 |
| 2025-11 | 113 | | 2026-05 | 51,499 |
| 2025-12 | 45,458 | | 2026-06 | 38,923 |
| 2026-01 | 76,698 | | 2026-07 | 4,824 |
| 2026-02 | 60,637 | | 2026-08 | 13,376 |
| 2026-03 | 50,868 | | **Total** | **391,492** |

The largest month is ~77k rows × 7 columns ≈ 537k cells, far inside the 10M per-spreadsheet cap, so
unlike §28 this export does not need splitting for size — the monthly split is purely for usability.

---

## 33. Lead purchase export (`service/lead-purchase-sheet.js` + `reports/sql/analysis/lead_purchases.sql`)

`npm run sheet:leads` writes **two** Google Sheets into the Drive folder
`1mh5UlK0gIwFkGMGeS6XJIQseegfGHq8A` ("Leads Purchase"). This section covers the first,
**`Lead Purchases`** (tab `Purchases`); §34 covers `Lead Vendors`. Row 1 is a caveat banner, row 2
the headers, then **one row per lead a driver paid for**, 8 columns, newest purchase first.

`LEADS_DRY=true` prints the plan and row counts and writes nothing; `LEADS_FOLDER_ID` retargets the
folder. Each run rewrites both tabs in full and reuses the existing spreadsheets by name, so the
URLs stay stable. Shares its Sheets machinery with §28–§30 and §32 via `service/sheet-export.js`,
and is refreshed weekly by §35.

| # | Column | Source |
|---|---|---|
| 1 | Trip ID | `businessDataset.LeadPayments.tripDetails_tripId` (row key) |
| 2 | Trip Created At (IST) | `production.trips.createdAtTimestamp`, joined on `tripId` |
| 3 | Pickup | `INITCAP(LOWER(TRIM(LeadPayments.tripDetails_customer_pickupCity)))` |
| 4 | Drop | `INITCAP(LOWER(TRIM(LeadPayments.tripDetails_customer_dropCity)))` |
| 5 | Purchased By Driver ID | `LeadPayments.driverDetails_id` |
| 6 | Purchased By Driver Name | `LeadPayments.driverDetails_name` |
| 7 | Purchase Date Time (IST) | `LeadPayments.paymentDetails_at` |
| 8 | Purchase Cost (INR) | `LeadPayments.amount` |

Column 6 is not in the original spec; it is carried because a sheet keyed only on a 28-character
Firebase push id is unreadable, and the name is already on the same source row.

### Population — PAYMENT-BACKED, never the `leadAssigned` flag

`businessDataset.LeadPayments WHERE paymentDetails_status = TRUE` — the money actually moved. This
is the same definition `reports/lead-model.js` switched its funnel to on 2026-08-21, after
`production.trips.leadAssigned` was found `TRUE` on 22 trips with no successful payment row.
Using the flag instead would overstate sales by ~10% and could never tie to lead revenue.

⚠ **Three different numbers exist for "leads sold"** — see the header of
`reports/sql/analysis/sold_leads_detail.sql` before reconciling this sheet against anything else.
This file is the `paid` one.

### One row per payment row, deliberately un-deduped

As of 2026-08-31 the source is exactly 1:1 with trips — 629 paid rows over 629 distinct `tripId`s,
zero duplicates — so no collapsing is applied. If a second paid row ever appears for one trip it
shows up here as a second row. That is correct for an audit sheet: a double-charge must be visible,
not silently `MAX()`'d away.

### The trip datetime needs a join

`LeadPayments` carries the trip's cities inline but **not** its creation time, so `production.trips`
is joined for that one column. All 629 paid rows resolve to a trip and all 629 carry a
`createdAtTimestamp`, so the join drops nothing today. It is an **INNER** join on purpose: a
purchase whose trip has vanished has no trip datetime to report and is a data bug worth noticing.

### ⚠ Purchase Cost is what was paid, not what was listed

`LeadPayments.amount` is the **GROSS** amount the driver actually paid. It is **not**
`production.trips.leadPrice`, the advertised list price — the two can differ.

### ⚠ Cities are raw customer input

`INITCAP(LOWER(TRIM(…)))` normalises only the **casing** (`DELHI`, `delhi` → `Delhi`), exactly as
`sold_leads_detail.sql` does. It does **not** canonicalise places: `Delhi` and `New Delhi` stay
different values, Gurugram / Noida / Faridabad stay separate from Delhi despite being one travel
market, and a few values are in Devanagari and can never match their Latin twins.

### Scale

The lead panel launched **2026-08-11**, so nothing exists before then. As of 2026-08-31: **629
purchases** by **66 drivers**, **₹28,624** total, spanning 2026-08-12 17:52 → 2026-08-30 17:39 IST.
A small row count here is the real state of the panel, not a broken export.

---

## 34. Lead vendor export (`service/lead-purchase-sheet.js` + `reports/sql/analysis/lead_vendors.sql`)

The second sheet written by `npm run sheet:leads`: **`Lead Vendors`** (tab `Vendors`), **one row per
driver on the lead-buying panel**, 6 columns, most leads first.

| # | Column | Source |
|---|---|---|
| 1 | Vendor ID | driver id (row key) — the union population below |
| 2 | Vendor Name | `driverDetails_name`, preferring the deposit row, falling back to a payment row |
| 3 | Vendor Joining Date | `DATE(production.drivers.createdAt, 'Asia/Kolkata')` |
| 4 | Leads Purchased | `COUNT(DISTINCT tripDetails_tripId)` over paid `LeadPayments` |
| 5 | Total Amount Spent (INR) | `SUM(LeadPayments.amount)` over paid rows |
| 6 | Last Purchase Lead Date Time (IST) | `MAX(LeadPayments.paymentDetails_at)` |

Column 2 is not in the original spec, carried for the same readability reason as §33's driver name.

### Who counts as a vendor — the UNION of two populations

| Source | Meaning | Count (2026-08-31) |
|---|---|---|
| `businessDataset.LeadAdvanceDeposit` | paid the ₹5,000 advance deposit and entered the panel | 66 |
| `businessDataset.LeadPayments` (paid) | has actually bought at least one lead | 66 |
| **Union** | **the sheet** | **67** |

The two sets are almost identical but not quite: **1 buyer has no deposit row** and **1 depositor
has never bought**. Taking the union guarantees every row of §33 has a vendor here. Using the
deposit table alone would silently drop a buyer; using the payments table alone would hide the
depositor who paid ₹5,000 and never converted — the single most interesting row on the sheet.

### ⚠ `Vendor Joining Date` is the APP SIGNUP date, not the panel-join date

`production.drivers.createdAt` — when the driver joined CabsWale. Chosen deliberately on
2026-08-31; the panel-join date lives in `LeadAdvanceDeposit.createdAt` if it is ever wanted
instead. All 67 vendors exist in `production.drivers`; **one has a NULL `createdAt`** and its cell
is blank. Signup dates run back to 2025-03 while the panel opened 2026-08, so the gap between
columns 3 and 6 is often more than a year — that is real, not an error.

### ⚠ The ₹5,000 deposit is not "amount spent"

It is a **refundable float**, not lead spend, and is excluded from column 5.
`reports/lead-model.js` tracks that float separately as a headline metric.

### ⚠ A vendor showing 0 leads is real

They hold a deposit and have never bought. Total Amount Spent reads 0 and Last Purchase is blank —
this is not a failed join. One such vendor exists as of 2026-08-31.

### Reconciliation guard

The two sheets are cut from the same population, so their totals **must** tie:
`SUM(Leads Purchased)` = §33's row count, and `SUM(Total Amount Spent)` = §33's cost total.
`syncLeadSheets()` asserts exactly that on every run and prints a loud
`! RECONCILIATION MISMATCH` if the two queries ever drift. Both currently read **629 leads /
₹28,624**.

---

## 35. Weekly sheet refresh (`service/weekly-sheets.js`)

`npm run sheet:weekly` refreshes **all nine bulk exports in one pass**: §33+§34 (lead purchases and
vendors), §28 (B2C trips), §32 (B2C calls), §29 (B2B calls by route), §40 (subscription usage by
driver + cycle), §39 (GST summary + working papers), the Suvidha per-service month sheets
(SUVIDHA_LOGIC.md §11), §38 (customer data) and §30 (driver routes).

⚠ **§39's `gst` scopes ITSELF and takes no month argument**, unlike the per-month exports: it rebuilds
the whole financial year to yesterday IST on every run, so a new month appears as a new row on the
first Monday inside it. Cheapest export in the job (~3s), hence its place near the front.
In production it is fired by the **`weekly-sheets-trigger`** Cloud Scheduler job — **Mondays 05:30
IST** — against `POST /?type=sheets-weekly` on the `daily-report` function.

`WEEKLY_SHEETS_DRY=true` propagates a dry run into every child export (the queries still run and the
plan still prints; nothing is written). `WEEKLY_SHEETS_ONLY=leads,b2b_routes` runs a subset, which
is how a single failed export is retried without redoing the other six. The same two knobs exist
on the HTTP route as `?months=` and `?only=`.

### ⚠ A separate Cloud Scheduler job, not part of the 04:00 daily run

These exports take minutes and share nothing with the report — no rollup, no PDF, no WhatsApp, and
they read source tables rather than `reporting.*`. Keeping them on their own trigger means a Sheets
or Drive failure can never delay the PDF executives wait on, and a slow report can never delay the
sheets.

### ⚠ Scope — the per-month exports refresh the CURRENT and PREVIOUS IST month only

| Export | Weekly scope | Why |
|---|---|---|
| Lead purchases / vendors | full rewrite | 629 + 67 rows — trivial |
| B2C trips (§28) | current + previous month | all history is ~500k rows |
| B2C calls (§32) | current + previous month | all history is ~390k rows **with transcripts** |
| B2B calls by route (§29) | full rewrite | 57k route rows, a snapshot of current state |
| Suvidha per-service (SUVIDHA_LOGIC.md §11) | current + previous month | one Sheet per service per month; moved here from the 04:00 job 2026-09-07 |
| Customer data (§38) | full rewrite | 324k customer rows, a snapshot cut at yesterday IST |
| Driver routes (§30) | full rewrite | 391k driver rows, a snapshot of current state |

Refreshing every month of trips and calls weekly would blow the function's timeout and burn the
Sheets write quota for no benefit — a trip from March is settled and cannot change. Two months is
what actually moves: the current month is still filling, and the previous month's last days are
still collecting the late-settling columns §28 warns about (a lead sold weeks after the trip, a
second number exchange). Crossing a month boundary therefore also **creates the new month's
spreadsheet automatically** on the first Monday of the month.

To rebuild an older month, run it by hand: `B2C_TRIPS_MONTHS=2026-03 npm run sheet:b2c-trips`.

The month pair is derived from the **IST** day (`istDateString()`), not UTC. Between 18:30 and 24:00
UTC on the last of a month, UTC is still in the old month while IST has already rolled over, and a
UTC-derived pair would refresh the wrong two months.

### ⚠ Every export is isolated

One failing export must not cost the other six their weekly refresh, so each runs in its own
`try/catch`. The HTTP route returns **200 with a non-empty `failed` array** in that case — the thing
to alert on is that array, not the status code. Only a total blow-up reaches the outer catch and
returns 500. The CLI exits non-zero if anything failed.

### Runtime budget

Measured end-to-end on 2026-08-31, a full write run of all five as it then was:

| Export | Rows written | Time |
|---|---|---|
| `leads` | 629 + 67 | 15.9s |
| `b2c_trips` | 24,204 over 2 months | 47.2s |
| `b2c_calls` | 20,436 over 2 months | 140.5s |
| `b2b_routes` | 57,234 | 22.4s |
| `driver_routes` | 391,142 | 358.0s |
| **Total** | | **584.1s** |

`suvidha_drive` joined on 2026-09-07 and `customer_data` (§38) on 2026-09-15; neither is in the
table above. **`customer_data` costs ~115s for the query and row fetch alone** (324k rows, measured
on a dry run), plus ~65 chunked `values.update` calls for the write.

The Cloud Function timeout is **1500s** (`deploy.sh`) and the scheduler's attempt deadline
**1800s**. `driver_routes` was 61% of the old runtime on its own — Sheets writes are chunked at
5,000 rows, so it alone issues ~79 `values.update` calls — and it remains the one to watch as the
driver base grows. With `customer_data` added, the two full-table snapshots together are now the
bulk of the job. **Re-measure the whole run and, if it threatens the budget, split `driver_routes`
(the largest) onto its own trigger rather than shrinking the others** — and note that `b2c_calls`
grows with trip volume too because its rows carry full transcripts.

---

## 36. Route origin list (`reports/sql/analysis/driver_route_origins.sql`)

**"From where do drivers post routes?"** — one row per pickup city, ranked by how many distinct
drivers post from it. Built as the seed list for the app's route pickup picker / "find routes near
me" list, so it is a place list first and a report second.

```
node reports/sql/analysis/export-csv.js driver_route_origins   ->  out/driver_route_origins.csv
```

Ad-hoc analysis: a plain `SELECT`, **never** a `CREATE OR REPLACE VIEW`. `applyViews()` in
`reports/run.js` skips the `analysis/` folder, and this export is on no schedule — re-run it by hand.

### Source — and why it is the raw event log

`production.driverRoutes` (875,726 rows over 429,619 `routeId`s; `operationType`
create/created/update/delete). The two derived tables are both wrong for this question:

| Table | Why not |
|---|---|
| `businessDataset.DriverRoutes` | stores the route as one `"From_To"` **string** per slot — no state column, no timestamp, so it cannot answer "which state is this origin in" or "how fresh is it". |
| `businessDataset.DriverRoutesCurrent` | **never processes deletes** — 177,129 of its 406,646 `routeId`s are routes production has already removed, which would inflate every origin's driver count. |

This is the same trap §30 documents from the other direction: §30 needs the *sorted per-driver*
form and so must **not** read production; this export needs *state + timestamps* and so must.

### Live-route definition

1. Drop any `routeId` that has **ANY** `operationType='delete'` row — a delete is terminal, the id is
   never re-created. `lastUpdatedAt` is a **DATE**, so same-day rows tie; excluding on "has a delete
   row" rather than "latest op is delete" makes that tie irrelevant.
2. Keep the newest surviving row per `routeId` (`lastUpdatedAt DESC, createdAt DESC`).
3. Keep `active = true` and a non-empty `pickupCity`.

**230,541 live routes / 80,107 drivers / 7,720 distinct origins** as of 2026-09-01.

### Columns

| Column | Source / formula |
|---|---|
| `rank` | position by `drivers DESC, routes DESC, city_key` |
| `display_city` | `APPROX_TOP_COUNT(TRIM(pickupCity), 1)` — the spelling most rows actually use |
| `pickup_state` | `APPROX_TOP_COUNT(TRIM(pickupState), 1)` — the **majority co-occurring** state, not a lookup |
| `drivers` / `routes` | `COUNT(DISTINCT driverId)` / `COUNT(*)` over live routes |
| `destinations` | `COUNT(DISTINCT dropCity)` reachable from this origin |
| `drivers_active_90d` | distinct drivers whose route here was touched in the last 90 IST days |
| `routes_updated_30d` | live routes with `lastUpdatedAt` in the last 30 IST days |
| `cumulative_pct_of_drivers` | running `SUM(drivers)` ÷ total, so a list cutoff can be read off the file |
| `top_destinations` | top 5 drop cities as `City (routes)`, grouped **lowercased** like the origin side |
| `first_route_created` / `last_route_updated` | `MIN(createdAt)` / `MAX(lastUpdatedAt)` |

⚠ `cumulative_pct_of_drivers` divides by the **sum of per-origin driver counts**, not by distinct
drivers overall — a driver posting from two cities is counted in both. It is a list-coverage
measure, not a share of the driver base.

### Coverage — where to cut the list

| Top N origins | % of posting drivers covered | last entry |
|---|---|---|
| 10 | 39.1% | Agra (2,369 drivers) |
| 25 | 53.0% | New Delhi (1,117) |
| 50 | 64.5% | Ayodhya (595) |
| 100 | 74.2% | Roorkee (191) |
| 200 | 82.0% | Bombay (81) |
| 500 | 90.0% | Vasai Virar (21) |
| 1,000 | 93.5% | Hingoli (7) |

The tail is long and mostly noise: **4,920 of 7,720 origins have exactly one driver**, and only
**3,035** have any driver active in the last 90 days.

### ⚠ City text is raw user input and is NOT canonicalised

Rows group case-insensitively on the trimmed city, and nothing more:

- `Gurgaon` (rank 7, 3,886 drivers) and `Gurugram` (rank 9, 2,662) stay **separate entries**; so do
  `Delhi` (rank 1) and `New Delhi` (rank 25), `Mumbai` and `Bombay` (rank 200).
- Some values are Devanagari — `दिल्ली` (81 routes), `पुणे`, `मुंबई`.
- Some are localities, not cities — `Noida Sector 62`, `Sector 62`, `Noida 62` — and a few are not
  places at all.
- `pickup_state` disagrees with itself across rows: the same city name is filed under several states
  by different drivers (`Chandigarh` appears under both *Chandigarh* and *Rajasthan*), and 85
  distinct state strings exist including `''`, `India`, `Ghaziabad` and `Dawa Dost`.

Merge aliases downstream if the app needs exactly one entry per place — the export deliberately does
not guess.

---

## 37. Border tax failed-request drill-down (`reports/sql/analysis/border_tax_failed_requests.sql`)

**Row-level backing for §23c-ii ranks 21–24.** Every **border tax** request *created in the window*
whose outcome is `cancelled` / `refunded` / `expired`, one row each, with the reason, the process
type, the agents involved, all four amount columns and every timestamp. Border tax only — no other
Suvidha service is in scope.

```
node reports/sql/analysis/export-csv.js border_tax_failed_requests
    ->  out/border_tax_failed_requests.csv
```

Ad-hoc analysis: a plain `SELECT`, never a `CREATE OR REPLACE VIEW`; `applyViews()` skips `analysis/`.
On no schedule — re-run by hand. **The window is the `params` CTE at the top** (`start_day` /
`end_day`, IST) — the only two lines to edit; set both to the same date for a single day. It ships set
to **2026-08-01 .. 2026-08-31**.

### Definitions — identical to §23c-ii so the two always tie

| | |
|---|---|
| Source | `production.borderTaxRequests` — the **only** place the failure side exists. `businessDataset.SuvidhaBorderTax` holds only completed requests and has no status column; `borderTaxRequestsRaw` is an append-only change log at ~3 rows per request. |
| Dedup | `ROW_NUMBER() OVER (PARTITION BY docId ORDER BY updatedAt DESC) = 1` |
| Status | `LOWER(TRIM(status)) IN ('cancelled','refunded','expired')` — one outcome under three labels, per the business |
| Day | `DATE(createdAt, 'Asia/Kolkata')` — the **creation** day, as in the funnel |
| Driver | `partnerDetailsId` → `production.drivers` (same driver column `reports/request-lifecycle.js` uses) |

⚠ Bucketing by **creation** day cuts both ways: a request created 31 Aug and cancelled 1 Sep **is**
in the August file; one created 31 Jul and cancelled 1 Aug is **not**. Same immaturity §23c-ii flags
for its prev-day column.

### Columns (42)

| Group | Columns |
|---|---|
| identity | `request_id` (`docId`), `status`, **`outcome_class`**, **`money_moved`**, **`seconds_to_final_state`** |
| process | `process_type`, `ai_agent_assisted`, `process_mode`, `external_request` |
| people | `picked_by_agent`(+`_id`), `picked_up_at_ist`, `cancelled_by`(+`_id`), `team_lead_id` |
| reason | `reason_group`, `reason_raw`, `reason_ai` |
| vehicle / tax | `vehicle_no`, `vehicle_type`, `seat_capacity`, `state`, `duration`, `duration_unit` |
| money | `service_charge_incl_gst_txn`, `gst_within_service_charge`, `base_amount`, `total_amount`, `payment_split_service_charge`, `payment_split_tax`, `payment_source`, `transaction_id`, `agent_payment_completed` |
| driver | `driver_name`, `driver_phone`, `driver_id`, `driver_city` |
| time | `created_at_ist`, `completed_at_ist`, `updated_at_ist`, `cancelled_refunded_at_ist`, `minutes_to_cancel` |

**`duration` is a COUNT and `duration_unit` (`label`) is its UNIT** — `3` + `weekly` is three weeks.
Reporting duration without the unit silently compares a 1-day permit against a 1-year one. August's
failed set: 5,633 daily · 374 weekly · 265 monthly · 92 quarterly · 1 yearly.

**`driver_phone`** prefers the request's own `partnerDetailsPhoneNo` over the joined `drivers.phoneNo`
— it is present on **6,365/6,365** August rows, while `drivers.name` is blank on 924.

**`cancelled_refunded_at_ist` is both the cancel date and the refund date.** A cancelled request is
refunded automatically (§23c-ii), and there is no separate `refundedAt` column anywhere in the table.

### Auto vs manual is TWO dimensions, not one

| Column | Meaning |
|---|---|
| `process_type` | `auto` = machine-processed end to end; `manual` = an agent ran it. NULL counts as manual, matching SUVIDHA_LOGIC.md's Manual/Auto split. |
| `ai_agent_assisted` | `assignedPartnerWithAiAgent` — whether the assigned agent worked it **with** the AI agent. |
| `process_mode` | the two collapsed into one label for grouping: `auto (AI processed)` / `manual + AI agent` / `manual`. |

⚠ **They are not the same flag.** August's failed set has **502 rows that are `manual` AND
AI-assisted** — a real middle category. Reducing this to a single "AI or manual" column erases it.

### `reason_group` — the free-text reason, collapsed

The reason is typed by a different agent each time, so the raw strings are many spellings of a few
causes (`server error` / `Server issue` / `SERVER ISSUE` / `serve error` / `sever error`).
`reason_group` regex-collapses them into: *government/server down · pending at bank side · tax already
paid · road tax / document expired · receipt not generated · vehicle data not found · amount mismatch ·
asked to retry later · not recorded · other*. `other` is the exact complement, so an unseen cause stays
visible rather than being folded into a wrong bucket. **`sever` is deliberately in the server
pattern** — agents type it that way, and without it those rows land in `other`.

### ⚠ The reason lives on the `refunded` rows, not the `cancelled` ones

August: **2,515 of 4,019** `refunded` rows carry a cancel reason; **0 of 2,346** `cancelled` rows do —
no reason, no AI reason, no cancelling agent. `cancelled_by` and `reason_raw` have identical fill
counts (2,515) for that reason. A `reason_group` of **`not recorded`** is the data's silence, not a gap
in this query — and, per the `outcome_class` section above, on a cancelled row it is **correct**: no
payment was taken, so no agent ever handled or reversed one. Read `reason_group` against the refunded
rows only; across all 6,365 it looks like 60% missing data when it is really 2,346 requests that never
reached an agent. `agentNotesCorrected` / `agentNotesOriginal` are empty throughout and are not selected.

### ⚠ There is no "Real Base Amount" in the warehouse

The ops panel shows both a *Base Amount* and a *Real Base Amount*; BigQuery has only one base figure,
so the export emits one. Verified three ways:

1. `production.borderTaxRequests` carries exactly four amount columns, and they are internally exact —
   `amountTotalAmount = amountBaseAmount + amountServiceCharge` on **all 13,963** August rows.
   `amountGst` is the GST **inside** the service charge, not an addition to it (hence the column name
   `service_charge_incl_gst_txn`).
2. The amounts never move: across every raw event of all 13,963 requests, base / service charge / total
   each have exactly **one distinct value**, so "real" cannot mean a corrected figure either.
3. `businessDataset.SuvidhaBorderTax.SuvidhaTax` equals `amountBaseAmount` on **all 7,592** matched
   completed rows, so that table holds no alternative base.

If the panel computes a real base, it does so outside BigQuery — the formula has to come from the app
before it can be added here.

⚠ **`base_amount = 0` on exactly the 2,349 August rows whose `processType = 'auto'`** (the same rows
that have an empty `paymentSplitTax`). Auto requests carry no government-tax component; do not read
their zero as missing data when averaging.

### ⚠ `cancelled` is not a refund — group by `outcome_class`, never by `status`

The export carries **`outcome_class`**, **`money_moved`** and **`seconds_to_final_state`** because the
business rule in §23c-ii ("cancelled and refunded are one outcome, the money went back") is only true
of the refunded half. Verified over August 2026:

| | `refunded` 4,019 | `cancelled` 2,346 |
|---|---|---|
| has a `paymentDetailsTransactionId` | 3,506 (87%) | **2 (0.09%)** |
| reaches final state in < 1 second | 406 | **2,338 (99.7%)** |
| median seconds creation → final | 475 | **0** |
| has a cancel timestamp / reason / agent | 3,281 / 2,514 / 2,607 | **8 / 1 / 1** |

The cancelled rows never took a payment — the request record was written, the payment never completed,
the row closed instantly. **Nothing was refunded**, and the empty cancellation block is correct rather
than missing instrumentation. For comparison, `completed` carries a payment transaction on 7,441 of
7,591 rows with a median 1,028s to final.

| `outcome_class` | Requests | Amount | Drivers |
|---|---|---|---|
| refund (money moved, then returned) | 4,019 | ₹8,41,177 | 2,196 |
| abandoned before payment (no money moved) | 2,344 | ₹7,38,935 | 1,831 |
| cancelled after payment | 2 | ₹129 | 2 |

⚠ The amount on an abandoned row is what the request *would* have cost, not money that moved. Summing
`total_amount` across all 6,365 rows produces ₹15,80,241 of "refunds", of which **₹7,38,935 never
existed**.

**Same-request double counting was ruled out.** The two buckets share **zero** `request_id`s (the dedup
guarantees one row per `docId`). They do overlap in people: 596 drivers appear in both, and 778
cancelled requests have a same-driver-same-vehicle refunded twin (491 within an hour) — those are
**retries**, not duplicate records. Of the 2,346 cancelled, 629 were re-raised for the same vehicle
within 24h and completed, 303 were re-raised and refunded, and 1,396 had no further attempt.

### August 2026 result

13,963 border tax requests created; **6,365 ended cancelled/refunded/expired** (4,019 refunded, 2,346
cancelled, **0 expired**) across **3,433 drivers**, **₹15,80,241** total — ₹14,08,668 government base
and ₹1,71,573 service charge (₹22,742 of it GST). Per the table above, only the **4,019 / ₹8,41,177**
refunded share is money that actually moved.

| `process_mode` | refunded | cancelled | total |
|---|---|---|---|
| manual | 2,571 | 1,588 | 4,159 |
| auto (AI processed) | 947 | 757 | 1,704 |
| manual + AI agent | 501 | 1 | 502 |

| `reason_group` | Requests |
|---|---|
| not recorded | 3,850 |
| government/server down | 1,411 |
| other | 395 |
| road tax / document expired | 281 |
| pending at bank side | 247 |
| tax already paid | 142 |
| amount mismatch | 32 |
| vehicle data not found | 6 |
| asked to retry later | 1 |

Of the 2,515 reasons that *were* recorded, **56% are the government/state portal being down**.
Cancellation is fast where it is timestamped — median **8 minutes** from creation, p90 52 minutes
(3,289 rows have the timestamp). Top failing states: Haryana 2,144 · Uttar Pradesh 1,495 · Rajasthan
924. Nine agents account for every recorded cancellation, led by AshishCE (690), KajalCE (528) and
ChintuCE (526).

⚠ `transaction_id` is **empty on all 6,365 rows** — it is only written on a settled payment. Use
`request_id` as the join key.

---

## 38. Customer data export (`service/customer-data-sheet.js` + `reports/sql/analysis/customer_data.sql`)

`npm run sheet:customers` writes **one row per B2C customer** with their signup attribution into a
single Google Sheet named **`customerData`** (tab `Customers`), in the **root `Cabswale` Drive
folder** (`1RmWNjRqGlR97rm7L6cwqizNcvIBH-Wkg`). Refreshed by the Monday weekly job (§35, key
`customer_data`); `CUSTOMER_DATA_DRY=true` prints the plan and writes nothing.

### Source

`production.users` — the **customer-side** registration table.

⚠ Do not substitute either neighbour. `production.drivers` is the partner app, a different
population entirely. `businessDataset.Customers` is a mirror that **lags** the live table (324,406
rows against 324,142 here) and is not the signup source of truth.

Verified on 2026-09-15: **324,142 rows, 324,142 distinct `id`, zero NULL/empty `id`, zero NULL
`createdAt`** — so no de-duplication step is needed and every row carries a usable date.

### Columns (8)

| Column | Source field | Notes |
|---|---|---|
| Customer ID | `id` | the push id; joins to `production.trips.customerId` |
| Created At (IST) | `DATETIME(createdAt, 'Asia/Kolkata')` | signup moment |
| Onboarding Access Method | `onboardingAccessMethod` | `website` / `mobile-app` / `whatsapp` |
| UTM Source | `utm_source` | raw |
| UTM Medium | `utm_medium` | raw |
| UTM Campaign | `utm_campaign` | raw — numeric-looking Google Ads ids |
| UTM Content | `utm_content` | raw |
| UTM Term | `utm_term` | raw |

Sorted **newest signup first**.

### Coverage — a blank UTM is a fact, not a gap

| Field | Populated | Share |
|---|---|---|
| any UTM | 245,996 | 75.9% |
| `onboardingAccessMethod` | 322,572 | 99.5% |

Essentially every UTM-carrying row is `utm_source = 'googleads'`. The other ~78k customers arrived
organically or through a channel that sets no UTM, so **a blank means "no campaign recorded", never
"data missing"**. `onboardingAccessMethod` splits 285,710 website · 32,215 mobile-app · 4,647
whatsapp · 1,570 null.

### ⚠ The UTM columns are raw, unparsed input

About **8 rows carry an entire unparsed query string inside `utm_source` alone**, e.g.
`googleads&utm_medium=cpc&utm_campaign=22864246038&…&gclid=Cj0KCQ…`, because the web capture failed
to split the query string on those hits. They are exported **verbatim**: this is an export of what
the table holds, and silently rewriting source values would make the sheet disagree with the
warehouse. Filter them out downstream if you group by source.

### ⚠ Cut at yesterday IST, and typed as text

Bounded at `@to` = `yesterdayIST()` so today's still-accumulating signups never enter the sheet —
the same cutoff every other export uses. `CUSTOMER_DATA_TO=2026-08-31` overrides it, and a bare
positional argument does the same.

`createdAt` is converted to IST **in SQL** and handed out as a `DATETIME`; `service/sheet-export.js`
parses naive wall-clock components and applies no conversion of its own, so a UTC timestamp passed
through would land 5.5 hours early. The five UTM columns are typed `text` deliberately —
`utm_campaign` holds numeric-looking Google Ads ids (`22864246038`) that must stay strings, or a RAW
write would render them in scientific notation and lose the trailing digits.

### ⚠ One file, no month splitting

324k rows x 8 columns is ~2.6M cells, comfortably inside the **10,000,000-cell** per-spreadsheet cap,
so this stays a single file — unlike the B2C trip and call exports, which are split per month. It
sits in the root `Cabswale` folder as the only loose spreadsheet there, by request.

⚠ **It is pinned by file id, not by name-within-folder** (`resolveSheetId()`, added 2026-09-18).
`openOrCreate()` matches on name **and parent**, and a folder literally named `Customer data` now sits
at that same root — one drag away. A moved file would therefore have made the next run create a
second, **empty** `customerData` beside it rather than update this one. `resolveSheetId()` instead
looks the sheet up by name across every spreadsheet the **writer owns**, wherever it has been filed,
and hands that id to `openOrCreate()`. `'me' in owners` keeps it from ever adopting a same-named
sheet somebody else shared in, and **two matches is a hard error**, not a coin flip — a duplicate
already exists and rewriting either one would strand the other while looking like a clean run.
`CUSTOMER_DATA_SHEET_ID` pins an explicit id, skips the lookup, and is the way out of that error.
The file still belongs at the root; it just no longer breaks the export if it moves.

---

## 39. GST working papers (`service/gst-drive-export.js` + `reports/sql/analysis/gst_daily.sql`)

`npm run sheet:gst` writes the GST filing summary and its working into Drive `Cabswale / GST data /`.
`GST_DRY=true` prints the summary and the deductions and writes nothing.

**Runs in the Monday 05:30 IST weekly job** (`service/weekly-sheets.js`, key `gst`) as of
2026-09-16 — see §35. Two aggregate queries over ~84k source rows, ~3s, so it sits near the front of
that chain.

```
Cabswale / GST data / GST Summary FY 2026-27          16 cols: 6 streams x (revenue, GST) + 3 totals
                    / Calculations / FY 2026-27 / Subscription Daily
                                                / Booking Daily
                                                / Suvidha Wallet Daily
                                                / Suvidha Direct Daily
                                                / Wallet Subscription Daily
                                                / Lead Daily
                                                / Suvidha by Service
```

The summary is the figure to file; Calculations is the working, so every summary cell can be walked
back to a day and a source table without opening this repo.

### ⚠ The window moves on its own — this is what makes the weekly refresh work

```
FROM = 1 April of the CURRENT Indian FY      TO = YESTERDAY IST, never today
```

So a new month **appears as a new row by itself** on the first run inside it (September 2026 arrived
unaided once the window passed 1 Sep), and the current month's row is rewritten every Monday as the
month fills. A settled month never changes, so rebuilding the whole FY each run is both cheap and
immune to a missed week.

⚠ **The last row is therefore ALWAYS partial — month-to-date, not final.** Only a month that has
fully passed is safe to file from. The summary's banner says so on the sheet itself.

`GST_FROM` / `GST_TO` still override, for rebuilding an earlier FY by hand. **The FY is derived from
`FROM`, not from today**, so `GST_FROM=2025-04-01 GST_TO=2026-03-31` writes FY 2025-26's own sheet
instead of overwriting this year's.

### ⚠ Everything is named or filed per FY, and that is load-bearing

`openOrCreate()` matches on **name**. A summary title without the year would be rewritten on 1 April
with nothing but April's row, and the whole previous FY would be gone. Two defences, both deliberate:

- the summary is `GST Summary FY <y>-<yy>` — 1 April 2027 creates `GST Summary FY 2027-28` beside the
  finished one rather than clobbering it;
- the working sheets live in `Calculations / FY <y>-<yy> /`, because they too are rewritten in full
  every run and would otherwise be overwritten by a nearly empty April.

Same layout idiom as the Finance and Suvidha Drive exports. The six sheets sat directly in
`Calculations/` until 2026-09-16; the run trashes any left at that level once, then it is a no-op.

### Summary shape

16 columns — six streams x (revenue, GST) then three closing totals. Shape and naming set by the
owner 2026-09-16, who settled the naming with "there is no collection, there is only the revenue":

| Month | Subscription Revenue · GST | Booking Revenue · GST | Suvidha Wallet Revenue · GST | Suvidha Direct Revenue · GST | Wallet Subscription Revenue · GST | Lead Revenue · GST | Total Gross Revenue | Total Revenue | Total GST |

⚠ **The per-stream "Revenue" columns are GROSS — GST-inclusive — while "Total Revenue" is NET.**
That reads oddly beside itself and is deliberate. Read the closing three as a chain: **Total Gross
Revenue** (the five stream columns added up, GST included) **/ 1.18 = Total Revenue**, and the
difference is **Total GST**. So `Total Gross Revenue = Total Revenue + Total GST`, exactly, on every
row.

⚠ **This clashes with the rest of the company's reporting**, where "Revenue" is the EX-GST figure
(§3, §31, the Financials sheet). `Subscription Revenue` here is therefore **1.18x** the
`Subscription Revenue` on the Financials sheet — ₹1,25,49,097 against ₹1,06,34,828 for Apr–Aug. The
two are meant to differ; **do not "fix" either to match the other.** The sheet's own banner says so,
for anyone reading it without this doc.

⚠ **Both suvidha "Revenue" columns are the SERVICE CHARGE alone**, not the full amount the driver
paid — the government tax bundled into a suvidha payment is a pass-through. Including it would put
~₹17 lakh a month of other people's money into a GST sheet and make the GST read ~2% of it. Because
every stream is on the same footing, **GST is exactly 15.25% (0.18/1.18) of the revenue beside it in
all six** — a one-glance check on any row. `Total Gross Revenue` excludes the pass-through too,
which is what lets the closing three reconcile.

FY 2026-27 to 15 Sep: ₹1,95,98,438 gross revenue → ₹1,66,08,846 revenue + ₹29,89,592 GST.

### The rule

```
taxable value = base / 1.18        GST payable = base - taxable value
```

**18% on all three streams**, confirmed by the metric owner 2026-09-16. Arithmetically identical to
the `base / 1.18 * 0.18` §31 uses — `base - base/1.18 == base * 0.18/1.18`. The rate lives in one
constant (`GST_RATE`) so it cannot be changed on two streams and missed on the third.

### Stream definitions

| Stream | Source | Base |
|---|---|---|
| **Subscription** | `businessDataset.Payments` `category='subscription'`, IST day of `createdAt` | `SUM(amount - IFNULL(refundedAmount,0))`, test drivers excluded |
| **Booking** | `businessDataset.Wallet` `type='debit' AND category='booking'`, IST day of `createdAt` | `SUM(amount)` over debits no refund credit points at, test drivers excluded |
| **Suvidha Wallet** | `businessDataset.Wallet` `type='debit' AND category='suvidha'` | `SUM(suvidhaServiceCharge)` on the same kept debits — **the service charge only** |
| **Suvidha Direct** | `businessDataset.Payments` `category='suvidha'` — gateway (razorpay / upi) | `SUM(suvidhaServiceCharge × kept_factor)`, test drivers excluded — **the service charge only** |
| **Wallet Subscription** | `reporting.v_membership_wallet_daily` ← `production.driverWalletTransactions` `type='debit'`, the membership-message rule of §5.2 | `SUM(amount)`, test drivers excluded — nothing else deductible |
| **Lead** | `businessDataset.LeadPayments` `paymentDetails_status = TRUE`, IST day of `paymentDetails_at` | `SUM(amount)`, test drivers excluded — panel deposits **not** included |

FY 2026-27 to 15 Sep, GST: Subscription ₹20,59,778 · Booking ₹5,82,006 · Suvidha Wallet ₹41,927 ·
Suvidha Direct ₹2,64,627 · Wallet Subscription ₹32,300 · Lead ₹8,954 · **Total ₹29,89,592** on
₹1,95,98,438 of gross revenue.

### ⚠ Wallet Subscription — one shared definition with the report

Widened **2026-09-17**. It reads `reporting.v_membership_wallet_daily`, which on the same day became
the **single definition** of "a membership bought from wallet" — the same number the daily report's
"Membership (part of Other)" card shows in its previous-day, month-to-date and financial-year
sections, and the same predicate `service/campaign-sheet.js` uses. **§5.2 owns the full reasoning**:
the rule, why it is a rule and not a 43-string list, the three exclusions, and the row-by-row check
that the overlap with Subscription is complementary halves rather than duplicates.

Effect on the filing figure, FY 2026-27 to 17 Sep: **₹2,69,865 of base, ₹41,166 of GST**, up from
₹2,12,642 / ₹32,437 under the old exact match. April, May and June stop reading ₹0 — back-office
conversions existed there all along and were simply invisible.

**2026-09-18 — the new flow's fixed message is now matched as its own branch** (§5.2: `Membership
purchase`, `Membership purchase (N days)`, bare `membership`), so a pro-rata plan or a new day count
can never fall out of the taxable base through a free-text exclusion. **The filing figure did not
move** — the three messages were already inside the widened rule; FY 2026-27 to 18 Sep is
₹2,84,316 of base.

### ⚠ Lead — wallet-funded, and deposits are out### ⚠ Lead — wallet-funded, and deposits are out

Added 2026-09-16. A trip nobody called is repriced as a lead; a driver pays to unlock the customer's
number. **Every lead purchase is wallet-funded** — 1,283 of 1,283 rows carry
`paymentDetails_source = 'wallet'` — so unlike suvidha there is **no rail split**, and
`lead_revenue` and `lead_wallet_spend` are the same number.

Read from `businessDataset.LeadPayments` **directly, not from `reporting.v_lead_model_daily`**, for
one reason: the view does not exclude test drivers (2 rows, ₹90) and every other stream here does.
Definitions are otherwise identical.

⚠ **The ₹5,000 panel advance deposits are deliberately excluded** (owner's decision 2026-09-16). A
refundable security deposit is not consideration for a supply — GST would arise only when one is
forfeited or adjusted against a purchase. **108 deposits worth ₹5,40,000 across Aug + Sep 2026, about
₹82,373 of GST**, so this is not a rounding call: revisit it with the CA if the panel's deposit terms
change. §31 and the Financials sheet treat them the same way. They live in
`businessDataset.LeadAdvanceDeposit`, which this export does not read at all.

⚠ **It cannot double-count.** A lead debit lands in `Wallet category='others'` with a NULL
`subcategory`, which no other stream reads, and `paymentDetails_ledgerId` matches neither
`Wallet.walletTxId` nor `Wallet.referenceId` (0 of 110, both ways) — so `others` is a strict superset
of lead spend. It does not collide with Wallet Subscription either: 0 shared ledger ids against
`driverWalletTransactions`.

⚠ **No refund netting** — `LeadPayments` has no refund column; `paymentDetails_status = TRUE` is the
only success signal. **The panel launched 2026-08-11**, so April–July are legitimately ₹0.

### ⚠ Wallet Subscription — a membership bought with wallet balance

Added 2026-09-16, reversing the "leave it out" decision taken earlier the same day. A membership can
be paid for from wallet balance instead of a card, and that sale is a taxable supply exactly like a
gateway one — but it **never touches `Payments`**, so the Subscription stream misses it entirely:
₹1,99,621 across 429 August purchases, ₹30,451 of GST.

**Read from `reporting.v_membership_wallet_daily`, not from `businessDataset.Wallet`**, for the same
reason §5.2 gives: a membership debit is indistinguishable inside `Wallet` — `category='others'` with
a NULL `subcategory` and nothing naming it. The only identifier is the free-text `msg`, and `Wallet`
has no message column; `production.driverWalletTransactions` does.

⚠ **It cannot double-count.** The debit sits in `Wallet category='others'`, which no other stream
here reads, and the wallet top-up that funded it was `Payments category='wallet'`, also unread.

⚠ **The flow went live 2026-08-25**, so April–July are legitimately ₹0, not missing data. The run
asserts this.

⚠ **Nothing is deductible on this stream, so its Daily sheet has no deduction columns.** The view
already excludes test drivers and is already IST-bucketed (its `createdAt` is a `DATE`). **No refund
netting is possible** — `driverWalletTransactions` carries no `refund` / `referenceId` column, so a
refunded membership would stay counted. There are none to date; if the flow starts issuing them this
has to move to a source that carries the link.

### ⚠ The two suvidha rails do not overlap, and are not summed into one column

Added 2026-09-16. `Suvidha Wallet` is suvidha paid out of wallet balance; `Suvidha Direct` is suvidha
paid by gateway. **Verified non-overlapping: 0 of 36,659 `Payments` suvidha rows link to a suvidha
wallet debit**, and the wallet top-up that funds the other rail is booked separately under
`category='wallet'`, so adding them cannot double-count.

They are kept as two columns rather than one because **the same `subcategory` means different things
on each rail**: `challanRequests` is the challan **check** on the wallet rail (a lookup fee, entirely
ours — its service charge equals the whole debit) but a real **challan settlement** on the direct
rail (mostly government money). `Suvidha by Service` therefore carries a `Rail` column, and summing
across rails without it in view is meaningless.

⚠ **A direct-rail refund is netted PRO RATA** (`kept_factor`). A `Payments` row records how much came
back but never *which* component, so a ₹325 refund on a ₹1,586 payment (₹1,286 government tax +
₹300 our fee) reduces both by 20.5%. Pro rata is the neutral reading and is exact for a full refund.
Immaterial: all 5 suvidha refunds and the 1 subscription refund in the window are partial and total
₹2,917, of which the fee share is ~₹300.

⚠ **The direct rail has no April hole.** `Payments.suvidhaServiceCharge` is populated throughout
(1 NULL in June), unlike the wallet rail — see below.

### ⚠ The base is NOT the gross, and that is the point

Two things come out before the division, because neither is a taxable supply. The three **Daily**
sheets give each its own column, so the walk from gross to base is visible per day:

- **Refunds.** Subscription uses `Payments.refundedAmount`. Wallet refunds are a separate credit row
  whose `referenceId` points at the original debit's `walletTxId`, so the **debit is dropped at
  source** — the same convention as `v_consumption_daily` (§5), and for the same reason: netting the
  refund on the day it was *issued* pushes a low-volume day negative.
- **Test drivers** — the 30 driver ids in `businessDataset.TestingDriverId`, applied to **all three
  streams**.

⚠ **A 0.00 in the test-driver column is an empty filter, not a missing one.** Verified 2026-09-16:
across Apr–Aug 2026 those drivers account for **₹2.00** of subscription (May, 2 payments) and
**nothing at all** in booking or suvidha, so the column reads 0.00 almost everywhere. The run now
prints both deduction totals outright for exactly this reason. **`businessDataset.TestingDriverId` is
the only such list** — there is no testing-driver table in the `production` dataset (`production.test`
and `test_raw` are location scratch tables of 2 and 8 rows, `driverRankingTest` is the ranking model,
`testRaahiPartners` is assistant interactions), and the only `isTest` flags in the warehouse sit on
`guaranteedTrips`, which is not one of these streams. The booking deduction of ₹24,363 over the
window is **entirely refunds**, not test drivers.

The total effect over Apr–Aug is small — ₹24,363 of booking and ₹251 of subscription — so these
figures sit **just below** §31's raw Collection rows and the Financials sheet. **That is not a
discrepancy to reconcile away.** Do not "fix" either side to match the other.

### ⚠ `driverId IN (subquery)` is NULL-safe here, deliberately

`IFNULL(driverId IN (SELECT ...), FALSE)`, never a bare `NOT IN`. A bare `NOT IN` evaluates to NULL
for a NULL `driverId` and silently discards every driver-less payment — ₹12,429 of subscription in
July 2026 alone (vendor money with no driver attached). That money **is** taxable revenue, so it
stays in. This is why the GST subscription base is deliberately wider than §3's Subscription Revenue,
which excludes `driverId IS NULL` on purpose.

### ⚠ Suvidha is the SERVICE CHARGE of WALLET-PAID requests only

On the metric owner's instruction, 2026-09-16. A suvidha wallet debit is two kinds of money in one
row: `suvidhaTax` is government tax collected on the driver's behalf and passed straight through
(border tax, state tax, a challan) and is **not** cabswale revenue; `suvidhaServiceCharge` is the fee
earned. Only the charge is taxed. Gateway-paid suvidha is **out of scope by design**.

Both columns sit on the `Wallet` row itself, so no join to the Suvidha request tables is needed —
**and none would work**, which is why `v_suvidha_per_service_daily` is deliberately not the source:

- it covers six services and **omits AITP and RC Mobile Update entirely** (`businessDataset.SuvidhaAitp`,
  `SuvidhaRcMobileUpdate` — ₹61,999 and ₹1,805 of wallet spend in Apr–Aug 2026);
- it buckets on **completion**, and `completedAt` is only populated from **2026-05-13** for four of
  the six, so April would read near zero;
- its `payment_source` cannot identify the wallet-paid subset reliably — NULL on every
  `SuvidhaStateTaxCheck` row, and `SuvidhaBorderTax` reports 4,217 wallet requests against 6,269
  actual wallet debits.

The `Suvidha by Service` sheet therefore names services by **`Wallet.subcategory`**, and its
service-charge column sums to `Suvidha Daily`'s month total exactly. Note that `challanRequests` there
is the challan **check** (the lookup fee) — only the check can be paid from the wallet — which is why
its service charge equals its whole debit (govt tax is 0 on a lookup) while border tax runs at ~13%.

### ⚠ April 2026 suvidha WALLET is understated and cannot be repaired

`Wallet.suvidhaServiceCharge` and `suvidhaTax` are **NULL before 2026-04-15** — 1,046 debits worth
₹2,33,498 — and those rows carry a **NULL `referenceId`**, so nothing resolves them back to a request
row (0 of 1,044 tested match `SuvidhaBorderTax.id` and friends). Their service charge is
**unrecoverable**.

The export **reports the hole and never imputes it**: the whole unsplit amount appears in the
`Unallocated` column of the **Suvidha Daily** sheet (the only one that still carries it), and
`suvidha_unallocated` is exact by construction (`kept - govt tax - service charge`). At the 13.24%
charge ratio the split-populated half of April ran at, the missing charge is roughly **₹32,000
(~₹4,900 of GST)**. If finance decides to accrue an estimate, it is a manual adjustment on top — do
not bake it into the query.

### ⚠ There is no Reconciliation sheet — removed 2026-09-16

The folder originally carried a fifth sheet aggregating the gross → deductions → base walk per month
per stream. The owner trashed it; the next run re-created it (`openOrCreate()` ignores trashed files
by design), and on being asked they chose to drop it permanently, so `RECON_COLUMNS`, `RECON_BANNER`
and `reconRows()` were deleted outright. **Do not reinstate it without asking.**

Consequence: the **Daily** sheets are now the only record of why the taxable base is below the gross,
so `DEDUCTION_NOTE` — refund rule, test-driver list, the verified ₹2.00 figure, and the ₹24,363 /
₹251 difference from the Financials sheet — is appended to the banner of each of the four that have
deductions (Wallet Subscription has none).
Likewise `Suvidha Daily` is now the only sheet carrying `Govt Tax`, `Unallocated` and the unsplit-row
count, since those three columns were also dropped from `Suvidha by Service` the same day (leaving
Month, Service, Wallet Payments, Wallet Debits, Service Charge, Taxable Value, GST Payable). On that
sheet **Wallet Debits minus Service Charge no longer explains itself** — for April it is government
tax *plus* the unrecorded split — so an April row is a floor, not a complete figure.

### ⚠ Booking is the wallet debit, not `TripsConfirmed`

The two agree exactly in some months and not others (38 of 122 days differ over FY 2025-26). The
wallet debit is the money that actually moved, and is the basis §31 and the Financials sheet already
use.

### Not in scope

**Lead revenue is not a stream here** — the owner named subscription, booking and both suvidha rails
only. The
lead panel launched 2026-08-11 and §31 already carries `lead_gst`, so if leads must be filed too they
are an addition, not a correction. **Membership bought from wallet balance** (§5.2, `Wallet`
`category='others'`) **is now its own stream** — see Wallet Subscription above. It was briefly left
out on 2026-09-16 and added back the same day.

### Run cadence

**Weekly, in the Monday 05:30 IST job** (§35, key `gst`), plus `npm run sheet:gst` by hand whenever.
Re-running is a pure overwrite from source and is idempotent — `openOrCreate()` finds each sheet **by
name within its folder**, so every URL is stable across runs. Moving or renaming a sheet makes the
next run create an empty twin beside it rather than update it.

⚠ **The scheduler change does not reach production until the function is redeployed** (`npm run
deploy`). `weekly-sheets-trigger` already exists and needs no edit — it POSTs `?type=sheets-weekly`,
and `gst` is simply one more entry in that job's `EXPORTS` — but the deployed revision is whatever was
baked in at the last deploy.

---

## 40. Subscription usage / plan-fit export (`service/subscription-usage-sheet.js`)

`npm run sheet:subscription-usage` writes two Google Sheets into the root **Cabswale** Drive folder
(beside `customerData`; override with `SUBSCRIPTION_USAGE_FOLDER_ID`). It runs in the **Monday 05:30
IST weekly job** (`service/weekly-sheets.js`, key `subscription_usage`) and is idempotent — each run
rewrites both tabs in full and reuses the spreadsheets by name, so the URLs stay stable.

**~72s per run** (two range-joined queries over 1.8M B2B call rows, then ~18 chunked Sheets writes),
placed **early in the chain** right after `b2b_routes` and well ahead of the two slow exports
(`driver_routes` ~200s, `customer_data` ~115s) — a timeout near the end of the job stops an export
silently rather than failing loudly, so the cheap ones go first.

| Sheet | Grain | Query | Rows |
|---|---|---|---|
| **Subscription Usage by Driver** | one driver who has ever held a paid membership | `reports/sql/analysis/subscription_usage_by_driver.sql` | 27,929 |
| **Subscription Usage by Cycle** | one paid membership cycle | `reports/sql/analysis/subscription_usage_by_cycle.sql` | 60,094 |

**Why it exists:** to identify subscribers who never consume the plan they bought, so a shorter
(hourly / daily) product can be offered to them *without* disturbing the drivers who use the
monthly/quarterly plan properly.

### The segmentation variable is `active_days`, not call count

`active_days` = distinct IST days inside the cycle on which the driver placed at least one call
(B2C `driverId` ∪ B2B `senderId`). **A call count cannot separate the two populations the pricing
decision depends on**: 40 calls in one afternoon is a day-pass customer, 40 calls across 20 days is
a monthly customer, and both read as "40 calls".

### Cycle reconstruction

`businessDataset.DriversMembershipHistory` **UNION** the live row in `production.drivers`. Neither
is sufficient alone, for the reason CLAUDE.md already documents for `v_membership_daily`: the
history table mostly holds *archived/renewed* periods and does not reliably carry a driver's
*current* membership, while `production.drivers` holds *only* the current one. The live row is added
only when history has no cycle with the same `(driverId, startDate)`, so an archived renewal is
never double-counted. Trials and zero-amount rows are excluded (58,791 trial periods exist; none is
a purchase).

⚠ **`durationDays` in the history table is unusable** — 0 on ~10% of rows (4,663 `plusplan`, 4,601
`customoffer`, 3,013 `quarterly` …). Plan length is always `DATE_DIFF(endDate, startDate)`. Cycles
outside 0–400 days are dropped: a few trial/corrupt rows carry spans of 280,000+ days.

⚠ **Cycles can OVERLAP** — a renewal bought before the old one expires opens a second period across
the same days. The driver sheet therefore expands cycles to a **distinct `(driverId, day)` set**
(`cycle_days`) and joins activity on an exact day, never on a date range. Joining the cycle list
directly counted a day inside two cycles twice and made `in_plan_active_days` (177) exceed
`lifetime_active_days` (172) on a driver with 17 cycles. `days_subscribed` is that deduped day
count, not `SUM(elapsed_days)`.

### Columns that are easy to misread

| Column | Meaning |
|---|---|
| `lifetime_*` (driver sheet) | **every** call ever made, subscribed or not — the "calls in their lifespan with us" figure. |
| `in_plan_*` (driver sheet) | only calls made **inside a paid cycle**; utilisation is computed from these, because a call made while unsubscribed is not consumption of a subscription. A driver legitimately shows 400 lifetime and 12 in-plan calls. |
| `utilisation_pct` (cycle sheet) | `active_days ÷ elapsed_days`. **Denominator is elapsed, not plan length**, so a half-finished cycle is not scored as if it were over. `elapsed_days` stops at **yesterday IST** — today is still accumulating. |
| `active_days_per_30d` (driver sheet) | in-plan active days normalised to a 30-day plan, so plan lengths compare directly: "used it on N of 30 days". |
| `cost_per_active_day` | `amount ÷ active_days` — what the driver really paid per day of use. The headline number for a short-plan pitch. |
| `number_exchanges` | rows in `businessDataset.TripsConfirmed`, driver column **`partnerId`** (~99.5% match `drivers.driverId`). One row = one **paid** phone-number exchange — the honest "did this driver actually get a customer" signal. `trips.numberExchangedCount` is a live flag with no timestamp and cannot be attributed to a cycle at all. |
| `renewed` | the driver's next paid cycle starts **within 30 days** of this one ending (a `LEAD` window over the same deduped cycle list). **FALSE by construction on a currently-running cycle** — filter `is_current_cycle = FALSE` before computing any renewal rate. |
| `segment` | assigned from the driver's **most recent COMPLETE, fully covered cycle** — never a lifetime average, which would blur a once-heavy driver who has gone quiet into the middle of the range and hide exactly the churn the sheet exists to find. |
| `short_plan_candidate` | that last complete cycle was consumed on **≤ 5 days**. Deliberately does **not** exclude current subscribers — an active subscriber whose previous cycle was barely used is exactly who a shorter plan should reach *before* they lapse. Filter on `currently_subscribed` to split win-back from pre-emptive. |

⚠ **B2B calls are attributed to `senderId`** (the driver who *placed* the call). `receiverId` is
the driver being called and is deliberately not counted — receiving a call is not consumption of
the caller's own subscription.

### ⚠ Call history is shallower than membership history

| Source | First row |
|---|---|
| `businessDataset.B2bCalls` | **2026-02-21** ← the binding constraint |
| `businessDataset.B2cCalls` | 2025-11-26 |
| `businessDataset.TripsConfirmed` | 2025-12-09 |
| `DriversMembershipHistory` | 2024-02-21 |

Only **16,826 of 60,094 cycles (28.0%)** start on or after the B2B floor. On a row with
`calls_fully_covered = FALSE` a zero means **"not recorded", not "did not call"** — use only
covered rows for plan-fit analysis. Drivers with no covered cycle are segmented
`'unknown (before call history)'` (15,346 of them) rather than scored as unused. The run prints the
covered split every time, so the caveat is never silent.

### What it found (complete + fully covered cycles, 11,993 of them)

| Active days in cycle | Cycles | Collected | Got a number exchange | **Renewed** |
|---|---|---|---|---|
| 0 — never used | 703 | ₹4.38L | 0.0% | **8.3%** |
| 1–2 | 1,591 | ₹9.87L | 8.3% | **10.2%** |
| 3–5 | 1,859 | ₹11.59L | 26.2% | **14.6%** |
| 6–10 | 2,019 | ₹12.71L | 39.3% | **24.4%** |
| 11+ | 5,821 | ₹38.97L | 42.8% | **40.6%** |

Monotonic with no exceptions: **usage predicts renewal**. 34.6% of completed cycles (4,153, ₹25.84L)
were consumed on 5 days or fewer and renew at 8–15%; the 11+ day half renews at 40.6%. 3,797 drivers
carry `short_plan_candidate = TRUE`, 469 of them currently subscribed.

**Precedent for a short plan already exists in the data**: a `daily` plan (₹93, 1,888 drivers, Apr
2024 – Jul 2026) and a `weekly` plan (₹23, 177 drivers) both ran and were retired. **45.3% of daily-plan
drivers and 40.1% of weekly-plan drivers later bought a 30-day-or-longer plan** — short plans fed the
long ones rather than cannibalising them.

⚠ **An "hourly" plan cannot be sized from these sheets.** `B2cCalls.createdAt` is a **DATE**, not a
timestamp, so there is no hour-of-day for B2C calls and no way to tell a 2-hour burst from a
day-long one. Intra-day span needs `production.realTimeCall.updatedAt` (TIMESTAMP) and
`businessDataset.B2bCalls.createdAt` (TIMESTAMP) — a separate analysis. These sheets support a
**day pass** decision; they do not support an hourly one.

## 41. Driver Growth Accounting (`reports/driver-growth.js` → `driver_growth`)

One page in the business report, straight after Active Users: seven cards for the latest shown week
and ONE chart of the 10 shown weeks — stacked bars (retained, new, resurrected above zero, churned
below it, the week's active total on top) with the **quick ratio drawn over the bars** on its own
right-hand axis, a dashed break-even line at 1.0, and each ratio point green at/above 1.0, red below.
No table, no retention rate. Source view: `reports/sql/v_driver_growth_weekly.sql` (one row per IST
week, Monday–Sunday).

**Active** = a deliberate driver action in that IST week: app screen events
(`production.driverAppScreenTimeEvents`, `driverAppScreenCountEvents`), `production.newFlowUsage`,
or a call (`production.realTimeCall` either direction, `businessDataset.B2bCalls` sender,
`businessDataset.B2cCalls` driver). Ids are joined to `production.drivers`, so the customer side of a
`realTimeCall` never counts. **Excluded:** `production.driverLocation` pings (background GPS, no human
involved) and `drivers.lastAccess` (a moving-max field, not a per-week fact). So this is **not** §16's
Weekly Active Users (lastAccess-based) and the two will not agree.

| Metric (`metricKey`) | Formula, week W |
|---|---|
| **Active Drivers** (`growth_active`) | drivers active in W |
| **Retained** (`growth_retained`) | active in W **and** in W−1 |
| **New** (`growth_new`) | active in W, and W is the first week they were **ever** active (full history) |
| **Resurrected** (`growth_resurrected`) | active in W, not in W−1, but active in some week before that |
| **Churned** (`growth_churned`) | active in W−1, **not** in W |
| **Net Change** (`growth_net`) | New + Resurrected − Churned (= Active W − Active W−1) |
| **Quick Ratio** (`growth_quick_ratio`, chart line) | (New + Resurrected) ÷ Churned — above 1.0 the active base grew, below it shrank |
| **Avg Quick Ratio (10 wks)** (`growth_quick_ratio_avg`, card) | plain average of the 10 shown weeks' quick ratios; `priorValue` holds the latest week's ratio, printed under it |

**The window — 10 weeks shown, 5 hidden.** Relative to the report date's IST week:

```
[3 history weeks, hidden] [10 SHOWN weeks] [2 recent complete weeks, hidden] [running week, never used]
```

For the 2026-09-23 report: history 8–28 Jun, shown **29 Jun – 6 Sep**, hidden 7–20 Sep, running week
from 21 Sep. The window moves by one week every Monday. The 2 recent complete weeks are held back so
every shown week has settled; the running week is incomplete and would read as mass churn. The
history weeks give the first shown week a prior week to be measured against. "New" is judged on the
driver's full history rather than a short lookback, so a driver who returns after months away counts
as resurrected, never as new.

**Cards** show the latest shown week vs the week before it: counts as % change (Churned is green when
it falls); Net Change as the absolute change, since a % change of a net figure misleads. The Quick
Ratio card is the **10-week average**, with the latest week's ratio shown beneath it instead of a delta. Series rows carry `pointDate` = the week's Monday. None of these series are in
`forecast.js` — a weekly count has no daily AI.FORECAST band. The view costs ~3s per rollup.

Example (report 2026-09-23, latest shown week 31 Aug – 6 Sep): Active 22,898 · Retained 13,965 ·
New 1,725 · Resurrected 7,208 · Churned 9,288 · Net −355 · Avg quick ratio 0.96 (latest week 0.96).

## Appendix — Known quirks to remember

1. **Monthly-averaged expenses** (§12–14): daily expense and profit numbers for a month change retroactively as expense rows land.
2. **Run-time anchored views**: state-wise distribution (§20) and guaranteed booking routes (§23) use `CURRENT_DATE`, so re-running an old `REPORT_DATE` gives windows relative to *today*.
3. **Live-table snapshots**: driver wallet balance (§6) freezes the live total at rollup time — old dates can't be faithfully re-run.
4. **Current-status funnels** (guaranteed trips, challan, club, **lead model**): counts shift as requests progress, even for past creation dates. The lead funnel (§24) counts a trip-creation cohort against the LIVE `leadAssigned` flag, so "Sold (number unlocked)" keeps rising through the day — 2026-08-20 read 29 at the 04:00 run and 31 by 11:00. The rendered PDF is a snapshot; a re-run will not reproduce it. Payment-date columns (the B2C sheet's Leads Sold Count) are stable because the event date never moves.
5. **Window styles differ**: app usage & border-tax manual/auto = **to-date**; guaranteed trips, challan, club = **full week/month**; progress pages = to-date.
6. **`driver_assigned` mismatch** (§21): prev-day includes `driverAssigningManually`, week/month don't.
7. **Test-driver exclusion** only on Wallet-based numbers; `isTest` filter missing on guaranteed booking routes.
8. **Driver LTV excludes guaranteed-trips revenue** while Total Revenue includes it.
9. **Border tax `cancelled` ≠ refunded** (§23c-ii, §37): the `cancelled` bucket never took a payment (2 of 2,346 August rows carry a payment transaction; 2,338 close in under a second), so the funnel's combined cancelled+refunded+expired stage overstates money returned — 4,019 real refunds vs 6,365 shown for August. `cancelled` and `expired` are also transient states that most refunded requests pass through.
