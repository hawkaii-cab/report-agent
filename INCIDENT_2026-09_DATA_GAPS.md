# Data gaps, September 2026: what broke, why, and how to recover

**Status:** open. Checked 21 Sep 2026, 15:40 IST.
**Evidence used:** BigQuery table metadata, `region-us.INFORMATION_SCHEMA.JOBS_BY_PROJECT`, row counts
per day, and the sync code in `bwi-cabswalle/functions/process/bigQuerySync.js` (branch
`walletSubscriptionSync`, HEAD `8288c627`). Cloud Function logs were **not** read (gcloud auth had
expired); the two points that depend on them are marked *needs logs*.

---

## Summary

Two separate failures of the nightly sync `bigQuerySync-syncTableDaily` (02:00 IST), plus two older
unrelated holes.

| # | Failure | Since | Effect |
|---|---|---|---|
| **A** | Half-deployed schema change (`membershipByWallet`) | 18 Sep | `production.drivers` empty; all driver tables frozen at **17 Sep 02:12 IST** |
| **B** | The 19 Sep nightly run never reached BigQuery | 19 Sep | **18 Sep** missing from calls, B2B calls, number exchanges, driver daily stats, driver snapshot |
| C | Silent failure loading `realTimeCall` on 4 Sep | 4 Sep | **3 Sep** B2C calls missing |
| D | Border-tax change stream stopped | 11 Sep 21:25 → 14 Sep 08:54 IST | 3 days of border-tax requests missing |

**Almost everything is recoverable from Firestore.** The one exception is the per-day driver
activity counts (active today / 7-day / 30-day) for 17–21 Sep, which can only be approximated.

**Do step 0 today:** every night that passes adds another wrong driver-snapshot row.

---

## 1. What is missing

| Table | What's missing | Cause |
|---|---|---|
| `production.drivers` | **All rows.** Recreated empty at 23:59 IST every night since 17 Sep and never refilled | A |
| `businessDataset.drivers` | No updates since 17 Sep 02:12 IST (481,307 rows, newest `lastAccess` 17 Sep 02:02) | A |
| `businessDataset.DriverRoutes`, `DriverNotificationCities` | No updates since 17 Sep 02:19 IST | A |
| `businessDataset.DriverDailySnapshot` | 18 Sep row missing. 17, 19, 20 Sep rows wrong (details in §5, step 3) | A + B |
| `production.realTimeCall` → `businessDataset.B2cCalls` | 18 Sep: 0 rows (normal ~1,700–2,100). 3 Sep: 0 rows | B, C |
| `production.calls` → `businessDataset.B2bCalls` | 18 Sep: 0 rows (normal ~4,800–5,900) | B |
| `production.partnerBookingWalletTransactions` → `businessDataset.TripsConfirmed` | 18 Sep: 0 rows. The wallet (`production.WalletRaw`) shows 27 exchanges, ₹4,543 that day | B |
| `production.driverDailyStats` | 18 Sep: 0 rows (normal ~19,000) | B |
| `production.borderTaxRequests(Raw)` → `businessDataset.SuvidhaBorderTax` | 11 Sep 21:25 → 14 Sep 08:54 IST | D |

Also low but **not explained by the sync**: 28 Aug (calls, both payments tables and border tax
all low on the same day) and 18 Aug (trips, customer signups and calls ~25% of normal). Several
independent pipelines dipped at once, which points to a source-side problem. Needs checking against
Firestore.

---

## 2. Cause A: the driver tables

### Timeline (from BigQuery job history)

