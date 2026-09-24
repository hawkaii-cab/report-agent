// Subscription plan-fit analysis -> two Google Sheets in Drive.
//
//   npm run sheet:subscription-usage                      build / refresh both sheets
//   SUBSCRIPTION_USAGE_DRY=true npm run sheet:subscription-usage   print the summary, write nothing
//
// "Subscription Usage by Driver"  one row per driver who ever held a paid membership (27.9k), with
//                                lifetime call / number-exchange totals and a plan-fit `segment`.
//                                This is the targeting list.
// "Subscription Usage by Cycle"   one row per paid membership cycle (60.1k) — the analytical grain,
//                                used to measure utilisation and renewal by usage bucket.
//
// THE QUESTION BOTH SHEETS EXIST TO ANSWER: which subscribers never consume the plan they bought,
// so a shorter (hourly / daily) product can be offered to them WITHOUT disturbing the drivers who
// use the monthly/quarterly plan properly. `active_days` — distinct IST days with at least one call
// inside the cycle — is the segmentation variable, not the call count: 40 calls in one afternoon is
// a day-pass customer, 40 calls across 20 days is a monthly customer, and call count alone cannot
// tell them apart.
//
// reports/sql/analysis/subscription_usage_by_cycle.sql owns every column definition and caveat;
// the by_driver query rolls the same cycles up. BUSINESS_REPORT_LOGIC.md §40 documents both.
//
// Re-runnable: each run rewrites both tabs in full from source and reuses the existing spreadsheets
// by name, so the URLs stay stable.
//
// ⚠ CALL HISTORY IS SHALLOWER THAN MEMBERSHIP HISTORY — B2bCalls only starts 2026-02-21 against
// memberships from 2024-02-21. Cycles beginning earlier carry a call count that is NOT comparable,
// so both sheets ship a `calls_fully_covered` / `covered_cycles` column and the driver sheet
// segments those drivers as 'unknown (before call history)' rather than scoring them as unused.
// The banner and the console summary both restate this — a zero on an old row means "not recorded".
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { query } = require("../reports/lib");
const {
  clients,
  scalar,
  openOrCreate,
  writeGrid,
  sheetUrl,
  MONEY_FMT,
  COUNT_FMT,
  DATE_FMT,
} = require("./sheet-export");

// Defaults to the root "Cabswale" folder, the same target customer-data uses. The other row-level
// exports each own a subfolder; these two sit beside customerData rather than inventing one.
const FOLDER_ID = process.env.SUBSCRIPTION_USAGE_FOLDER_ID || "1RmWNjRqGlR97rm7L6cwqizNcvIBH-Wkg";
const DRY = process.env.SUBSCRIPTION_USAGE_DRY === "true";
const sqlPath = (n) => path.join(__dirname, "..", "reports", "sql", "analysis", n);

// The date every call source covers, so a cycle's call counts are comparable. Mirrors the constant
// in both .sql files — B2bCalls' first row. Keep the three in sync.
const COVERAGE_FLOOR = "2026-02-21";

const ONE_DP = { type: "NUMBER", pattern: "#,##0.0" };

// `key` matches the SELECT aliases in the .sql files; `kind` drives the cell typing — see toCell()
// in service/sheet-export.js for why that matters under a RAW write.
const CYCLE_COLUMNS = [
  { key: "driver_id", header: "Driver ID", kind: "text" },
  { key: "driver_name", header: "Driver Name", kind: "text" },
  { key: "phone_no", header: "Phone No", kind: "text" },
  { key: "city", header: "City", kind: "text" },
  { key: "plan", header: "Plan", kind: "text" },
  { key: "plan_days", header: "Plan Days", kind: "num", fmt: COUNT_FMT },
  { key: "amount_paid", header: "Amount Paid", kind: "num", fmt: MONEY_FMT },
  { key: "start_date", header: "Start Date", kind: "date", fmt: DATE_FMT },
  { key: "end_date", header: "End Date", kind: "date", fmt: DATE_FMT },
  { key: "is_current_cycle", header: "Is Current Cycle", kind: "bool" },
  { key: "is_complete", header: "Is Complete", kind: "bool" },
  { key: "elapsed_days", header: "Elapsed Days", kind: "num", fmt: COUNT_FMT },
  { key: "calls_fully_covered", header: "Calls Fully Covered", kind: "bool" },
  { key: "b2c_calls", header: "B2C Calls", kind: "num", fmt: COUNT_FMT },
  { key: "b2b_calls", header: "B2B Calls", kind: "num", fmt: COUNT_FMT },
  { key: "total_calls", header: "Total Calls", kind: "num", fmt: COUNT_FMT },
  { key: "active_days", header: "Active Days", kind: "num", fmt: COUNT_FMT },
  { key: "utilisation_pct", header: "Utilisation %", kind: "num", fmt: ONE_DP },
  { key: "calls_per_active_day", header: "Calls / Active Day", kind: "num", fmt: ONE_DP },
  { key: "cost_per_active_day", header: "Cost / Active Day", kind: "num", fmt: MONEY_FMT },
  { key: "number_exchanges", header: "Number Exchanges", kind: "num", fmt: COUNT_FMT },
  { key: "exchange_amount", header: "Exchange Amount", kind: "num", fmt: MONEY_FMT },
  { key: "got_value", header: "Got Value", kind: "bool" },
  { key: "last_call_date", header: "Last Call Date", kind: "date", fmt: DATE_FMT },
  { key: "usage_bucket", header: "Usage Bucket", kind: "text" },
  { key: "renewed", header: "Renewed", kind: "bool" },
];

