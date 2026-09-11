# CabsWale Daily Business Report — Section & Subsection Logic Reference

This document provides a detailed reference of the SQL queries, source tables, calculations, and JavaScript mapping logic used for every section and subsection in the daily business report.

---

## 1. Value Drivers (Paid)
* **PDF Section Title:** Value Drivers (Paid)
* **Module:** `reports/value-drivers.js`
* **L3 View:** `reports/sql/v_value_provided_daily.sql`
* **Domain Meaning:** Measures the daily unique count of drivers and customers who actively engaged with any paid Cabswale service.

### Subsections & Metrics
* **Total Unique Drivers Provided Value (Paid)** (`total_unique_drivers`)
  * *Logic:* The deduplicated `COUNT(DISTINCT driverId)` over the union of all active B2B drivers, Suvidha users, B2C drivers, and B2C customers.
* **Value Customers (Phone Exchanged)** (`unique_customers`)
  * *Logic:* Unique customers who exchanged a phone number (`COUNT(DISTINCT phoneNo)` from `TripsConfirmed`).
* **B2C Unique Count** (`b2c_drivers_count`)
  * *Logic:* Unique drivers who completed a booking and paid the booking fee (`COUNT(DISTINCT partnerId)` from `TripsConfirmed`).
* **B2B Unique Count** (`b2b_drivers_count`)
  * *Logic:* Unique drivers who initiated more than 3 B2B calls (`COUNT(DISTINCT senderId)` from `B2bCalls` having `COUNT(senderId) > 3` to filter out accidental or low-volume callers).
* **Suvidha Unique Count** (`unique_suvidha_drivers`)
  * *Logic:* Unique drivers who used any of the 7 active Suvidha services.

---

## 2. Collection
* **PDF Section Title:** Gross Collection Breakdown
* **Module:** `reports/collection.js`
* **L3 View:** `reports/sql/v_collection_daily.sql`
* **Domain Meaning:** Tracks all gross inflows of cash from drivers (GST-inclusive).

### Subsections & Metrics
* **Total Collection** (`total_collection`)
  * *Logic:* Sum of all driver payments from the `Payments` table across all categories.
* **Subscription Collection** (`subscription_collection`)
  * *Logic:* Sum of payments where `category = 'subscription'`.
* **Wallet Collection** (`wallet_collection`)
  * *Logic:* Sum of payments where `category = 'wallet'` (gross recharge amounts).
* **Suvidha Collection (Direct)** (`suvidha_collected`)
  * *Logic:* Sum of payments where `category = 'suvidha'` (gross transaction amount).
* **Suvidha Tax Amount** (`suvidha_tax`)
  * *Logic:* Sum of `suvidhaTax` fields where `category = 'suvidha'`.

---

## 3. Revenue
* **PDF Section Title:** Net Revenue Breakdown
* **Module:** `reports/revenue.js`
* **Domain Meaning:** Measures pre-GST revenue earned by Cabswale (calculated as `Gross Amount / 1.18`).

### Subsections & Metrics
* **Total Revenue** (`total_revenue`)
  * *Logic:* `(Subscription Revenue + Booking Revenue + Suvidha Revenue + Guaranteed Trips Revenue) / 1.18`.
* **Subscription Revenue** (`rev_subscription_revenue`)
  * *Logic:* Net subscription collections divided by 1.18.
* **Booking Revenue** (`rev_booking_revenue`)
  * *Logic:* Net booking fees from `TripsConfirmed` divided by 1.18.
* **Suvidha Revenue** (`rev_suvidha_revenue`)
  * *Logic:* Net service charge revenue `(amount - suvidhaTax) / 1.18` from Suvidha payments.
* **Guaranteed Trips Revenue** (`rev_guaranteed_trips_revenue`)
  * *Logic:* Advance amount (`advanceAmount`) from guaranteed trips table divided by 1.18. Only includes trips whose status is `completed`.

---