| When (IST) | Who | What happened |
|---|---|---|
| 17 Sep 02:12 | nightly sync | **Last successful** `MERGE businessDataset.drivers` |
| 17 Sep 11:10 | commit `766d3abe` | "Sync wallet membership fields to BigQuery" on branch `walletSubscriptionSync` (not merged to main). Adds `membershipByWallet` to `tableSchema.drivers`, to the Firestore → BigQuery mapper, and to the `syncBusinessDrivers` MERGE |
| 17 Sep 11:49 | vivek.rawat@cabswale.in | `ALTER TABLE` adds the column to `production.drivers` and `businessDataset.drivers` |
| 17 Sep, after 11:10 | deploy | `syncTableDaily` redeployed with the new code. **`deleteTable` was not redeployed**, so it still holds the old schema |
| 17 Sep 23:59 | `bigQuerySync-deleteTable` | `DROP` + `CREATE production.drivers` from the **old** schema. The column is gone again |
| 18 Sep ~02:00 | nightly sync | `syncCollection('drivers')` streams 481k rows that include `membershipByWallet` into a table without it. BigQuery rejects every row ("no such field"); `insertBulk` logs the error and carries on. **The table stays empty.** *(Inferred; the insert errors are only in Cloud Logging. Needs logs.)* |
| 18 Sep 02:17 | nightly sync | `MERGE businessDataset.drivers` fails: **`Name membershipByWallet not found inside S at [20:36]`** |
| 20 Sep 02:16, 21 Sep 02:17 | nightly sync | Same error. 23:59 each night recreates the table empty again |

### Knock-on effects
- `syncDriverRoutes` and `syncNotificationCities` read `production.drivers`. Neither has written
  since 17 Sep 02:19.