const DRIVER_COLUMNS = [
  { key: "driver_id", header: "Driver ID", kind: "text" },
  { key: "driver_name", header: "Driver Name", kind: "text" },
  { key: "phone_no", header: "Phone No", kind: "text" },
  { key: "city", header: "City", kind: "text" },
  { key: "onboarded_date", header: "Onboarded", kind: "date", fmt: DATE_FMT },
  { key: "currently_subscribed", header: "Currently Subscribed", kind: "bool" },
  { key: "current_plan", header: "Current Plan", kind: "text" },
  { key: "current_start", header: "Current Start", kind: "date", fmt: DATE_FMT },
  { key: "current_end", header: "Current End", kind: "date", fmt: DATE_FMT },
  { key: "days_left", header: "Days Left", kind: "num", fmt: COUNT_FMT },
  { key: "total_cycles", header: "Total Cycles", kind: "num", fmt: COUNT_FMT },
  { key: "total_paid", header: "Total Paid", kind: "num", fmt: MONEY_FMT },
  { key: "first_subscription", header: "First Subscription", kind: "date", fmt: DATE_FMT },
  { key: "last_subscription_end", header: "Last Subscription End", kind: "date", fmt: DATE_FMT },
  { key: "days_subscribed", header: "Days Subscribed", kind: "num", fmt: COUNT_FMT },
  { key: "covered_cycles", header: "Covered Cycles", kind: "num", fmt: COUNT_FMT },
  { key: "lifetime_b2c_calls", header: "Lifetime B2C Calls", kind: "num", fmt: COUNT_FMT },
  { key: "lifetime_b2b_calls", header: "Lifetime B2B Calls", kind: "num", fmt: COUNT_FMT },
  { key: "lifetime_total_calls", header: "Lifetime Total Calls", kind: "num", fmt: COUNT_FMT },
  { key: "lifetime_active_days", header: "Lifetime Active Days", kind: "num", fmt: COUNT_FMT },
  { key: "first_call_date", header: "First Call", kind: "date", fmt: DATE_FMT },
  { key: "last_call_date", header: "Last Call", kind: "date", fmt: DATE_FMT },
  { key: "days_since_last_call", header: "Days Since Last Call", kind: "num", fmt: COUNT_FMT },
  { key: "lifetime_number_exchanges", header: "Lifetime Number Exchanges", kind: "num", fmt: COUNT_FMT },
  { key: "lifetime_exchange_amount", header: "Lifetime Exchange Amount", kind: "num", fmt: MONEY_FMT },
  { key: "in_plan_calls", header: "In-Plan Calls", kind: "num", fmt: COUNT_FMT },
  { key: "in_plan_active_days", header: "In-Plan Active Days", kind: "num", fmt: COUNT_FMT },
  { key: "in_plan_number_exchanges", header: "In-Plan Number Exchanges", kind: "num", fmt: COUNT_FMT },
  { key: "lifetime_utilisation_pct", header: "Lifetime Utilisation %", kind: "num", fmt: ONE_DP },
  { key: "active_days_per_30d", header: "Active Days / 30d", kind: "num", fmt: ONE_DP },
  { key: "cost_per_active_day", header: "Cost / Active Day", kind: "num", fmt: MONEY_FMT },
  { key: "last_cycle_start", header: "Last Cycle Start", kind: "date", fmt: DATE_FMT },
  { key: "last_cycle_end", header: "Last Cycle End", kind: "date", fmt: DATE_FMT },
  { key: "last_cycle_plan", header: "Last Cycle Plan", kind: "text" },
  { key: "last_cycle_plan_days", header: "Last Cycle Plan Days", kind: "num", fmt: COUNT_FMT },
  { key: "last_cycle_active_days", header: "Last Cycle Active Days", kind: "num", fmt: COUNT_FMT },
  { key: "last_cycle_calls", header: "Last Cycle Calls", kind: "num", fmt: COUNT_FMT },
  { key: "segment", header: "Segment", kind: "text" },
  { key: "short_plan_candidate", header: "Short Plan Candidate", kind: "bool" },
];