## 4. Profit
* **PDF Section Title:** Profit Analytics
* **Module:** `reports/profit.js`
* **L3 View:** `reports/sql/v_profit_daily.sql`
* **Domain Meaning:** Net income after subtracting all monthly-averaged expenses from pre-GST revenue.

### Subsections & Metrics
* **Total Profit** (`total_profit`)
  * *Logic:* `Net Revenue - (Marketing Expenses + Tech Expenses + Other Expenses)`.
* **Total Revenue** (`profit_revenue`)
  * *Logic:* Composited Net Revenue (same as `total_revenue` in the Revenue section, including Completed Guaranteed Trips Revenue).
* **Total Expense** (`profit_total_expense`)
  * *Logic:* The sum of all Marketing, Tech, and Other expenses.

---

## 5. Wallet
* **PDF Section Title:** Wallet Consumption
* **Module:** `reports/consumption.js`
* **L3 Views:** `reports/sql/v_consumption_daily.sql` (debits) and `reports/sql/v_wallet_topup_daily.sql` (credits)
* **Domain Meaning:** Tracks money entering and leaving driver wallets.

### Subsections & Metrics
* **Wallet Consumption** (`wallet_consumption`)
  * *Logic:* Sum of wallet debits (`type = 'debit'`) where `category IN ('booking', 'suvidha', 'others')`.
* **Wallet Recharge** (`wallet_topup`)
  * *Logic:* Sum of wallet credits (`type = 'credit'`) where `category = 'walletTopUp'`.
* **Booking** (`booking_consumption`)
  * *Logic:* Wallet debits where `category = 'booking'`.
* **Suvidha** (`suvidha_consumption`)
  * *Logic:* Wallet debits where `category = 'suvidha'`.
* **Hold Amount (Guaranteed Trips)** (`guaranteed_hold_amount`)
  * *Logic:* Sum of `advanceAmount` from `guaranteedTrips` that are currently in active hold status (`status IN ('driverAssigned', 'driverAssigningManually', 'tripLocked', 'started')`), grouped by the trip's creation date (`createdAt`). Excluded from total Wallet Consumption.
    * *Daily:* Sums `advanceAmount` of active holds created on the report date.
    * *Weekly:* Sums `advanceAmount` of active holds created during the ISO-week of the report date.
    * *Monthly / Progress:* Sums `advanceAmount` of active holds created during the calendar month of the report date (or year-to-date for YTD).
* **Other** (`others_consumption`)
  * *Logic:* Wallet debits where `category = 'others'`.

---

## 6. Driver Wallet Balance
* **PDF Section Title:** Driver Wallet Balance
* **Module:** `reports/driver-wallet-balance.js`
* **Source Table:** `reporting.t_current_driver_balance_daily` (synced daily from `businessDataset.currentDriverBalance`)
* **Domain Meaning:** Measures the daily snapshot of the total wallet balance across all drivers.

### Data Sync Logic (Incremental Update)
During the daily rollup execution (`reports/run.js`), a `MERGE` statement synchronizes the total driver balance for the current date from the raw table `bwi-cabswalle.businessDataset.currentDriverBalance` to the history table `bwi-cabswalle.reporting.t_current_driver_balance_daily`. This is done incrementally to avoid full-table overwrites:
```sql
MERGE `bwi-cabswalle.reporting.t_current_driver_balance_daily` T
USING (
  SELECT
    DATE(syncedAt, 'Asia/Kolkata') AS syncedAt,
    SUM(balance) AS total_balance
  FROM `bwi-cabswalle.businessDataset.currentDriverBalance`
  WHERE DATE(syncedAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 0 DAY)
  GROUP BY 1
) S
ON T.syncedAt = S.syncedAt
WHEN MATCHED THEN
  UPDATE SET total_balance = S.total_balance
WHEN NOT MATCHED THEN
  INSERT (syncedAt, total_balance) VALUES (S.syncedAt, S.total_balance)
```