- `snapshotDriverDaily` **still runs** after the failed driver update (it doesn't check), so it
  freezes stale data into a row that is never rewritten.
- These report-agent readers of `production.drivers` got nothing from 18 Sep on:
  - the campaign sheet (`driverName`, phone → driver lookup);
  - Lead Vendors (signup date blank for all 113);
  - the subscription section's renewal/expiry queries (`reports/subscription.js`).

### ⚠ Why `businessDataset.drivers` wasn't wiped, and how it still could be
`syncBusinessDrivers` ends with `WHEN NOT MATCHED BY SOURCE THEN DELETE`. Run against an empty
`production.drivers`, it deletes **all 481,307 drivers**. It survived only because the MERGE errors
out. **If anyone adds the column to the empty `production.drivers` and runs `syncBusinessDrivers`
before refilling it, the table is wiped.** Follow the order in §5.

---

## 3. Cause B: the 19 Sep run that never happened

- On normal nights the sync issues ~37 BigQuery jobs between ~02:16 and 03:00 IST, after about
  16 minutes of Firestore reads. **On 19 Sep it issued none.** The only job at that hour was an
  unrelated scheduled query at 03:01.
- 14 Sep looks the same. The code comment there says Cloud Scheduler fired twice and the 8 GiB
  instance ran out of memory. That was fixed by commit `4f62e139` (`concurrency: 1, maxInstances: 1`),
  yet 19 Sep still failed. **Needs logs:** was it not triggered, out of memory, or a crash?
- **Why one missed night becomes a permanent hole:** every load uses "yesterday, relative to now"
  (`getNDayStartTimestamp(1)`…`(0)`). A missed night is never picked up later. On 14 Sep
  parthib@cabswale.ai re-ran the sync by hand at ~12:19 the same day, which is why 13 Sep has no
  hole. Nobody re-ran it on 19 Sep.

Logs to pull (gen2 functions run as Cloud Run services):
```
gcloud logging read 'resource.type="cloud_run_revision"
  AND resource.labels.service_name="bigquerysync-synctabledaily"
  AND timestamp>="2026-09-18T20:25:00Z" AND timestamp<="2026-09-18T21:45:00Z"' \
  --project=bwi-cabswalle --limit=300
```
Also check the execution history of the Cloud Scheduler job
`firebase-schedule-bigQuerySync-syncTableDaily-<region>` for 19 Sep 02:00.

## 4. Causes C and D

- **C, 3 Sep:** the 4 Sep run happened (02:18–02:30) but loaded no `realTimeCall` rows for 3 Sep.
  `syncCollection` catches every error and only logs it, so this failed silently. Needs logs for
  4 Sep ~02:00–02:15.
- **D, border tax:** the Firestore → BigQuery change stream for `borderTaxRequests` stopped at
  11 Sep 21:25 and resumed at 14 Sep 08:54 IST without replaying the gap. Re-running any export
  cannot fix this; only a Firestore backfill can.

---

## 5. Recovery, in this order

### Step 0: stop further damage (today, before 23:59 IST)
1. Deploy **both** functions from one reviewed commit that has `membershipByWallet` in
   `tableSchema.drivers`:
   ```
   firebase deploy --only functions:bigQuerySync.syncTableDaily,functions:bigQuerySync.deleteTable
   ```
   (Or remove the column from `syncTableDaily` instead. The point is that both run the same schema.)
2. Strongly recommended in the same deploy:
   - `syncBusinessDrivers`: abort if `production.drivers` has fewer rows than ~95% of
     `businessDataset.drivers`.
   - `snapshotDriverDaily`: skip when `syncBusinessDrivers` failed.

### Step 1: refill the driver tables (current state, fully recoverable)
1. If step 0 isn't deployed yet: `ALTER TABLE production.drivers ADD COLUMN IF NOT EXISTS membershipByWallet BOOL;`
2. Run **only** `syncCollection('drivers', 'partner')`.
   **Do not trigger the whole `syncTableDaily`:** its other loads append without dedupe and would
   duplicate 20 Sep in `realTimeCall`, `calls` and `partnerBookingWalletTransactions`.
3. Check `SELECT COUNT(*) FROM production.drivers` ≈ the Firestore `drivers` count (≥ 481k).
   **Only then** continue.
4. Run `syncBusinessDrivers()`, `syncDriverRoutes()`, `syncNotificationCities()`,
   `syncDriverProfile()`, `syncDriverRanking()`, `updateTopDriverList()`.
5. Check `SELECT MAX(lastAccess) FROM businessDataset.drivers` is today.

### Step 2: backfill 18 Sep (and 3 Sep) from Firestore
The Firestore documents still exist. This needs a one-off run of the same `syncCollection` logic
with the window **pinned to [2026-09-18 00:00, 2026-09-19 00:00) IST** instead of
`getNDayStartTimestamp(1)/(0)`:

| Load | Firestore db | Days |
|---|---|---|
| `realTimeCall` | customer | 18 Sep, 3 Sep |
| `calls` | partner | 18 Sep |
| `partnerBookingWalletTransactions` | partner | 18 Sep |
| `driverDailyStats` via `syncDriverAnalytics` with `currentDate = '2026-09-18'` | partner | 18 Sep |

⚠ These loads **append**. Run each exactly once, and first confirm the day is still empty:
```sql
SELECT 'realTimeCall 18' t, COUNT(*) n FROM `bwi-cabswalle.production.realTimeCall` WHERE createdAt = '2026-09-18'
UNION ALL SELECT 'realTimeCall 03', COUNT(*) FROM `bwi-cabswalle.production.realTimeCall` WHERE createdAt = '2026-09-03'
UNION ALL SELECT 'calls 18', COUNT(*) FROM `bwi-cabswalle.production.calls` WHERE DATE(createdAt,'Asia/Kolkata') = '2026-09-18'
UNION ALL SELECT 'pbwt 18', COUNT(*) FROM `bwi-cabswalle.production.partnerBookingWalletTransactions` WHERE DATE(createdAt,'Asia/Kolkata') = '2026-09-18'
UNION ALL SELECT 'dds 18', COUNT(*) FROM `bwi-cabswalle.production.driverDailyStats` WHERE date = '2026-09-18';
-- all five must be 0 before backfilling
```
- `syncDriverAnalytics` also runs `summarizeAllDriverData`, which recomputes each driver's totals
  from scratch, so it is safe to repeat.
- `syncDailyAnalytics` (Firestore `analytics/count` counters) never ran for 18 Sep. It uses
  `FieldValue.increment`: run it once for that date or not at all.

Then run these MERGEs; they are safe to repeat:
`syncB2cCalls('2026-09-18','2026-09-19')`, `syncB2cCalls('2026-09-03','2026-09-04')`,
`syncB2bCalls('2026-09-18','2026-09-19')`, `syncBusinessTripsConfirmed()`.

### Step 3: repair `DriverDailySnapshot`

| Row | Current value | Problem |
|---|---|---|
| 16 Sep | active today 8,037 | correct |
| 17 Sep | active today 2,030 | counts only 00:00–02:12 (the data froze mid-night) |
| 18 Sep | *missing* | run never happened |
| 19 Sep | active today 0, 7-day 19,468 | driver data frozen |
| 20 Sep | active today 0, 7-day 16,811 | driver data frozen |
| 21 Sep+ | will be wrong every night until step 1 is done | |

Premium drivers (72,738) and active memberships (4,999) have been stuck at the 16 Sep values in
every row since.

- `lastAccess` is a single value per driver that keeps moving, so the true per-day activity for
  17–21 Sep **cannot be recomputed**.
- **Best approximation:** distinct drivers per day in `production.driverAppScreenCountEvents`, an
  independent source that kept working: 8,292 (18 Sep), 7,807 (19 Sep), 7,555 (20 Sep). It reads
  ~5% above the snapshot on normal days (8,421 vs 8,037 on 16 Sep), so flag these rows as
  reconstructed.
- Premium / memberships: carry forward, or reconstruct with the membership-period overlap that
  `reports/sql/v_membership_daily.sql` uses for days before 28 May.
- `snapshotDriverDaily` only inserts a date that is absent, so **DELETE the bad rows first**, then
  insert corrected ones. (Precedent: the 14 Sep row was corrected by hand with an UPDATE at 13:28.)

### Step 4: border tax, 11–14 Sep
Backfill from Firestore: read `borderTaxRequests` documents with `updatedAt` inside
[11 Sep 21:25, 14 Sep 08:54] IST, write them into `production.borderTaxRequestsRaw`
(`eventAt = updatedAt`), then run the existing raw → table MERGE and the Suvidha business-dataset
sync.

### Step 5: re-run the report-agent outputs (after steps 1–4)
```
REPORT_DATE=2026-09-17 npm run report:run      # repeat for 18, 19, 20, 21 Sep
REPORT_DATE=2026-09-17 npm run report:exception:run   # same dates
WEEKLY_SHEETS_ONLY=leads,b2c_calls,b2b_routes,driver_routes npm run sheet:weekly
npm run sheet:campaign
npm run suvidha:drive -- 2026-09               # after step 4
npm run finance:daily -- 2026-09               # after step 4
```
- **B2C Report sheet, 18 Sep row:** the sheet never overwrites a filled cell, so its zeros must be
  corrected by hand.
- **"Phone Number Exchanges 2026-09-14 to 2026-09-20" sheet:** re-run to fill the one driver with
  no name or phone.

---

## 6. Recoverable vs lost

| | Recoverable? |
|---|---|
| `production.drivers`, `businessDataset.drivers`, DriverRoutes, NotificationCities, DriverProfile | **Yes**, fully (current-state tables, step 1) |
| 18 Sep calls, B2B calls, number exchanges, driver daily stats; 3 Sep B2C calls | **Yes**, from Firestore (step 2) |
| Border tax 11–14 Sep | **Yes**, from Firestore (step 4) |
| Driver snapshot premium / memberships 17–21 Sep | Approximately (step 3) |
| Driver snapshot active today / 7-day / 30-day, 17–21 Sep | **No.** Approximation only (step 3) |
| 28 Aug and 18 Aug low days | Unknown; check Firestore first |

---

## 7. Stopping it happening again

1. **Deploy the `bigQuerySync` functions together from one reviewed commit.** `deleteTable` and
   `syncTableDaily` share the drivers schema, and deploying them separately from an unmerged branch
   is what caused A.
2. **Stop swallowing total failures.** `insertBulk` should throw when every row is rejected, and
   `syncCollection` should re-throw, so a dead load fails loudly.
3. **Guard `syncBusinessDrivers`** against an empty or short source, because of its
   `NOT MATCHED BY SOURCE THEN DELETE`.
4. **Replace the nightly DROP/CREATE of `production.drivers` / `users`** with a load into a staging
   table plus a swap (or one `WRITE_TRUNCATE` load job). A failed refill then leaves yesterday's
   data instead of an empty table. This bit on 14 Sep and again now.
5. **Pass the target date into the "yesterday" loads** so a missed night can be re-run later
   without duplicating other days.
6. **Alert on zero-row days and stale tables** every morning, using the same checks behind this
   report. The report-agent exception summary could carry it.