const n = (v) => Number(scalar(v) || 0);
const inr = (v) => Math.round(v).toLocaleString("en-IN");

const cycleBanner = (s) =>
  `One row per PAID membership cycle (trials and zero-amount cycles excluded). ` +
  `"Active Days" = distinct IST days on which the driver placed at least one call (B2C + B2B) inside the cycle — this is the plan-fit variable, NOT the call count, because 40 calls in one afternoon is a day-pass customer while 40 calls across 20 days is a monthly customer. ` +
  `"Utilisation %" = Active Days / Elapsed Days, where Elapsed Days stops at YESTERDAY IST so a half-finished cycle is not scored as if it were over. ` +
  `"Cost / Active Day" = Amount Paid / Active Days — what the driver really paid per day of use. ` +
  `"Number Exchanges" counts rows in businessDataset.TripsConfirmed (driver column = partnerId): one paid phone-number exchange each, the honest "did this driver actually get a customer" signal. ` +
  `"Renewed" = the driver's next paid cycle starts within 30 days of this one ending; it is FALSE by construction on a currently-running cycle, so filter Is Current Cycle = FALSE before computing any renewal rate. ` +
  `⚠ CALL HISTORY IS SHALLOWER THAN MEMBERSHIP HISTORY: B2bCalls starts ${COVERAGE_FLOOR}, B2cCalls 2025-11-26, TripsConfirmed 2025-12-09, but memberships start 2024-02-21. On a row with Calls Fully Covered = FALSE a zero means "not recorded", NOT "did not call" — use only Calls Fully Covered = TRUE rows for plan-fit analysis. ` +
  `${inr(s.total)} cycles, ${inr(s.covered)} fully covered (${s.coveredPct}%), ${inr(s.drivers)} distinct drivers.`;

const driverBanner = (s) =>
  `One row per driver who has EVER held a paid membership. ` +
  `⚠ TWO DIFFERENT WINDOWS LIVE HERE AND ARE NOT INTERCHANGEABLE: "Lifetime ..." columns count every call the driver ever made, subscribed or not (this is the "calls in their lifespan with us" figure); "In-Plan ..." columns count only calls made INSIDE a paid cycle, and utilisation is computed from those, because a call made while unsubscribed is not consumption of a subscription. A driver can legitimately show 400 lifetime and 12 in-plan calls. ` +
  `"Active Days / 30d" normalises In-Plan Active Days to a 30-day plan so drivers on different plan lengths compare directly — read it as "used it on N of 30 days". ` +
  `"Segment" is assigned from the driver's MOST RECENT COMPLETE, FULLY COVERED cycle, never a lifetime average, which would blur a driver who used to be heavy and has gone quiet into the middle of the range and hide exactly the churn this sheet exists to find. ` +
  `"Short Plan Candidate" = that last complete cycle was consumed on 5 days or fewer. It deliberately does NOT exclude current subscribers — an active subscriber whose previous cycle was barely used is exactly who a shorter plan should reach BEFORE they lapse; filter on Currently Subscribed to split win-back from pre-emptive. ` +
  `⚠ Drivers whose cycles all predate ${COVERAGE_FLOOR} are segmented "unknown (before call history)" rather than scored as unused — their call columns are not comparable. ` +
  `${inr(s.drivers)} drivers, ${inr(s.candidates)} short-plan candidates (${inr(s.candidatesActive)} of them currently subscribed), ${inr(s.unknown)} unknown for want of call history.`;