### Rollup & Metric Logic
* **Metric Calculation:** Fetches the daily sum of driver balances for the last 7 days (`reportDate - 6` to `reportDate`) from `reporting.t_current_driver_balance_daily`.
* **Prior Comparison:** Computes the percentage change (`pctDelta`) compared to the prior day (`reportDate - 1`).
* **Date Cutoff Logic:** The timeseries only adds points for dates that exist in the database (i.e. `balanceMap[date] !== undefined`). This prevents charts from displaying zero values or empty fields for dates prior to when the tracking table was initialized.

### PDF Presentation Layout (Daily-Only)
* **Isolated Section:** Positioned as a standalone section on Page 14, completely separated from the flow-based Wallet Consumption bifurcation.
* **Layout Constraints:** Handled in `service/render.js` by checking if the report section is `driver_wallet_balance`.
  * `isDailyTable`: True. Suppresses the "THIS WEEK" and "THIS MONTH" WTD/MTD columns, rendering a single-value KPI table showing the daily metric and prior-day comparison.
  * `isDailyChart`: True. Restricts the trend chart to a single daily value timeline, omitting the weekly/monthly grain selector tabs.

---
## 7. Driver LTV
* **PDF Section Title:** Driver LTV
* **Module:** `reports/driver-ltv.js`
* **L3 View:** `reports/sql/v_driver_ltv_daily.sql`
* **Domain Meaning:** Measures lifetime value (cumulative revenue per paying driver).

### Subsections & Metrics
* **Driver LTV** (`driver_ltv`)
  * *Logic:* `Cumulative Pre-GST Revenue ÷ Cumulative Paying Drivers` (all-time).
* **Cumulative Paying Drivers** (`driver_ltv_cum_drivers`)
  * *Logic:* A running total of unique driver IDs that have contributed at least once to the 3 revenue streams.
* **Average Subscription / year** (`subscription_commitment_months`)
  * *Logic:* Sum of subscription commitment months over the last 12 months divided by unique paying drivers. Plan lengths are mapped as: daily=1/30, weekly=0.25, monthly=1, quarterly=3, halfyearly=6, yearly=12.

---

## 8. Daily ARPU
* **PDF Section Title:** Daily ARPU
* **Module:** `reports/daily-arpu.js`
* **L3 View:** `reports/sql/v_driver_ltv_daily.sql`
* **Domain Meaning:** Daily average revenue per active paying driver.

### Subsections & Metrics
* **Daily ARPU** (`daily_arpu`)
  * *Logic:* `Daily Pre-GST Revenue ÷ Daily Paying Drivers`.
* **Daily Revenue** (`daily_arpu_revenue`)
  * *Logic:* Sum of all pre-GST revenue streams for that day.
* **Daily Paying Drivers** (`daily_arpu_drivers`)
  * *Logic:* Unique count of drivers contributing to revenue on that day.

---

## 9. Subscription Revenue
* **PDF Section Title:** Subscription Analytics
* **Module:** `reports/subscription.js`
* **L3 Views:** `reports/sql/v_subscription_daily.sql` and `reports/sql/v_membership_daily.sql`

### Subsections & Metrics
* **Subscription Revenue** (`subscription_revenue`)
  * *Logic:* `v_subscription_daily.revenue / 1.18`.
* **New User Subscription Revenue** (`new_user_subscription`)
  * *Logic:* Sum of subscription payments where the payment date matches the driver's first-ever subscription date.
* **Old User Subscription Revenue** (`old_user_subscription`)
  * *Logic:* Sum of subscription payments where the payment date is greater than the driver's first-ever subscription date (renewals).
* **Active Membership** (`active_membership`)
  * *Logic:* Count of premium memberships active on that day using period overlap (`startDate <= day <= endDate`).

---

## 10. Booking Revenue
* **PDF Section Title:** Booking Analytics
* **Module:** `reports/booking.js`
* **L3 View:** `reports/sql/v_booking_daily.sql`

### Subsections & Metrics
* **Booking Revenue** (`booking_revenue`)
  * *Logic:* `TripsConfirmed.amount / 1.18`.
* **Trips with Phone Exchange** (`trips_phone_exchange`)
  * *Logic:* `COUNT(DISTINCT tripId)` from `TripsConfirmed`.

---

## 11. Suvidha Revenue
* **PDF Section Title:** Suvidha Analytics
* **Module:** `reports/suvidha.js`
* **L3 View:** `reports/sql/v_suvidha_daily.sql`
* **Domain Meaning:** Tracks revenue and transactions for state tax check, border tax, PUC, RC mobile updates, and challans.

### Subsections & Metrics
* **Total Suvidha Revenue** (`suvidha_total_revenue`)
  * *Logic:* Net revenue (`net_revenue`) summed across all Suvidha services. For challan requests, net equals gross serviceCharge; for all other services, net is `serviceCharge / 1.18`.
* **Taxes Revenue** (`suvidha_taxes_revenue`)
  * *Logic:* Net revenue for non-challan services (state tax, PUC, etc.), which is `serviceCharge / 1.18`.
* **Challan Revenue** (`suvidha_challan_revenue`)
  * *Logic:* Net revenue for challan check (`serviceCharge / 1.18`) and challan requests (no division by 1.18).
* **Total (including GST)** (`suvidha_total_gross`)
  * *Logic:* Gross service charges (including GST).
* **Taxes (including GST)** (`suvidha_taxes_gross`)
  * *Logic:* Gross service charges for non-challan services.
* **Challan (including GST)** (`suvidha_challan_gross`)
  * *Logic:* Gross service charges for challan services.
* **Suvidha Total Collection** (`suvidha_total_collection`)
  * *Logic:* Sum of Suvidha Direct Collection and Wallet Suvidha Consumption.

---

## 12. Marketing Expenses
* **PDF Section Title:** Marketing Expense Breakdown
* **Module:** `reports/expense.js`
* **L3 View:** `reports/sql/v_expense_daily.sql`
* **Domain Meaning:** Spreads monthly-averaged marketing spend evenly over the days in each month.

### Subsections & Metrics
* **Total Marketing Expense** (`total_expense`)
  * *Logic:* Sum of Google Ads and Influencer spend.
* **Google Ads** (`google_ads`)
  * *Logic:* Monthly total divided by days in month.
* **Influencer** (`influencer`)
  * *Logic:* Monthly total divided by days in month.

---

## 13. Tech Expenses
* **PDF Section Title:** Tech Expense Breakdown
* **Module:** `reports/tech-expense.js`
* **L3 View:** `reports/sql/v_tech_expense_daily.sql`

### Subsections & Metrics
* **Total Tech Expense** (`total_tech_expense`)
  * *Logic:* Sum of all 18 tech vendor columns.
* **Vendor Breakdowns** (e.g. `google_cloud`, `customer_interakt`, `partner_interakt`, `otp_less`, `invincible`, `cashfree`, `superfone`)
  * *Logic:* Monthly vendor invoice totals divided by days in month. Only non-zero components are dynamically formatted.

---

## 14. Other Expenses
* **PDF Section Title:** Other Expense Breakdown
* **Module:** `reports/other-expense.js`
* **L3 View:** `reports/sql/v_other_expense_daily.sql`

### Subsections & Metrics
* **Total Other Expense** (`total_other_expense`)
  * *Logic:* Sum of compliance, office rents, operational, and tax vendor expenses.
* **Accounting / Legal**
  * *Logic:* Monthly Compliance/Accounting and Legal fees divided by days in month.
* **Office Rent / Office Expenses**
  * *Logic:* Rent and operational expenses for Gurgaon and Saharanpur offices spread daily.
* **Tax Vendor**
  * *Logic:* Monthly payment for the tax filing vendor spread daily.

---

## 15. Users
* **PDF Section Title:** Onboarded Premium Users
* **Module:** `reports/users.js`
* **L3 View:** `reports/sql/v_users_daily.sql`

### Subsections & Metrics
* **Onboarded Users** (`onboarded_users`)
  * *Logic:* `COUNT(*)` of drivers registered per day (from `drivers`).