async function syncSubscriptionUsageSheets() {
  const cycles = await query(fs.readFileSync(sqlPath("subscription_usage_by_cycle.sql"), "utf8"));
  const drivers = await query(fs.readFileSync(sqlPath("subscription_usage_by_driver.sql"), "utf8"));

  const covered = cycles.filter((r) => scalar(r.calls_fully_covered) === true);
  const cStats = {
    total: cycles.length,
    covered: covered.length,
    coveredPct: ((covered.length / cycles.length) * 100).toFixed(1),
    drivers: new Set(cycles.map((r) => scalar(r.driver_id))).size,
  };
  const dStats = {
    drivers: drivers.length,
    candidates: drivers.filter((r) => scalar(r.short_plan_candidate) === true).length,
    candidatesActive: drivers.filter(
      (r) => scalar(r.short_plan_candidate) === true && scalar(r.currently_subscribed) === true
    ).length,
    unknown: drivers.filter((r) => String(scalar(r.segment) || "").startsWith("unknown")).length,
  };

  console.log(`Subscription usage export -> folder ${FOLDER_ID}`);
  console.log(`  cycles          ${inr(cStats.total)}  (${inr(cStats.covered)} fully covered, ${cStats.coveredPct}%)`);
  console.log(`  drivers         ${inr(dStats.drivers)}`);

  // Plan fit, measured over COMPLETE + FULLY COVERED cycles only — the only rows where a zero call
  // count is a real zero and the cycle has actually finished. Printed every run so the numbers the
  // pricing decision rests on are never taken on trust from a stale note.
  const decisive = covered.filter(
    (r) => scalar(r.is_complete) === true && scalar(r.is_current_cycle) !== true
  );
  const buckets = new Map();
  for (const r of decisive) {
    const b = scalar(r.usage_bucket);
    const g = buckets.get(b) || { cycles: 0, paid: 0, renewed: 0, exch: 0 };
    g.cycles += 1;
    g.paid += n(r.amount_paid);
    g.renewed += scalar(r.renewed) === true ? 1 : 0;
    g.exch += scalar(r.got_value) === true ? 1 : 0;
    buckets.set(b, g);
  }
  console.log(`  complete + fully covered cycles: ${inr(decisive.length)}`);
  console.log("    bucket                    cycles      paid    got value   renewed");
  for (const b of [...buckets.keys()].sort()) {
    const g = buckets.get(b);
    console.log(
      `    ${b.padEnd(24)} ${String(g.cycles).padStart(6)}  ${inr(g.paid).padStart(9)}` +
        `  ${((g.exch / g.cycles) * 100).toFixed(1).padStart(8)}%  ${((g.renewed / g.cycles) * 100).toFixed(1).padStart(7)}%`
    );
  }
  console.log(`  short-plan candidates ${inr(dStats.candidates)}  (${inr(dStats.candidatesActive)} currently subscribed)`);

  if (DRY) {
    console.log("dry run — nothing written");
    return { dry: true, cycles: cycles.length, drivers: drivers.length };
  }

  const { drive, sheets } = clients();
  const out = {};
  for (const s of [
    {
      title: "Subscription Usage by Driver",
      tab: "Drivers",
      cols: DRIVER_COLUMNS,
      rows: drivers,
      banner: driverBanner(dStats),
      key: "drivers",
    },
    {
      title: "Subscription Usage by Cycle",
      tab: "Cycles",
      cols: CYCLE_COLUMNS,
      rows: cycles,
      banner: cycleBanner(cStats),
      key: "cycles",
    },
  ]) {
    const { id, sheetId, created } = await openOrCreate(drive, sheets, FOLDER_ID, s.title, s.tab);
    await writeGrid(sheets, id, sheetId, s.tab, s.cols, s.rows, s.banner);
    const url = sheetUrl(id);
    console.log(
      `  ${s.title.padEnd(29)} ${String(s.rows.length).padStart(6)} rows  ${created ? "created" : "updated"}  ${url}`
    );
    out[s.key] = { rows: s.rows.length, url, created };
  }
  console.log("done — 2 sheet(s)");
  return out;
}

if (require.main === module) {
  syncSubscriptionUsageSheets().catch((e) => {
    console.error("FATAL:", e.stack || e.message || e);
    process.exit(1);
  });
}

module.exports = { syncSubscriptionUsageSheets };