* **Premium Users** (`premium_users`)
  * *Logic:* Snapshot count of active premium users (`DriverDailySnapshot.premiumDrivers`).

---

## 16. Active Users
* **PDF Section Title:** Active Users Analytics
* **Module:** `reports/active-users.js`
* **L3 View:** `reports/sql/v_active_users_daily.sql`

### Subsections & Metrics
* **Daily Active Users** (`active_users_daily`)
  * *Logic:* Snapshot of drivers opening the app on that day (`activeToday`).
* **Active Users (7 days)** (`active_users_7d`)
  * *Logic:* Snapshot count of active users in the last 7 days (`activeUsers7d`).
* **Active Users (30 days)** (`active_users_30d`)
  * *Logic:* Snapshot count of active users in the last 30 days (`activeUsers30d`).

---

## 17. Trips Analytics
* **PDF Section Title:** Trips Analytics
* **Module:** `reports/trips.js`
* **L3 View:** `reports/sql/v_trips_daily.sql`

### Subsections & Metrics
* **Trips Created** (`trips_created`)
  * *Logic:* Total trips created.
* **Trips Confirmed** (`trips_confirmed`)
  * *Logic:* Trips confirming phone exchange.
* **Lead Cost** (`lead_cost`)
  * *Logic:* Google Ads spend divided by Trips Created.
* **Trip Cost** (`trip_cost`)
  * *Logic:* Google Ads spend divided by Trips Confirmed.
* **One-Way / Round Trips**
  * *Logic:* Counts of trips grouped by `tripType`.
* **Missed / Tried / Connected Trips**
  * *Logic:* Counts grouped by execution/lead status.

---

## 18. Top 25 Routes
* **PDF Section Title:** Top 25 Routes
* **Module:** `reports/routes.js`
* **L3 Views:** `reports/sql/v_customer_routes_daily.sql` (customer booking calls) and `reports/sql/v_driver_routes.sql` (driver search routes)

---

## 19. Month-to-Date Progress
* **PDF Section Title:** Month-to-Date Progress
* **Module:** `reports/month-progress.js`
* **Domain Meaning:** Aggregates money-based metrics from the start of the current month up to the report date.

---

## 20. Year-to-Date Progress
* **PDF Section Title:** Year-to-Date Progress (Cover Page Subtitle / Appendix)
* **Module:** `reports/year-progress.js`
* **Domain Meaning:** Aggregates money-based metrics from the start of the current calendar year up to the report date.

---

## 21. Payment Distribution
* **PDF Section Title:** Payment Distribution
* **Module:** `reports/payment-distribution.js`
* **L3 View:** `reports/sql/v_payment_distribution_daily.sql`
* **Domain Meaning:** Splits active memberships by plan length.

---

## 22. State Wise Payment Distribution
* **PDF Section Title:** State Wise Payment Distribution
* **Module:** `reports/state-wise-payment-distribution.js`
* **L3 Views:** `v_state_wise_booking.sql`, `v_state_wise_subscription.sql`, and `v_state_wise_suvidha`
* **Domain Meaning:** Displays count of plans, Suvidha, and bookings distributed by geographic state.

---

## 23. Guaranteed Trips Analytics
* **PDF Section Title:** Guaranteed Trips Analytics
* **Module:** `reports/guaranteed-trips.js`
* **L3 View:** `reports/sql/v_guaranteed_trips.sql` (Bifurcation) and `reports/sql/v_guaranteed_bookings_combined.sql` (Daily view for bookings)

### Subsections & Metrics

#### Table 1: Bifurcation (Target Date Trips)
* **Total Trip Created** (`total_created_trips`)
  * *Logic:* `COUNT(*)` where trip is created on the report date.
* **Today Trips** (`today_trips`)
  * *Logic:* Count where trip `startDate` matches its creation date.
* **Tomorrow Trips** (`tomorrow_trips`)
  * *Logic:* Count where trip `startDate` is 1 day after creation date.
* **Future Trips** (`future_trips`)
  * *Logic:* Count where trip `startDate` is more than 1 day after creation date.

#### Table 2: Bookings Bifurcation (Status-Based Comparison)
Retrieves the **Prev Day** (yesterday/`reportDate`) data from the daily-wise SQL view `v_guaranteed_bookings_combined`.
For the **Current Week** and **Current Month**, it queries the raw BigQuery table `guaranteedTrips` over the specific week/month date ranges to compute exact, overlapping counts.

Metrics tracked:
1. **Bookings** (`bookings`)
   * *Logic:* `COUNT(DISTINCT tripId)` of total trips created in the range.
2. **Pending** (`pending`)
   * *Logic:* `COUNT(DISTINCT IF(status = 'pending', tripId, NULL))`.
3. **Paid** (`paid`)
   * *Logic:* `COUNT(DISTINCT IF(status = 'paid', tripId, NULL))`.
4. **Driver Assigned** (`driver_assigned`)
   * *Logic:* `COUNT(DISTINCT IF(status = 'driverAssigned', tripId, NULL))` (using the unique mutual exclusion status).
5. **Trip Locked** (`trip_locked`)
   * *Logic:* `COUNT(DISTINCT IF(status = 'tripLocked', tripId, NULL))`.
6. **Trip Started** (`trip_started`)
   * *Logic:* `COUNT(DISTINCT IF(status = 'started', tripId, NULL))`.
7. **Trip Completed** (`trip_completed`)
   * *Logic:* `COUNT(DISTINCT IF(status = 'completed', tripId, NULL))`.
8. **Cancelled Trips** (`cancelled_trips`)
   * *Logic:* `COUNT(DISTINCT IF(status IN ('cancelled', 'cancelledByDriver', 'cancelledByCustomer'), tripId, NULL))` (combined cancelled statuses).

---

## 24. Guaranteed Booking Routes
* **PDF Section Title:** Guaranteed Booking Routes
* **Module:** `reports/guaranteed-booking-routes.js`
* **L3 View:** `reports/sql/v_guaranteed_booking_routes_combined.sql`
* **Domain Meaning:** Shows the top 25 routes for driver guaranteed trips.
* **Logic:** Concatenates the source and drop cities of the guaranteed trip routes, counts their occurrences, and sorts by volume in descending order to output the top 25.

---

## 25. App Usage
* **PDF Section Title:** App Usage
* **Module:** `reports/app-usage.js`
* **Domain Meaning:** Tracks the number of distinct drivers using each application feature across Prev Day, Current Week, and Current Month.
* **Logic:** Maps feature names to Technical screen names using a CTE (`screen_mapping`), left joins screen count events (`driverAppScreenCountEvents`) and calculates the **distinct count of driver IDs (`COUNT(DISTINCT driverId)`)** for the target day, current week range, and current month range, and displays the counts sorted by month-to-date counts descending.
* **Layout:** This section is configured to only render the header banner and the feature counts table, explicitly bypassing the default KPI grid and trend charts.

---

## 26. Support Tickets
* **PDF Section Title:** Support Tickets
* **Module:** `reports/support-tickets.js`
* **Domain Meaning:** Displays a month-to-date snapshot of help desk support tickets — tickets raised from the 1st of the report month through the report day — grouped by category, at their current workflow states.
* **Logic:** Reduces `production.supportTickets` (one row per ticket update) to each ticket's latest row, then counts tickets raised (IST) in the month-to-date window and their status groups (open, inProgress, hold, resolved) as `headline` metrics, category-level status splits as `breakdown` metrics, and per-agent counts for three fixed agents (`Raahi Auto`, `himani (A)`, `tanisha (B)`) as `agent_data` metrics. Full detail in BUSINESS_REPORT_LOGIC.md §26.
* **Layout:** Configured as a standalone page with no trend charts, displaying 5 neobrutalist KPI cards for totals, a detailed category table, and a three-row agent performance table.


