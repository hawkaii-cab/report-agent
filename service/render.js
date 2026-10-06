// M2 — render the daily executive PDF from reporting.ReportMetrics / ReportTimeseries.
// The rollup (reports/run.js) computes every number; this module only lays them out.
//   REPORT_DATE=YYYY-MM-DD   override the report day (default: yesterday IST)
// Output: ./out/report-<date>.pdf
const path = require("path");
require("dotenv").config({
  path: path.join(__dirname, "..", ".env"),
  quiet: true,
});
const fs = require("fs");
const pdfmake = require("pdfmake");
const { query, yesterdayIST, formatWeekLabel, formatMonthLabel, weekStartMonday, monthStart, addMonths, addDays, pctDelta } = require("../reports/lib");
const {
  areaChart,
  barChart,
  stackedAreaChart,
  areaBasicChart,
  miniTrendChart,
  waterfallChart,
  pctBarChart,
  stackedBarChart,
  recoveryFlowChart,
  growthAccountingChart,
  fmtShort,
} = require("./charts");
const {
  FOLDER_URL: SUVIDHA_DRIVE_URL,
  PRODUCT_FOLDER_URL: PRODUCT_DRIVE_URL,
  LEAD_FOLDER_URL: LEAD_DRIVE_URL,
  getLatestReportUrl,
  getLatestProductReportUrl,
  getLatestLeadReportUrl,
} = require("./drive");

// --- fonts: Ubuntu (clean, modern business sans; verified to carry the ₹ glyph) ---
// Bundled in-repo (service/fonts) so they ship with the deploy — the Cloud Run buildpack
// image has no system Ubuntu fonts, and pointing at /usr/share/fonts there crashes render
// with ENOENT. The bundled bytes are the same files used locally, so output is identical.
const FONT_DIR = path.join(__dirname, "fonts");
pdfmake.setFonts({
  Ubuntu: {
    normal: path.join(FONT_DIR, "Ubuntu-R.ttf"),
    bold: path.join(FONT_DIR, "Ubuntu-B.ttf"),
    italics: path.join(FONT_DIR, "Ubuntu-RI.ttf"),
    bolditalics: path.join(FONT_DIR, "Ubuntu-BI.ttf"),
  },
});
pdfmake.setLocalAccessPolicy((p) => p.startsWith(FONT_DIR)); // fonts only
pdfmake.setUrlAccessPolicy(() => false); // no external fetches

// --- brand palette: #1E104E indigo · #452E5A plum · #FF653F coral · #FFC85C gold ---
const INDIGO = "#1E104E";
const PLUM = "#452E5A";
const CORAL = "#FF653F";
const GOLD = "#FFC85C";
const BRAND = INDIGO;
const INK = INDIGO; // body text in deep indigo
const MUTED = "#6b7280";
const UP = "#16a34a"; // delta semantics kept green/red for data clarity
const DOWN = "#dc2626";
const CARD = "#f4f6f9";
const ALERT = CORAL; // metric outside its AI.FORECAST expected range
// Section / KPI-group accents cycle these (gold reserved for the cover — low contrast as text).
const PALETTE = [INDIGO, PLUM, CORAL];
// KPI-group accents on the KEY METRICS page — the full brand palette, with gold darkened
// to #E0A21A so it stays legible as title text on white (raw #FFC85C is too pale).
const GOLD_INK = "#E0A21A";
const GROUP_PALETTE = [INDIGO, PLUM, CORAL, GOLD_INK];

// Permanent per-grain chart colours (merged report) — three unmistakably different hues
// (orange / dark-purple / gold) so daily, weekly and monthly never blur together.
const GRAIN_DAILY = CORAL;    // orange
const GRAIN_WEEKLY = INDIGO;  // dark purple
const GRAIN_MONTHLY = "#E0A21A"; // deep gold/amber (palette gold darkened for line legibility)
const GRAIN_PARTIAL = PLUM;   // the dashed "to-date" point

// Short "what is this" captions for each charted series (merged report sub-section headers).
// Composite metrics name their make-up so the caption doubles as the breakdown.
const SERIES_DESC = {
  total_unique_drivers: "Unique paid drivers — B2B + B2C + Suvidha",
  unique_customers: "Customers who exchanged a phone number",
  total_collection: "Gross money in — subscription + wallet + suvidha",
  total_revenue: "Net take (GST-excluded) — subscription + booking + suvidha",
  total_profit: "Revenue minus all expenses",
  wallet_topup: "Money in to driver wallets (recharge)",
  wallet_consumption: "Money out of driver wallets — booking + suvidha + others",
  booking_consumption: "Wallet spend on bookings",
  suvidha_consumption: "Wallet spend on Suvidha",
  membership_wallet_consumption: "Wallet spend on membership purchases",
  membership_wallet_purchases: "Memberships bought from the wallet",
  driver_wallet_balance_weekly: "Wallet liability at each week's close",
  driver_ltv: "Cumulative pre-GST revenue per paying driver",
  daily_arpu: "Revenue per paying driver",
  subscription_revenue: "Subscription payments (GST-excluded) — new + renewals",
  new_user_subscription: "First-ever subscription payments",
  old_user_subscription: "Renewal subscription payments",
  active_membership: "Drivers with an active membership — production.drivers' membershipActive count, snapshotted daily",
  booking_revenue: "CabsWale's take from bookings",
  trips_phone_exchange: "Trips where a phone number was exchanged",
  trips_created: "Total trips created (all types)",
  customers_creating_trips: "Unique customers who created trips",
  trips_confirmed: "Trips where a phone number was exchanged (confirmed)",
  lead_cost: "Google Ads spend ÷ trips created",
  trip_cost: "Google Ads spend ÷ trips confirmed",
  missed_trips: "Missed trips",
  tried_trips: "Tried trips",
  suvidha_total_revenue: "Suvidha service-charge revenue — taxes + challan",
  active_users_daily: "Drivers active that day (DAU)",
  active_users_7d: "Distinct drivers active in the trailing 7 days",
  active_users_30d: "Distinct drivers active in the trailing 30 days",
};

// Stock (point-in-time level) metrics: their week/month value is the *current count*,
// not a to-date sum — so the "running total" reading of THIS WEEK / THIS MONTH doesn't
// apply. The breakdown-table caption appends its exception note only when one of these
// keys is present in that section's table (premium_users → Users, active_membership →
// Subscription). Flow counts (e.g. b2b_drivers_count) are NOT here — they DO sum.
const STOCK_KEYS = new Set([
  "premium_users", "premium_users_daily", "active_membership",
  "active_users_daily", "active_users_7d", "active_users_30d",
  "driver_wallet_balance",
  // Lead panel: money currently HELD as advance deposits, and the drivers holding it.
  // Deposit Collected (`lead_deposit_collected`) is the matching flow and is NOT here.
  "lead_deposit_float", "lead_active_depositors",
]);

// --- cover palette ---
const CW_NAVY = INDIGO;
const CW_NAVY2 = PLUM;
const CW_YELLOW = GOLD;
const CW_TAGLINE = "#B9A9D6";
const CW_WHITE = "#FFFFFF";
const PAGE_W_PT = 595.28; // A4 width in pt

// --- render config (grain-neutral) ---
// Daily is the default; renderPdf(reportDate, outDir, cfg) overrides per call (e.g. weekly).
// CFG is reset to defaults at the top of every renderPdf() so grains can't leak state if
// daily + weekly ever render in one process. Nothing here assumes a grain or a point count.
const DEFAULT_CFG = {
  heroTitle: "DAILY REPORT",
  deltaSuffix: "vs prev day",
  xLabelFormatter: (d) => d.slice(8), // 'YYYY-MM-DD' -> 'DD'
  includeMonthPage: true,
  includeForecastCaption: true,
  metricsTable: "ReportMetrics",
  seriesTable: "ReportTimeseries",
  subtitle: null, // null -> prettyDate(reportDate)
  sectionTitle: {}, // { [reportName]: { title, caption } } — overrides heading / chart caption
  chartCaption: null, // small clarifier under each section heading (e.g. what an x-axis point means)
  filePrefix: "report",
  // Merged report: keep the full daily layout and ALSO append a small 7-week + 7-month
  // chart per section (primary metric), with a dashed week-/month-to-date point on flows.
  mergedHorizons: false,
  includeYearPage: false, // year-to-date KPI page (reportName 'year_progress')
  // null -> all SECTIONS / all COVER_KPIS groups. An array filters the report down to
  // those section names / KPI-group titles (the Product Report uses both).
  sectionNames: null,
  kpiGroups: null,
  skipKpiPages: false,
  // Extra KEY METRICS cards for this report only, appended to an existing COVER_KPIS
  // group: { [groupTitle]: [{ key, label }] }. Lets the Product Report carry a KPI the
  // business report shouldn't show, without forking the shared COVER_KPIS list.
  extraKpiItems: null,
  // Sections dropped from this report. Only consulted when `sectionNames` is null, so a
  // report that lists its sections explicitly (the Product Report) is unaffected.
  // The drop-off funnels are product analytics, not business numbers — they live in the
  // Product Report only (removed from the business report 2026-08-03).
  excludeSectionNames: ["challan_funnel", "border_tax_funnel", "state_tax_funnel", "sos_funnel", "support_funnel", "stay_funnel", "flow_distribution"],
  // KPI groups dropped from this report's KEY METRICS / month-to-date / year-to-date pages.
  // Same rule as excludeSectionNames: only consulted when `kpiGroups` is null, so a report
  // that whitelists its groups (the Product and Lead reports) is unaffected. The Leads group
  // is excluded here because the business report carries Lead Sales Revenue inside the
  // Revenue group instead of as a block of its own.
  excludeKpiGroups: ["Leads"],
  // Closing-page buttons linking the Drive-published detail PDFs (Suvidha / Product / Lead).
  // The detail reports themselves turn this off so they don't link to each other.
  includeDetailHandoff: true,
  // Render the lead model as its full five-block section. Only the Lead Model Report does;
  // everywhere else the one-page summary stands in and links out to it (2026-08-11 split).
  leadModelFull: false,
  // Stack the prev-day / month-to-date / year-to-date KPI horizons as labelled bands on ONE
  // page instead of giving each a page of its own. Only worth turning on for a report with
  // one or two KPI groups — the business report fits several groups on each horizon page, so
  // it keeps the per-page layout.
  compactKpiPages: false,
  // Daily-chart heights (pt). The merged report shrinks these to make room for the
  // weekly/monthly mini-charts beneath each section.
  chartHeights: { single: 280, multi: 240, stacked: 280 },
};
let CFG = { ...DEFAULT_CFG };

// Report layout order. `color` is the section accent; the chart is a stacked-area
// composition when `components` is set (its category series, bottom->top of stack),
// otherwise a single-series chart of `series` in the section colour — `chartType`
// 'area' for revenue trends, 'bar' for daily counts.
const SECTIONS = [
  // FIRST section, immediately after the KEY METRICS pages — the wallet liability is the
  // number the report opens on. One headline card (the balance) + the FIFO Money Aging
  // table + three liability trends (weekly, daily, last 30 days). `noChart` skips the
  // GENERIC chart stage; the three trends are drawn by a dedicated block in reportSection()
  // (search "Liability trends"). The aging rows are drawn by their own table, not by the
  // generic breakdown table, so the `dwb_aging_*` keys are filtered out of `breakdown`.
  {
    name: "driver_wallet_balance",
    title: "Driver Wallet Analytics",
    series: "driver_wallet_balance",
    color: "#4f46e5",
    chartType: "area-basic",
    noChart: true,
  },
  {
    name: "value_drivers",
    title: "Drivers Benefited",
    series: "total_unique_drivers",
    color: "#0d9488",
    breakdownLabel: "Drivers Benefited",
    multiCharts: [
      { series: "total_unique_drivers", title: "Drivers Benefited" },
      { series: "unique_customers", title: "Value Customers (Phone Exchanged)" },
    ],
  },
  {
    name: "collection",
    title: "Collection",
    series: "total_collection",
    color: "#2563eb",
    chartType: "area-basic",
    seriesLabel: "Total Collection (subscription + wallet + suvidha + lead deposits)",
  },
  {
    name: "revenue",
    title: "Revenue",
    series: "total_revenue",
    color: "#b45309",
    chartType: "area-basic",
    seriesLabel: "Total Revenue (subscription + booking + suvidha net)",
  },
  {
    name: "profit",
    title: "Profit",
    series: "total_profit",
    color: "#16a34a",
    chartType: "area-basic",
    breakdownLabel: "Profit Breakdown",
    seriesLabel: "Total Profit Trend",
  },
  {
    name: "consumption",
    title: "Wallet",
    series: "wallet_consumption",
    color: "#4f46e5",
    breakdownLabel: "Wallet Consumption",
    multiCharts: [
      { series: "wallet_topup", title: "Wallet Recharge" },
      {
        series: "wallet_consumption",
        title: "Wallet Consumption",
      },
      { series: "booking_consumption", title: "Booking" },
      { series: "suvidha_consumption", title: "Suvidha" },
    ],
  },
  {
    name: "driver_ltv",
    title: "Driver LTV",
    series: "driver_ltv",
    color: "#0d9488",
    chartType: "area-basic",
    seriesLabel: "Pre-GST Revenue per Paying Driver (cumulative-to-date, all-time)",
  },
  {
    name: "daily_arpu",
    title: "ARPU",
    series: "daily_arpu",
    color: "#be123c",
    chartType: "area-basic",
    seriesLabel: "Revenue per Paying Driver",
  },
  {
    name: "subscription",
    title: "Subscription Revenue",
    series: "subscription_revenue",
    color: "#7c3aed",
    multiCharts: [
      { series: "subscription_revenue", title: "Total Subscription Revenue" },
      {
        series: "new_user_subscription",
        title: "New User Subscription Revenue",
      },
      {
        series: "old_user_subscription",
        title: "Old User Subscription Revenue",
      },
    ],
    // Merged BUSINESS REPORT only: day/week/month trend block for the active-membership
    // stock. Kept out of `multiCharts` (which both reports read) so the daily standalone
    // report is unchanged.
    mergedExtraCharts: [
      { series: "active_membership", title: "Active Membership" },
    ],
  },
  {
    name: "booking",
    title: "Booking Revenue",
    series: "booking_revenue",
    color: "#0891b2",
    multiCharts: [
      { series: "booking_revenue", title: "Booking Revenue" },
      { series: "trips_phone_exchange", title: "Trips with Phone Exchange" },
    ],
  },
  {
    name: "suvidha",
    title: "Suvidha Revenue",
    series: "suvidha_total_revenue",
    color: "#ea580c",
    multiCharts: [
      { series: "suvidha_total_revenue", title: "Total Suvidha Revenue" },
      { series: "suvidha_taxes_revenue", title: "Taxes Revenue" },
      { series: "suvidha_challan_revenue", title: "Challan Revenue" },
    ],
  },
  {
    name: "expenses",
    title: "Marketing Expenses",
    series: "total_expense",
    color: "#6366f1",
    chartType: "area-basic",
    breakdownLabel: "Marketing Expenses Breakdown",
    seriesLabel: "Total Marketing Expense Trend",
  },
  {
    name: "tech_expenses",
    title: "Tech Expenses",
    series: "total_tech_expense",
    color: "#0284c7",
    chartType: "area-basic",
    breakdownLabel: "Tech Expenses Breakdown",
    seriesLabel: "Total Tech Expense Trend",
  },
  {
    name: "other_expenses",
    title: "Other Expenses",
    series: "total_other_expense",
    color: "#9333ea",
    breakdownLabel: "Other Expenses Breakdown",
    components: ["accounting", "legal", "office_rent", "office_expenses", "tax_vendor"],
  },
  {
    name: "users",
    title: "Users",
    series: "onboarded_users",
    color: "#16a34a",
    multiCharts: [
      { series: "onboarded_users", title: "Onboarded Drivers" },
      {
        series: "premium_users_daily",
        title: "Premium Drivers (total premium count per day)",
      },
    ],
  },
  {
    name: "active_users",
    title: "Active Users",
    color: "#db2777",
    multiCharts: [
      { series: "active_users_daily", title: "Daily Active Users" },
      { series: "active_users_7d", title: "Weekly Active Users (7 days)" },
      { series: "active_users_30d", title: "Monthly Active Users (30 days)" },
    ],
  },
  // Weekly growth accounting — one page: seven cards for the latest shown week + one chart
  // (stacked retained/new/resurrected/churned bars with the quick ratio line). Drawn by
  // driverGrowthSection(); reports/driver-growth.js picks the 10 weeks. BUSINESS_REPORT_LOGIC §41.
  {
    name: "driver_growth",
    title: "Driver Growth Accounting",
    color: "#452E5A",
    newUntil: "2026-10-07", // NEW tag in the index for its first two weeks (added 2026-09-24)
  },
  {
    name: "trips",
    title: "Trips Analytics",
    series: "trips_created",
    color: "#0d9488",
    breakdownLabel: "Trips Breakdown",
    multiCharts: [
      { series: "trips_created", title: "Trips Created" },
      { series: "customers_creating_trips", title: "Customers Creating Trips" },
      { series: "trips_confirmed", title: "Trips Confirmed" },
      { series: "lead_cost", title: "Lead Cost (Google Ads ÷ Trips Created)" },
      { series: "trip_cost", title: "Trip Cost (Google Ads ÷ Trips Confirmed)" },
    ],
  },
  // Payment-day view of lead sales — see overallLeadsSection(). Its data lives under
  // reportName 'lead_model'; only the presentation is separate. Deliberately placed BEFORE
  // the funnel section: it is the headline sales number, so it lands on page 4 of the Lead
  // Model Report (straight after KEY METRICS) rather than behind the funnel detail.
  {
    name: "overall_leads",
    title: "Overall Leads Sold",
    color: "#0f766e",
  },
  {
    name: "lead_model",
    title: "Lead Model Analytics",
    color: "#0f766e",
  },
  {
    name: "routes",
    title: "Top 25 Routes",
    color: "#4f46e5",
  },
  {
    name: "payment_distribution",
    title: "Payment Distribution",
    color: "#be123c",
  },
  {
    name: "state_wise_payment_distribution",
    title: "State Wise Payment Distribution",
    color: "#6366f1",
  },
  {
    name: "guaranteed_trips",
    title: "Guaranteed Trips Analytics",
    color: "#f59e0b",
  },
  {
    name: "club_analytics",
    title: "Club Analytics",
    color: "#0891b2",
  },
  {
    name: "guaranteed_booking_routes",
    title: "Guaranteed Booking Routes",
    color: "#0d9488",
  },
  {
    name: "challan_funnel",
    title: "Challan Drop-off Funnel",
    color: "#4338ca",
  },
  {
    name: "border_tax_funnel",
    title: "Border Tax Drop-off Funnel",
    color: "#b45309",
  },
  {
    name: "state_tax_funnel",
    title: "State Tax Drop-off Funnel",
    color: "#be123c",
  },
  {
    name: "sos_funnel",
    title: "SOS Funnel",
    color: "#7e22ce",
  },
  {
    name: "support_funnel",
    title: "Support Request Drop-off Funnel",
    color: "#0369a1",
  },
  {
    name: "stay_funnel",
    title: "Cabswale Stay Drop-off Funnel",
    color: "#15803d",
  },
  {
    name: "app_usage",
    title: "Feature Engagement",
    color: "#4f46e5",
  },
  {
    name: "feature_time",
    title: "Feature Time Spent",
    color: "#9333ea",
  },
  {
    name: "support_tickets",
    title: "Support Tickets",
    color: "#db2777",
  },
  // Local-only New Flow Distribution report. It is excluded from the default merged report.
  {
    name: "flow_distribution",
    title: "Flow Distribution Analytics",
    color: "#6d28d9",
    newUntil: "2026-11-15",
  },
];

// Stacked-composition band colours, applied in component order (brand palette + tints).
const COMPONENT_PALETTE = [INDIGO, CORAL, PLUM, GOLD, "#9B8BB8"];

// Recolour every section accent from the brand palette (overrides the per-section colours
// defined above) so the whole report is on-brand.
SECTIONS.forEach((s, i) => { s.color = PALETTE[i % PALETTE.length]; });

const sectionColor = (reportName) =>
  (SECTIONS.find((s) => s.name === reportName) || {}).color || BRAND;

// --- formatting ---

const num = (v) => Math.round(Number(v) || 0).toLocaleString("en-IN");
// Whole-second duration -> compact h/m/s (e.g. "8s", "2m 43s", "1h 05m"). Used by the
// Feature Time Spent section, whose values are average seconds-per-driver.
const fmtDuration = (secs) => {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
};
const fmtValue = (v, unit) => {
  if (unit === "months") return (Number(v) || 0).toFixed(1) + " mo";
  if (unit === "seconds") return fmtDuration(v);
  return (unit === "inr" ? "₹" : "") + num(v);
};

// Profit is the only metric that legitimately goes negative, and the magnitude of the
// shortfall is the whole point of the number — so it renders RAW: never abbreviated to
// k/L/Cr, and with the sign ahead of the symbol (-₹16,955, not ₹-17k). Everything else
// keeps its existing compact formatting.
const SIGNED_RAW_KEYS = new Set(["total_profit"]);
const fmtSignedRaw = (v, unit) => {
  if (v == null) return "—";
  const n = Number(v) || 0;
  return (n < 0 ? "-" : "") + (unit === "inr" ? "₹" : "") + num(Math.abs(n));
};

// { text, color } for a percent delta; em-dash when there is no baseline.
function deltaText(pct) {
  if (pct == null) return { text: "— ", color: MUTED };
  const p = Number(pct);
  return {
    text: `${p >= 0 ? "+" : ""}${p.toFixed(1)}% ${CFG.deltaSuffix}`,
    color: p >= 0 ? UP : DOWN,
  };
}

// { text, color } for the AI.FORECAST expected-range verdict, or null when the metric
// has no forecast grounding (e.g. the windowed active-users headlines).
function rangeText(m) {
  if (m.expectedLow == null || m.expectedHigh == null) return null;
  const band = `${fmtValue(m.expectedLow, m.unit)}–${fmtValue(m.expectedHigh, m.unit)}`;
  return m.inRange
    ? { text: `within expected ${band}`, color: MUTED }
    : { text: `OUTSIDE expected ${band}`, color: ALERT };
}

function prettyDate(dateStr) {
  return new Date(dateStr + "T00:00:00Z").toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function getPriorMonthMatchingDay(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0..11
  const day = d.getUTCDate();

  // Shift to previous month
  const prevDate = new Date(Date.UTC(year, month - 1, 1));
  const prevYear = prevDate.getUTCFullYear();
  const prevMonth = prevDate.getUTCMonth();

  // Find last day of previous month
  const lastDayOfPrevMonth = new Date(Date.UTC(prevYear, prevMonth + 1, 0)).getUTCDate();

  const targetDay = Math.min(day, lastDayOfPrevMonth);
  const targetDateStr = `${prevYear}-${String(prevMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
  return targetDateStr;
}

function sumRange(valMap, startStr, endStr) {
  let sum = 0;
  let cur = startStr;
  while (cur <= endStr) {
    if (valMap[cur] !== undefined) {
      sum += valMap[cur];
    }
    cur = addDays(cur, 1);
  }
  return sum;
}

function avgRange(valMap, startStr, endStr) {
  let sum = 0;
  let count = 0;
  let cur = startStr;
  while (cur <= endStr) {
    if (valMap[cur] !== undefined) {
      sum += valMap[cur];
      count++;
    }
    cur = addDays(cur, 1);
  }
  return count > 0 ? sum / count : null;
}

async function getActiveHoldForRange(startDate, endDate) {
  const res = await query(
    "SELECT IFNULL(SUM(advanceAmount), 0) AS amount " +
    "FROM `bwi-cabswalle.businessDataset.guaranteedTrips` " +
    "WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@end) " +
    "  AND status IN ('driverAssigned', 'driverAssigningManually', 'tripLocked', 'started')",
    { start: startDate, end: endDate }
  );
  return Number(res[0] && res[0].amount || 0);
}

// --- data ---

async function fetchData(reportDate) {
  const metrics = await query(
    "SELECT reportName, section, metricKey, metricLabel, value, priorValue, pctDelta, " +
    "unit, insightText, expectedLow, expectedHigh, inRange " +
    "FROM `bwi-cabswalle.reporting." + CFG.metricsTable + "` WHERE reportDate = DATE(@d) " +
    "ORDER BY reportName, section, metricKey",
    { d: reportDate },
  );
  const series = await query(
    "SELECT reportName, seriesKey, CAST(pointDate AS STRING) AS pointDate, value, " +
    "kind, lowerBound, upperBound " +
    "FROM `bwi-cabswalle.reporting." + CFG.seriesTable + "` WHERE reportDate = DATE(@d) ORDER BY pointDate",
    { d: reportDate },
  );

  // Merged report: the weekly/monthly trend (latest complete-period rollup) and the
  // in-progress week-/month-to-date partials, indexed by seriesKey for reportSection.
  if (CFG.mergedHorizons) {
    const horizon = (table) => query(
      "SELECT seriesKey, CAST(pointDate AS STRING) AS pointDate, value FROM `bwi-cabswalle.reporting." + table +
      "` WHERE reportDate = (SELECT MAX(reportDate) FROM `bwi-cabswalle.reporting." + table + "`) ORDER BY pointDate");
    const [wk, mo, partials] = await Promise.all([
      horizon("ReportTimeseriesWeekly"),
      horizon("ReportTimeseriesMonthly"),
      query("SELECT seriesKey, kind, value FROM `bwi-cabswalle.reporting.ReportTimeseries` " +
        "WHERE reportDate = DATE(@d) AND kind IN ('wtd','mtd')", { d: reportDate }),
    ]);
    const group = (rows) => rows.reduce((m, r) => { (m[r.seriesKey] = m[r.seriesKey] || []).push({ pointDate: r.pointDate, value: Number(r.value) || 0 }); return m; }, {});
    CFG._wk = group(wk);
    CFG._mo = group(mo);
    CFG._wtd = {}; CFG._mtd = {};
    for (const r of partials) (r.kind === "wtd" ? CFG._wtd : CFG._mtd)[r.seriesKey] = Number(r.value) || 0;

    // --- Compute rolling WTD/MTD and prior WTD/MTD for all metric keys ---
    const start = monthStart(addMonths(reportDate, -1)); // 1st of previous month
    const history = await query(
      "SELECT reportName, metricKey, CAST(reportDate AS STRING) AS rDate, value " +
      "FROM `bwi-cabswalle.reporting.ReportMetrics` " +
      "WHERE reportDate BETWEEN DATE(@start) AND DATE(@d) " +
      "AND reportName NOT IN ('tech_expenses', 'expenses', 'other_expenses')",
      { start, d: reportDate }
    );

    const historyMap = {};
    for (const row of history) {
      const compoundKey = row.reportName + "||" + row.metricKey;
      if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
      historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row.value) || 0 });
    }

    // Live query for Tech Expenses history directly from the daily view
    const techMapping = require("../reports/tech-expense").MAPPING;
    const techKeys = ["total_tech_expense", ...Object.keys(techMapping)];
    const techSelect = techKeys.map(k => k).join(", ");
    const techHistoryRows = await query(
      `SELECT CAST(istDate AS STRING) AS rDate, ${techSelect} ` +
      `FROM \`bwi-cabswalle.reporting.v_tech_expense_daily\` ` +
      `WHERE istDate BETWEEN DATE(@start) AND DATE(@d)`,
      { start, d: reportDate }
    );

    for (const row of techHistoryRows) {
      for (const key of techKeys) {
        const compoundKey = "tech_expenses||" + key;
        if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
        historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row[key]) || 0 });
      }
    }

    // Live query for Marketing Expenses history directly from the daily view
    const mktKeys = ["total_expense", "google_ads", "influencer"];
    const mktSelect = mktKeys.join(", ");
    const mktHistoryRows = await query(
      `SELECT CAST(istDate AS STRING) AS rDate, ${mktSelect} ` +
      `FROM \`bwi-cabswalle.reporting.v_expense_daily\` ` +
      `WHERE istDate BETWEEN DATE(@start) AND DATE(@d)`,
      { start, d: reportDate }
    );

    for (const row of mktHistoryRows) {
      for (const key of mktKeys) {
        const compoundKey = "expenses||" + key;
        if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
        historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row[key]) || 0 });
      }
    }

    // Live query for Other Expenses history directly from the daily view
    const otherKeys = ["total_other_expense", "accounting", "legal", "office_rent", "office_expenses", "tax_vendor"];
    const otherSelect = otherKeys.join(", ");
    const otherHistoryRows = await query(
      `SELECT CAST(istDate AS STRING) AS rDate, ${otherSelect} ` +
      `FROM \`bwi-cabswalle.reporting.v_other_expense_daily\` ` +
      `WHERE istDate BETWEEN DATE(@start) AND DATE(@d)`,
      { start, d: reportDate }
    );

    for (const row of otherHistoryRows) {
      for (const key of otherKeys) {
        const compoundKey = "other_expenses||" + key;
        if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
        historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row[key]) || 0 });
      }
    }

    const weekStart = weekStartMonday(reportDate);
    const monthStartDay = monthStart(reportDate);

    const prevWeekStart = addDays(weekStart, -7);
    const prevWeekEnd = addDays(reportDate, -7);

    const priorMonthMatchingDay = getPriorMonthMatchingDay(reportDate);
    const prevMonthStartDay = monthStart(addMonths(reportDate, -1));

    // Fetch weekly and monthly trip & value driver values from the SQL views directly
    const [tripWeeklyRows, tripMonthlyRows, valWeeklyRows, valMonthlyRows] = await Promise.all([
      query(
        "SELECT CAST(week_start_date AS STRING) AS weekStart, created_trips, confirmed_trips, connected_trips, one_way_trips, round_trips, missed_trips, tried_trips, google_ads_trips, organic_trips, customers_creating_trips " +
        "FROM `bwi-cabswalle.reporting.v_trips_weekly` " +
        "WHERE week_start_date IN (DATE(@curWk), DATE(@prevWk))",
        { curWk: weekStart, prevWk: prevWeekStart }
      ),
      query(
        "SELECT CAST(month_start_date AS STRING) AS monthStart, created_trips, confirmed_trips, connected_trips, one_way_trips, round_trips, missed_trips, tried_trips, google_ads_trips, organic_trips, customers_creating_trips " +
        "FROM `bwi-cabswalle.reporting.v_trips_monthly` " +
        "WHERE month_start_date IN (DATE(@curMo), DATE(@prevMo))",
        { curMo: monthStartDay, prevMo: prevMonthStartDay }
      ),
      query(
        "SELECT CAST(weekStart AS STRING) AS weekStart, b2b_drivers_count, unique_suvidha_drivers, b2c_drivers_count, unique_customers, total_unique_drivers " +
        "FROM `bwi-cabswalle.reporting.v_value_provided_weekly` " +
        "WHERE weekStart IN (DATE(@curWk), DATE(@prevWk))",
        { curWk: weekStart, prevWk: prevWeekStart }
      ),
      query(
        "SELECT CAST(monthStart AS STRING) AS monthStart, b2b_drivers_count, unique_suvidha_drivers, b2c_drivers_count, unique_customers, total_unique_drivers " +
        "FROM `bwi-cabswalle.reporting.v_value_provided_monthly` " +
        "WHERE monthStart IN (DATE(@curMo), DATE(@prevMo))",
        { curMo: monthStartDay, prevMo: prevMonthStartDay }
      )
    ]);

    const tripWeeklyMap = {};
    for (const r of tripWeeklyRows) tripWeeklyMap[r.weekStart] = r;
    const tripMonthlyMap = {};
    for (const r of tripMonthlyRows) tripMonthlyMap[r.monthStart] = r;

    const valWeeklyMap = {};
    for (const r of valWeeklyRows) valWeeklyMap[r.weekStart] = r;
    const valMonthlyMap = {};
    for (const r of valMonthlyRows) valMonthlyMap[r.monthStart] = r;

    const SNAPSHOT_KEYS = new Set([
      ...STOCK_KEYS,
      "driver_ltv",
      "daily_arpu",
      "membership_avg_months"
    ]);

    const progressMap = {};
    for (const compoundKey of Object.keys(historyMap)) {
      const valMap = {};
      for (const point of historyMap[compoundKey]) {
        valMap[point.rDate] = point.value;
      }

      const [reportName, metricKey] = compoundKey.split("||");
      const isSnapshot = SNAPSHOT_KEYS.has(metricKey);
      const isPremiumUsers = metricKey === "premium_users" || metricKey === "premium_users_daily";
      const isAvgMetric = metricKey === "lead_cost" || metricKey === "trip_cost";
      const isDirectTripMetric = reportName === "trips" && !isAvgMetric;
      const isDirectValueDriversMetric = reportName === "value_drivers";

      // WTD
      let wtdVal, priorWtdVal;
      if (metricKey === "guaranteed_hold_amount") {
        wtdVal = await getActiveHoldForRange(weekStart, reportDate);
        priorWtdVal = await getActiveHoldForRange(prevWeekStart, prevWeekEnd);
      } else if (isDirectTripMetric) {
        // Map metric keys (from ReportMetrics) to SQL view column names
        const tripColMap = { trips_created: 'created_trips', trips_confirmed: 'confirmed_trips' };
        const col = tripColMap[metricKey] || metricKey;
        const curWkRow = tripWeeklyMap[weekStart] || {};
        const prevWkRow = tripWeeklyMap[prevWeekStart] || {};
        wtdVal = curWkRow[col] !== undefined ? Number(curWkRow[col]) : 0;
        priorWtdVal = prevWkRow[col] !== undefined ? Number(prevWkRow[col]) : 0;
      } else if (isDirectValueDriversMetric) {
        const curWkRow = valWeeklyMap[weekStart] || {};
        const prevWkRow = valWeeklyMap[prevWeekStart] || {};
        wtdVal = curWkRow[metricKey] !== undefined ? Number(curWkRow[metricKey]) : 0;
        priorWtdVal = prevWkRow[metricKey] !== undefined ? Number(prevWkRow[metricKey]) : 0;
      } else if (isPremiumUsers || isAvgMetric) {
        wtdVal = avgRange(valMap, weekStart, reportDate);
        priorWtdVal = avgRange(valMap, prevWeekStart, prevWeekEnd);
      } else if (isSnapshot) {
        wtdVal = valMap[reportDate] !== undefined ? valMap[reportDate] : null;
        priorWtdVal = valMap[prevWeekEnd] !== undefined ? valMap[prevWeekEnd] : null;
      } else {
        wtdVal = sumRange(valMap, weekStart, reportDate);
        priorWtdVal = sumRange(valMap, prevWeekStart, prevWeekEnd);
      }

      // MTD
      let mtdVal, priorMtdVal;
      if (metricKey === "guaranteed_hold_amount") {
        mtdVal = await getActiveHoldForRange(monthStartDay, reportDate);
        priorMtdVal = await getActiveHoldForRange(prevMonthStartDay, priorMonthMatchingDay);
      } else if (isDirectTripMetric) {
        const tripColMap = { trips_created: 'created_trips', trips_confirmed: 'confirmed_trips' };
        const col = tripColMap[metricKey] || metricKey;
        const curMoRow = tripMonthlyMap[monthStartDay] || {};
        const prevMoRow = tripMonthlyMap[prevMonthStartDay] || {};
        mtdVal = curMoRow[col] !== undefined ? Number(curMoRow[col]) : 0;
        priorMtdVal = prevMoRow[col] !== undefined ? Number(prevMoRow[col]) : 0;
      } else if (isDirectValueDriversMetric) {
        const curMoRow = valMonthlyMap[monthStartDay] || {};
        const prevMoRow = valMonthlyMap[prevMonthStartDay] || {};
        mtdVal = curMoRow[metricKey] !== undefined ? Number(curMoRow[metricKey]) : 0;
        priorMtdVal = prevMoRow[metricKey] !== undefined ? Number(prevMoRow[metricKey]) : 0;
      } else if (isPremiumUsers || isAvgMetric) {
        mtdVal = avgRange(valMap, monthStartDay, reportDate);
        priorMtdVal = avgRange(valMap, prevMonthStartDay, priorMonthMatchingDay);
      } else if (isSnapshot) {
        mtdVal = valMap[reportDate] !== undefined ? valMap[reportDate] : null;
        priorMtdVal = valMap[priorMonthMatchingDay] !== undefined ? valMap[priorMonthMatchingDay] : null;
      } else {
        mtdVal = sumRange(valMap, monthStartDay, reportDate);
        priorMtdVal = sumRange(valMap, prevMonthStartDay, priorMonthMatchingDay);
      }

      progressMap[compoundKey] = {
        wtd: wtdVal,
        wtdDelta: pctDelta(wtdVal, priorWtdVal),
        mtd: mtdVal,
        mtdDelta: pctDelta(mtdVal, priorMtdVal)
      };
    }
    CFG._progressMap = progressMap;
  }
  return { metrics, series };
}

// --- pdf building blocks ---

// Neobrutalist hard border for the KEY METRICS cards — solid black edges, asymmetric
// (thin top/left, thick bottom/right) to fake a hard offset shadow / extruded look.
const NB_CARD_LAYOUT = {
  hLineWidth: (i, node) => (i === node.table.body.length ? 2.6 : 1.3),
  vLineWidth: (i, node) => (i === node.table.widths.length ? 2.6 : 1.3),
  hLineColor: () => "#0a0a0a",
  vLineColor: () => "#0a0a0a",
  paddingLeft: () => 8, paddingTop: () => 7,
  paddingRight: () => 8, paddingBottom: () => 7,
};

// Green "double tick" (✓✓) badge — marks a KPI card as manually validated. Drawn as an SVG
// (two overlapping check marks), NOT a font glyph, so it renders regardless of font coverage.
// Mirrors the validated badge in service/render-suvidha.js.
const VALIDATED_TICK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="11" viewBox="0 0 16 11">' +
  '<path d="M1 5.5 L4 8.5 L9 2" fill="none" stroke="#16a34a" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M6 5.5 L9 8.5 L14.5 2" fill="none" stroke="#16a34a" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>';

// KPI metricKeys shown with the validated double-tick badge, read by key so a metric picks it up
// wherever it renders — the daily section, the MTD page and the YTD page alike. The Revenue
// section is fully validated: Total Revenue plus its three components. Suvidha revenue appears
// under two keys — `rev_suvidha_revenue` in the daily Revenue breakdown, `suvidha_total_revenue`
// on the MTD/YTD pages and the daily Suvidha section — so both are listed to badge it everywhere.
const VALIDATED_KPI_KEYS = new Set([
  // Revenue
  "total_revenue",
  "rev_subscription_revenue",
  "rev_booking_revenue",
  "rev_suvidha_revenue",
  "suvidha_total_revenue",
  "suvidha_taxes_revenue",
  "suvidha_challan_revenue",
  // Collection
  "total_collection",
  "subscription_collection",
  "wallet_collection",
  "suvidha_collected",
  "wallet_topup",
  "suvidha_total_collection",
  // Suvidha govt pass-through — both sides of it: `suvidha_tax` is the amount PAID to government
  // (bucketed by request completion), `suvidha_govt_amount_collection` is the govt share of what
  // was COLLECTED (bucketed by payment date). Different numbers on any given day by design.
  "suvidha_tax",
  "suvidha_govt_amount_collection",
  // Wallet consumption
  "wallet_consumption",
  "suvidha_consumption",
  "booking_consumption",
  // Expenses
  "total_tech_expense",
  // Users — both KPIs: newly-onboarded drivers (flow) and total premium drivers (stock).
  "onboarded_users",
  "premium_users",
  // Active users (7-day / 30-day windows) and Driver Value (unique paying drivers).
  "active_users_7d",
  "active_users_30d",
  "total_unique_drivers",
]);

// A KPI card: label / big value / delta — used in the cover grid. `m.accent` overrides
// the label colour; `m.subtitle` replaces the day-over-day delta line (used by the
// month-to-date page, where a prev-day delta is not meaningful). Returns the cell content
// (light fill, coloured label chip); kpiGrid frames it in a hard neobrutalist border.
function kpiCard(m) {
  if (m.metricKey === null) return null; // empty slot
  const third = m.subtitle != null
    ? { text: m.subtitle, fontSize: 8, color: MUTED, italics: true }
    : (() => {
      const d = deltaText(m.pctDelta);
      return { text: d.text.replace(" " + CFG.deltaSuffix, ""), fontSize: 8, color: d.color };
    })();
  const isValidatedKpi = VALIDATED_KPI_KEYS.has(m.metricKey);
  const labelText = m.metricLabel.toUpperCase();
  const labelTextElem = isValidatedKpi
    ? {
      columns: [
        { text: labelText, width: "auto", fontSize: 7, bold: true,
          color: m.accent || sectionColor(m.reportName), characterSpacing: 0.4 },
        { width: "auto", svg: VALIDATED_TICK_SVG, width: 13, margin: [3, 0.5, 0, 0] },
      ],
      columnGap: 0,
    }
    : {
      text: labelText,
      fontSize: 7,
      bold: true,
      color: m.accent || sectionColor(m.reportName),
      characterSpacing: 0.4,
    };
  return {
    stack: [
      labelTextElem,
      {
        // Month-/year-to-date cards round off to compact notation (₹4.3Cr, ₹98.7L);
        // daily cards keep the exact figure.
        text: SIGNED_RAW_KEYS.has(m.metricKey)
          ? fmtSignedRaw(m.value, m.unit)
          : m.compact ? (m.unit === "inr" ? "₹" : "") + fmtShort(m.value) : fmtValue(m.value, m.unit),
        fontSize: 15,
        bold: true,
        color: m.metricKey === 'total_profit' ? (m.value >= 0 ? UP : DOWN) : INK,
        margin: [0, 3, 0, 1],
      },
      third,
    ],
    fillColor: "#FFFFFF",
  };
}

// The cover grid of headline KPIs, 4 per row — each card framed in its own hard black
// neobrutalist box, with gaps between (no shared spreadsheet grid).
function kpiGrid(cards) {
  const rows = [];
  for (let i = 0; i < cards.length; i += 4) {
    const slice = cards.slice(i, i + 4).map(kpiCard);
    while (slice.length < 4) slice.push(null);
    const cols = slice.map((c) =>
      c == null
        ? { width: "*", text: "" }
        : { width: "*", table: { widths: ["*"], heights: [48], body: [[c]] }, layout: NB_CARD_LAYOUT },
    );
    rows.push({ columns: cols, columnGap: 9, margin: [0, 0, 0, 9] });
  }
  return { stack: rows };
}

// A metrics-page heading: small coral kicker, a big indigo title with a right-aligned
// subtitle, and the 4-colour brand signature stripe (indigo · plum · coral · gold).
// `id` (optional) tags the first node so pageBreakBefore can start a fresh page.
function pageHeading(kicker, title, subtitle, id) {
  return [
    { id, text: kicker, fontSize: 9, bold: true, color: CORAL, characterSpacing: 2, margin: [0, 0, 0, 3] },
    {
      columns: [
        { width: "*", text: title, fontSize: 22, bold: true, color: INDIGO },
        { width: "auto", text: subtitle, fontSize: 11, color: PLUM, alignment: "right", margin: [0, 11, 0, 0] },
      ],
      margin: [0, 0, 0, 6],
    },
    {
      canvas: [
        { type: "rect", x: 0, y: 0, w: 110, h: 5, color: INDIGO },
        { type: "rect", x: 114, y: 0, w: 70, h: 5, color: PLUM },
        { type: "rect", x: 188, y: 0, w: 46, h: 5, color: CORAL },
        { type: "rect", x: 238, y: 0, w: 26, h: 5, color: GOLD },
      ],
      margin: [0, 0, 0, 8],
    },
  ];
}

// A KPI-group heading: a filled palette chip + the title in the same brand colour.
function groupHeading(group) {
  return {
    columns: [
      { width: 13, canvas: [{ type: "rect", x: 0, y: 1, w: 9, h: 9, color: group.color || BRAND }] },
      {
        width: "*", text: group.title.toUpperCase(), fontSize: 10, bold: true,
        color: group.color || BRAND, characterSpacing: 0.6
      },
    ],
    margin: [0, 8, 0, 5],
  };
}

// Subsection registry for the dynamic index: every blockHeader() a section renders
// registers itself here in render order, so the index can list sub-headings with live
// page references. Populated as a side effect of reportSection() — which is why the
// document assembly builds all section content into an array BEFORE constructing the
// index table, then pushes that array into the flow at its usual position.
const SUB_INDEX = []; // { section, label, id }

// One report section: heading, headline number(s), breakdown table, trend chart.
// `seriesRows` = every ReportTimeseries row for this report.
function reportSection(sec, metrics, seriesRows, reportDate) {
  metrics = metrics.map((m) => {
    if (m.reportName === "daily_arpu") {
      if (m.metricKey === "daily_arpu") return { ...m, metricLabel: "ARPU" };
      if (m.metricKey === "daily_arpu_revenue") return { ...m, metricLabel: "Revenue" };
      if (m.metricKey === "daily_arpu_drivers") return { ...m, metricLabel: "Drivers Benefited" };
    }
    return m;
  });
  const rows = metrics.filter((m) => m.reportName === sec.name && !(sec.name === "consumption" && m.metricKey === "driver_wallet_balance"));
  const byKey = {};
  rows.forEach(m => { byKey[m.metricKey] = m; });
  const headline = rows.filter((m) => m.section === "headline");
  // dwb_aging_* are breakdown rows only so they reach the renderer; they are drawn by the
  // Money Aging table below, which needs five columns per row, and would be meaningless in
  // the generic two/four-column breakdown table (their priorValue is a driver COUNT, not a
  // prior-day value). Keep them out of it.
  const breakdown = rows.filter((m) => m.section === "breakdown" && !m.metricKey.startsWith("dwb_aging_"));

  if (sec.name === "suvidha") {
    const headOrder = ["suvidha_total_collection", "suvidha_total_revenue", "suvidha_taxes_revenue", "suvidha_challan_revenue"];
    headline.sort((a, b) => headOrder.indexOf(a.metricKey) - headOrder.indexOf(b.metricKey));

    const breakOrder = ["suvidha_total_gross", "suvidha_taxes_gross", "suvidha_challan_gross"];
    breakdown.sort((a, b) => breakOrder.indexOf(a.metricKey) - breakOrder.indexOf(b.metricKey));
  } else if (sec.name === "profit") {
    const headOrder = ["total_profit", "profit_revenue", "profit_total_expense"];
    headline.sort((a, b) => headOrder.indexOf(a.metricKey) - headOrder.indexOf(b.metricKey));
  } else if (sec.name === "subscription") {
    // Revenue splits first, then Active Membership, then the expiry outlook (current month's
    // frozen expiry cohort is followed by its renewed-of-cohort count and the all-renewals
    // recharge count; later months show expiry only).
    const breakOrder = ["new_user_subscription", "old_user_subscription", "active_membership",
      "sub_expiry_m0", "sub_expiry_renewed_m0", "sub_renewed_m0", "sub_expiry_m1", "sub_expiry_m2", "sub_expiry_m3"];
    breakdown.sort((a, b) => breakOrder.indexOf(a.metricKey) - breakOrder.indexOf(b.metricKey));
  } else if (sec.name === "revenue") {
    const breakOrder = ["rev_subscription_revenue", "rev_vendor_revenue", "rev_booking_revenue", "rev_suvidha_revenue", "rev_guaranteed_trips_revenue"];
    breakdown.sort((a, b) => breakOrder.indexOf(a.metricKey) - breakOrder.indexOf(b.metricKey));
  } else if (sec.name === "consumption") {
    const breakOrder = ["booking_consumption", "suvidha_consumption", "guaranteed_hold_amount", "others_consumption"];
    breakdown.sort((a, b) => breakOrder.indexOf(a.metricKey) - breakOrder.indexOf(b.metricKey));
  } else if (sec.name === "trips") {
    const headOrder = ["trips_created", "trips_confirmed", "lead_cost", "trip_cost"];
    headline.sort((a, b) => headOrder.indexOf(a.metricKey) - headOrder.indexOf(b.metricKey));

    const breakOrder = [
      "trips_created",
      "google_ads_trips",
      "organic_trips",
      "trips_confirmed",
      "lead_cost",
      "trip_cost",
      "one_way_trips",
      "round_trips",
      "missed_trips",
      "tried_trips",
      "connected_trips"
    ];
    breakdown.sort((a, b) => breakOrder.indexOf(a.metricKey) - breakOrder.indexOf(b.metricKey));
  } else {
    headline.sort((a, b) => (Number(a.value) || 0) - (Number(b.value) || 0));
    breakdown.sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
  }

  const block = [];
  // Keys that get their own chart block below (with a TODAY/THIS WEEK/THIS MONTH numbers
  // row). The merged headline + breakdown table both skip these to avoid duplication.
  const chartedKeys = sec.multiCharts ? sec.multiCharts.map((mc) => mc.series)
    : sec.components ? [sec.series, ...sec.components] : [sec.series];
  // Merged report only: extra charts (e.g. Active Membership) also count as "charted", so the
  // breakdown table drops their duplicate row in favour of the chart block rendered below.
  if (CFG.mergedHorizons && sec.mergedExtraCharts) chartedKeys.push(...sec.mergedExtraCharts.map((mc) => mc.series));
  const secTitle = (CFG.sectionTitle[sec.name] || {}).title || sec.title;
  if (CFG.mergedHorizons) {
    // Full-width colour band naming the metric — fences each section off and makes every
    // page self-identifying (the metric's colour carries through its charts below).
    block.push({
      table: {
        widths: ["*"], body: [[
          {
            id: `ref-sec-${sec.name}`,
            text: secTitle.toUpperCase(), color: "#FFFFFF", bold: true, fontSize: 13,
            fillColor: sec.color, margin: [10, 6, 10, 6], characterSpacing: 0.5
          },
        ]]
      },
      layout: "noBorders",
      id: `pb-sec-${sec.name}`,
      margin: [0, 0, 0, 8],
    });
  } else {
    // each section owns a page — heading carries the section accent colour
    block.push({
      columns: [
        { canvas: [{ type: "rect", x: 0, y: 1, w: 4, h: 16, color: sec.color }], width: 4 },
        {
          id: `ref-sec-${sec.name}`,
          text: secTitle, fontSize: 14, bold: true, color: INK, margin: [8, 0, 0, 0]
        },
      ],
      id: `pb-sec-${sec.name}`,
      margin: [0, 0, 0, 10],
    });
  }

  if (sec.name === "state_wise_payment_distribution" || sec.name === "guaranteed_booking_routes" || sec.name === "guaranteed_trips" || sec.name === "driver_growth" || sec.name === "club_analytics" || sec.name === "lead_model" || sec.name === "overall_leads" || sec.name === "challan_funnel" || sec.name === "border_tax_funnel" || sec.name === "state_tax_funnel" || sec.name === "sos_funnel" || sec.name === "support_funnel" || sec.name === "stay_funnel" || sec.name === "app_usage" || sec.name === "feature_time" || sec.name === "support_tickets") {
    return block;
  }

  // Optional axis clarifier (e.g. weekly: "each point = week ending Sunday").
  if (CFG.chartCaption) {
    block.push({
      text: CFG.chartCaption,
      fontSize: 7,
      color: MUTED,
      italics: true,
      margin: [12, -6, 0, 8],
    });
  }

  // Headline metric(s) — shown large, with delta + forecast expected-range verdict.
  // In the merged report each charted metric already shows its TODAY/THIS WEEK/THIS MONTH
  // numbers in its own block, so the big headline only duplicates them — drop the charted
  // ones to reclaim a page-worth of height. Keep suvidha's full headline (it's the only
  // place the "including GST" gross + total collection appear) and keep headline-only
  // metrics like active_users_daily that have no chart block.
  // `noChart` sections are exempt from that drop: with no chart block there is nothing to
  // duplicate, and filtering would delete the number from the report entirely (which is what
  // happened to Driver Wallet Balance the moment its chart was removed).
  const headlineToShow = (CFG.mergedHorizons && sec.name !== "suvidha" && !sec.noChart)
    ? headline.filter((m) => !chartedKeys.includes(m.metricKey))
    : headline;
  if (headlineToShow.length) {
    block.push({
      columns: headlineToShow.map((m) => {
        const d = deltaText(m.pctDelta);
        // const r = rangeText(m);
        const lines = [
          { text: m.metricLabel, fontSize: 10, bold: true, color: INK },
        ];
        if (sec.name === 'suvidha') {
          const gross = byKey[m.metricKey.replace('_revenue', '_gross')];
          if (gross && gross.metricKey !== m.metricKey) lines.push({
            text: `including GST: ${fmtValue(gross.value, gross.unit)}`,
            fontSize: 7, color: MUTED, margin: [0, 1, 0, 0],
          });
        }
        lines.push(
          { text: SIGNED_RAW_KEYS.has(m.metricKey) ? fmtSignedRaw(m.value, m.unit) : fmtValue(m.value, m.unit), fontSize: 22, bold: true, color: m.metricKey === 'total_profit' ? (m.value >= 0 ? UP : DOWN) : INK, margin: [0, 2, 0, 1] },
          { text: d.text, fontSize: 9, color: d.color },
        );
        // if (r)
        //   lines.push({
        //     text: r.text,
        //     fontSize: 9,
        //     color: r.color,
        //     margin: [0, 1, 0, 0],
        //   });
        return { stack: lines };
      }),
      columnGap: 24,
      margin: [12, 0, 0, 8],
    });
  }

  // Breakdown table.
  if (breakdown.length && sec.name !== 'suvidha' && sec.name !== 'driver_ltv') {
    if (CFG.mergedHorizons) {
      // 3 scopes per sub-metric: Today (latest day) · This week (week-to-date) · This month
      // (month-to-date). Week/month read the rolling to-date values calculated in progressMap.
      // Count-type metrics show their current level.
      const cell = (v, unit) => (v == null ? "—" : unit === "inr" ? "₹" + fmtShort(v) : num(v));
      const getProgress = (reportName, key) => (CFG._progressMap && CFG._progressMap[reportName + "||" + key]) || { wtd: null, wtdDelta: null, mtd: null, mtdDelta: null };
      // A value + its "from previous" delta, stacked right-aligned.
      const valCell = (v, unit, pct) => {
        const d = deltaText(pct);
        return {
          stack: [
            { text: cell(v, unit), fontSize: 10, bold: true, color: INK, alignment: "right" },
            { text: d.text.replace(" " + CFG.deltaSuffix, ""), fontSize: 6.5, color: d.color, alignment: "right" },
          ]
        };
      };
      const hdr = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al, border: [false, false, false, true] });
      // Each charted sub-metric now shows its own numbers in its block, so the top table
      // only lists breakdowns that have NO chart of their own (nothing is lost, no duplication).
      // EXCEPTION: a `components` section (Other Expenses) charts its line-items only as one
      // stacked composition — no per-item block — so list those items in the table here, else
      // the section would have no numeric breakdown at all.
      const tableRows = (sec.components
        ? breakdown.filter((m) => sec.components.includes(m.metricKey))
        : (sec.name === "consumption" || sec.name === "trips")
          ? breakdown
          : breakdown.filter((m) => !chartedKeys.includes(m.metricKey))
      // Subscription expiry/recharge rows, membership-waterfall (mw_) rows and
      // renewal-rate (rr_) rows are rendered in their own blocks at the END of the
      // section, so keep them out of this top table.
      ).filter((m) => !/^(sub_(expiry|renewed)|mw|rr)_/.test(m.metricKey));
      if (tableRows.length) {
        // When weekly & monthly grains are empty for every row (e.g. the per-vendor tech /
        // marketing expense lists), the 3-scope table is just a long column of dashes that
        // also evicts the charts to a second page. Render a compact two-column TODAY-only
        // grid instead — drops the dead columns, ~halves the height, keeps the whole section
        // (table + charts) on one page.
        // "Empty-grain" = these breakdown rows have NO weekly/monthly trend series of their own
        // (e.g. the per-vendor tech list — only the section total is a weekly/monthly series).
        // Test the grain tables (CFG._wk/_mo), NOT progressMap: progressMap sums each row's daily
        // ReportMetrics history, so it yields 0 (not null) for these and would wrongly force the
        // full 3-scope table — a 15-row column of dashes that evicts the charts to a 2nd page.
        const noWkMo = tableRows.every((m) => {
          const w = CFG._wk && CFG._wk[m.metricKey];
          const mo = CFG._mo && CFG._mo[m.metricKey];
          return (!w || !w.length) && (!mo || !mo.length);
        }) && sec.name !== "trips";
        if (noWkMo && tableRows.length > 6) {
          const half = Math.ceil(tableRows.length / 2);
          const compactCell = (m) => [
            { text: m.metricLabel, fontSize: 9, color: INK },
            { text: cell(m.value, m.unit), fontSize: 9, bold: true, color: INK, alignment: "right" },
          ];
          const body = [[hdr(sec.breakdownLabel || "BREAKDOWN", "left"), hdr("PREV DAY", "right"), hdr(" ", "left"), hdr("PREV DAY", "right")]];
          for (let i = 0; i < half; i++) {
            const r = tableRows[i + half];
            body.push([...compactCell(tableRows[i]), ...(r ? compactCell(r) : [{ text: "" }, { text: "" }])]);
          }
          block.push({
            table: { widths: ["*", "auto", "*", "auto"], body },
            layout: {
              hLineWidth: (i) => (i === 1 ? 1.2 : 0), vLineWidth: () => 0, hLineColor: () => sec.color,
              paddingLeft: (i) => [0, 8, 24, 8][i], paddingRight: () => 0, paddingTop: () => 2, paddingBottom: () => 2,
            },
            margin: [12, 0, 0, 8],
          });
        } else {
          const isDailyTable = sec.name === "subscription" || sec.name === "driver_wallet_balance";
          const widths = isDailyTable ? ["*", "auto"] : ["*", "auto", "auto", "auto"];
          const headers = isDailyTable
            ? [hdr(sec.breakdownLabel || "BREAKDOWN", "left"), hdr("PREV DAY", "right")]
            : [hdr(sec.breakdownLabel || "BREAKDOWN", "left"), hdr("PREV DAY", "right"), hdr("THIS WEEK", "right"), hdr("THIS MONTH", "right")];

          block.push({
            table: {
              widths,
              body: [
                headers,
                ...tableRows.map((m) => {
                  const prog = getProgress(sec.name, m.metricKey);
                  const row = [
                    { text: m.metricLabel, fontSize: 10, color: INK, margin: [0, 3, 0, 0] },
                    valCell(m.value, m.unit, m.pctDelta),
                  ];
                  if (!isDailyTable) {
                    row.push(valCell(prog.wtd, m.unit, prog.wtdDelta));
                    row.push(valCell(prog.mtd, m.unit, prog.mtdDelta));
                  }
                  return row;
                }),
              ],
            },
            layout: {
              hLineWidth: (i) => (i === 1 ? 1.2 : 0), vLineWidth: () => 0, hLineColor: () => sec.color,
              paddingLeft: (i) => (i === 0 ? 0 : 14), paddingRight: () => 0, paddingTop: () => 4, paddingBottom: () => 4,
            },
            margin: [12, 0, 0, 3],
          });
          const note = [
            { text: "How to read.  ", bold: true, color: INK },
            { text: "PREV DAY", bold: true, color: INK }, " is the latest single day.  ",
            { text: "THIS WEEK", bold: true, color: INK }, " and ",
            { text: "THIS MONTH", bold: true, color: INK }, " are running totals so far — week- and month-to-date.  The small ",
            { text: "%", bold: true, color: INK }, " beneath each figure is its change versus the previous day, week or month.",
          ];
          // Exception note only where it applies: this section's table actually lists a
          // stock metric (a live count, not a flow). Name the metric(s) so it's concrete.
          const stockRows = tableRows.filter((m) => STOCK_KEYS.has(m.metricKey));
          if (stockRows.length) {
            const names = stockRows.map((m) => m.metricLabel).join(" and ");
            note.push(
              "\n",
              { text: "Note: ", bold: true, color: INK },
              `${names} ${stockRows.length > 1 ? "are live counts" : "is a live count"}, not a running total — `,
              { text: "PREV DAY", bold: true, color: INK }, ", ",
              { text: "THIS WEEK", bold: true, color: INK }, " and ",
              { text: "THIS MONTH", bold: true, color: INK }, " all show the current level.",
            );
          }
          block.push({ text: note, fontSize: 7, color: MUTED, lineHeight: 1.25, margin: [12, 1, 0, 8] });
        }
      }
    } else {
      block.push({
        table: {
          widths: ["*", "auto", "auto"],
          body: [
            [
              {
                text: sec.breakdownLabel || "BREAKDOWN",
                fontSize: 9,
                bold: true,
                color: INK,
                characterSpacing: 0.4,
                border: [false, false, false, true],
              },
              {
                text: "VALUE",
                fontSize: 9,
                bold: true,
                color: INK,
                characterSpacing: 0.4,
                alignment: "right",
                border: [false, false, false, true],
              },
              {
                text: "Δ vs PREV",
                fontSize: 9,
                bold: true,
                color: INK,
                characterSpacing: 0.4,
                alignment: "right",
                border: [false, false, false, true],
              },
            ],
            ...breakdown.map((m) => {
              const d = deltaText(m.pctDelta);
              return [
                { text: m.metricLabel, fontSize: 11, color: INK },
                {
                  text: fmtValue(m.value, m.unit),
                  fontSize: 11,
                  bold: true,
                  color: INK,
                  alignment: "right",
                },
                {
                  text: d.text.replace(" " + CFG.deltaSuffix, ""),
                  fontSize: 11,
                  bold: true,
                  color: d.color,
                  alignment: "right",
                },
              ];
            }),
          ],
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => "#1f2937",
          // gap before the value/delta columns so right-aligned headers don't touch
          paddingLeft: (i) => (i === 0 ? 0 : 16),
          paddingRight: () => 0,
          paddingTop: () => 5,
          paddingBottom: () => 5,
        },
        margin: [12, 0, 0, 8],
      });
    }
  }

  // Styled sub-section header: accent bar + bold metric name + a "SECTION · what-it-is"
  // caption. Also registers itself (with a pageReference anchor id) in SUB_INDEX so the
  // dynamic index lists it as an indented sub-row under this section.
  // Defined at section scope (not inside the mergedHorizons branch) because the Money Aging
  // table below needs it too, and that table renders in every report layout.
  const blockHeader = (label, desc) => {
    const id = `ref-sub-${sec.name}-${SUB_INDEX.length}`;
    SUB_INDEX.push({ section: sec.name, label, id });
    return {
      columns: [
        { width: 5, canvas: [{ type: "rect", x: 0, y: 3, w: 5, h: 22, color: sec.color }] },
        {
          width: "*", margin: [9, 0, 0, 0], stack: [
            // The anchor id lives on the leaf TEXT node — pdfmake only records layout
            // positions (which pageReference needs) for laid-out leaves, not wrappers.
            { id, text: label, fontSize: 12.5, bold: true, color: INK },
            { text: [{ text: secTitle.toUpperCase(), color: sec.color, bold: true }, { text: desc ? "   " + desc : "", color: MUTED }], fontSize: 7.5, margin: [0, 1, 0, 0] },
          ]
        },
      ],
      margin: [0, 5, 0, 3],
    };
  };

  // ─── Money Aging (Driver Wallet Analytics only) ───
  // How old is the money sitting in driver wallets, FIFO-aged. Needs five columns per row
  // (drivers / liability / % of total) which the generic breakdown table cannot carry, so it
  // gets its own. Rows are the dwb_aging_* metrics, ordered by their slab number.
  //   value = liability · priorValue = driver count · insightText = pct_of_total
  // See reports/driver-wallet-balance.js for why those three ride on one metric row.
  {
    const aging = rows
      .filter((m) => /^dwb_aging_[1-7]$/.test(m.metricKey))
      .sort((a, b) => Number(a.metricKey.slice(10)) - Number(b.metricKey.slice(10)));
    if (aging.length) {
      const totalLiability = aging.reduce((s, m) => s + (Number(m.value) || 0), 0);
      const agingTotal = rows.find((m) => m.metricKey === "dwb_aging_total");
      const agingComparisonEstimated = rows.some((m) => m.metricKey === "dwb_aging_estimated");
      const th = (t, al) => ({
        text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3,
        alignment: al, border: [false, false, false, true],
      });
      const td = (t, al, bold) => ({ text: t, fontSize: 10, bold: !!bold, color: INK, alignment: al });
      block.push({
        stack: [
          blockHeader("Money Aging", "How long the wallet balance has been sitting, FIFO by credit date"),
          {
            table: {
              headerRows: 1,
              widths: ["*", "auto", "auto", "auto", "auto"],
              body: [
                [th("AGE OF MONEY", "left"), th("DRIVERS", "right"), th("LIABILITY", "right"), th("% OF TOTAL", "right"), th(agingComparisonEstimated ? "% CHANGE VS 30 DAYS AGO*" : "% CHANGE VS 30 DAYS AGO", "right")],
                ...aging.map((m) => [
                  td(m.metricLabel, "left"),
                  td(num(m.priorValue), "right"),
                  td(fmtValue(m.value, "inr"), "right", true),
                  td((Number(m.insightText) || 0).toFixed(2) + "%", "right"),
                  td(m.pctDelta == null ? "—" : `${m.pctDelta >= 0 ? "+" : ""}${m.pctDelta.toFixed(2)}%`, "right"),
                ]),
                [
                  td("TOTAL", "left", true),
                  td("—", "right"),
                  td(fmtValue(totalLiability, "inr"), "right", true),
                  td("100.00%", "right", true),
                  td(!agingTotal || agingTotal.pctDelta == null ? "—" : `${agingTotal.pctDelta >= 0 ? "+" : ""}${agingTotal.pctDelta.toFixed(2)}%`, "right", true),
                ],
              ],
            },
            layout: {
              // rule under the header AND above the total row
              hLineWidth: (i, node) => (i === 1 || i === node.table.body.length - 1 ? 1.2 : 0),
              vLineWidth: () => 0,
              hLineColor: () => sec.color,
              paddingLeft: (i) => (i === 0 ? 0 : 16),
              paddingRight: () => 0,
              paddingTop: () => 5,
              paddingBottom: () => 5,
            },
            margin: [12, 0, 0, 4],
          },
          // Since the 2026-08-18 redefinition the TOTAL row ties to the card above it, so the
          // old "these two do not match" note is gone. The driver-column caveat is still
          // load-bearing — that column genuinely does not add up.
          {
            text: (agingComparisonEstimated ? "* Bucket comparison is estimated from ledger replay; exact bucket history is not yet available. " : "")
              + "Total ties to the Driver Wallet Balance above. Live as of render, not the report date. "
              + "Drivers do not sum — one driver's balance can survive as several FIFO layers and is counted "
              + "in every slab it has money in; the liability column does sum.",
            fontSize: 7.5, color: MUTED, italics: true, margin: [12, 0, 0, 8],
          },
        ],
        unbreakable: true,
      });
    }
  }

  // ─── Liability trends (Driver Wallet Analytics only) ───
  // The section is `noChart`, so its three charts are drawn here, before the early return:
  // Weekly Trend (8 weeks), then Daily Trend (7 days) and Last 30 Days beneath it. Weekly
  // leads because the balance barely moves day to day — a week-on-week level is what shows
  // whether the liability is building or draining; the two daily charts give the detail.
  //
  // Points are week-CLOSING levels (a balance is a stock, not a flow — see
  // reports/driver-wallet-balance.js). The final point is the still-running week whenever
  // reportDate falls inside it; it is split out as the dashed "now" marker so a part-week is
  // never read as a finished one.
  //
  // ⚠ Short by construction: total_liability only exists from 2026-08-17 and cannot be
  // backfilled, so this starts at ~1 complete week and gains one point every Monday. The
  // caption says so, because a 2-point chart otherwise looks broken rather than new.
  if (sec.name === "driver_wallet_balance") {
    const pick = (key) => seriesRows
      .filter((s) => s.seriesKey === key && (s.kind == null || s.kind === "actual"))
      .map((s) => ({ pointDate: s.pointDate, value: Number(s.value) || 0 }))
      .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
    // Lakhs to 2dp, shared by all three charts so their axes and labels read alike.
    // fmtShort's single decimal collapses this whole band to "1.1Cr", so every axis tick and
    // every point label would print the same string.
    const lakhs = (v) => (Number(v) / 1e5).toFixed(2) + "L";
    // Reconstructed weeks FIRST, then measured ones — one continuous x-axis, two visual
    // treatments. estPts predate every real reading by construction (reports/driver-wallet-balance.js).
    const estPts = pick("driver_wallet_balance_weekly_est");
    const wkPts = [...estPts, ...pick("driver_wallet_balance_weekly")];
    if (wkPts.length) {
      const curWeek = weekStartMonday(reportDate);
      const running = wkPts.length && wkPts[wkPts.length - 1].pointDate === curWeek
        ? wkPts.pop() : null;
      const caption = estPts.length
        ? "Week-closing level. Dashed grey weeks are RECONSTRUCTED — the liability metric only starts 17 Aug 2026; earlier weeks are the real frozen balance plus a calibrated overdraft estimate."
        : "Week-closing level — the liability at the end of each week, not a weekly total.";
      block.push({
        stack: [
          blockHeader("Weekly Trend", caption),
          {
            svg: miniTrendChart(wkPts, {
              width: 515, height: 135, color: GRAIN_WEEKLY, partialColor: GRAIN_PARTIAL,
              labelColor: INK, xLabelFormatter: formatWeekLabel,
              // A liability is a STOCK: it sits near Rs.1.1Cr and moves fractions of a percent
              // a week. On the default 0-based axis that is a flat line at the top of the
              // chart — the trend the section exists to show would be invisible.
              yScale: true,
              valueFormatter: lakhs,
              estimatedHead: estPts.length, estimatedColor: MUTED,
              partial: running ? { value: running.value, label: "now" } : null,
              gridRight: 46, gridLeft: 6, gridTop: 12, gridBottom: 18,
            }),
            width: 515,
          },
        ],
        margin: [12, 2, 0, 8],
        unbreakable: true,
      });
    }

    // ── Daily Trend (7 days) + Last 30 Days ──
    // Both read the frozen daily liability (reports/driver-wallet-balance.js): the same
    // `total_liability` as the headline card, so the last point of each equals the card.
    // Measured readings only — nothing here is reconstructed.
    //
    // One slot per CALENDAR day, `null` where no reading was frozen. A category axis built
    // from the points alone would close a missing day up: the line would join straight
    // across it and, with thinned date labels, nobody could tell. A null draws as a break.
    // Leading empty days are trimmed instead — before 2026-08-17 the metric did not exist,
    // which is the start of the record, not a hole in it.
    const denseDays = (key, days) => {
      const byDate = new Map(pick(key).map((p) => [p.pointDate, p.value]));
      const out = [];
      for (let i = days - 1; i >= 0; i--) {
        const d = addDays(reportDate, -i);
        out.push({ pointDate: d, value: byDate.has(d) ? byDate.get(d) : null });
      }
      const firstReading = out.findIndex((p) => p.value !== null);
      return firstReading < 0 ? [] : out.slice(firstReading);
    };
    const dayMonth = (d) => new Date(d + "T00:00:00Z")
      .toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
    // A header + chart, or the header + a one-line note when the window holds no reading, so
    // a missing chart reads as "no data" rather than as a layout bug.
    const liabilityBlock = (label, caption, pts, chartOpts, extra) => ({
      stack: [
        blockHeader(label, caption),
        ...(extra ? [extra] : []),
        pts.length
          ? {
            svg: miniTrendChart(pts, {
              width: 515, color: GRAIN_DAILY, labelColor: INK,
              yScale: true, valueFormatter: lakhs, insetFirstLabel: true,
              gridRight: 46, gridLeft: 6, gridTop: 12, gridBottom: 18,
              ...chartOpts,
            }),
            width: 515,
          }
          : { text: "No liability readings in this window.", fontSize: 8, color: MUTED, italics: true, margin: [12, 2, 0, 0] },
      ],
      margin: [12, 2, 0, 8],
      unbreakable: true,
    });
    const gapNote = (pts) => (pts.some((p) => p.value === null) ? " Breaks mark days with no reading." : "");

    const dailyPts = denseDays("driver_wallet_balance", 7);
    block.push(liabilityBlock(
      "Daily Trend",
      "Liability at each day's close, last 7 days — a level, not a daily total." + gapNote(dailyPts),
      dailyPts,
      { height: 120 },
    ));

    const TREND_DAYS = 30;
    const trendPts = denseDays("driver_wallet_balance_30d", TREND_DAYS);
    const readings = trendPts.filter((p) => p.value !== null);
    // Net movement across the window, first reading -> latest, with BOTH endpoint values in
    // text: the chart labels only the dated points (every 3rd day, counted back from the
    // latest — see miniTrendChart labelMode 'axis'), which usually skips the first reading, so
    // this line is where the starting level is read.
    // Printed in ink, not green/red: a rising liability is neither good nor bad on its own
    // (anomaly.js rates it 'neutral').
    let changeLine = null;
    if (readings.length >= 2) {
      const first = readings[0], last = readings[readings.length - 1];
      const diff = last.value - first.value;
      const pct = pctDelta(last.value, first.value);
      const sign = (n) => (n >= 0 ? "+" : "−"); // U+2212, matching width of "+"
      changeLine = {
        text: [
          { text: "CHANGE OVER THE WINDOW  ", fontSize: 7, color: MUTED, characterSpacing: 0.3 },
          { text: `${sign(diff)}₹${lakhs(Math.abs(diff))}`, fontSize: 10, bold: true, color: INK },
          { text: pct == null ? "" : `  (${sign(pct)}${Math.abs(Number(pct)).toFixed(2)}%)`, fontSize: 8, color: INK },
          // "to", not an arrow: the bundled Ubuntu font has no U+2192 and prints a box.
          { text: `   ₹${lakhs(first.value)} on ${dayMonth(first.pointDate)} to ₹${lakhs(last.value)} on ${dayMonth(last.pointDate)}`, fontSize: 7.5, color: MUTED },
        ],
        margin: [14, 1, 0, 2],
      };
    }
    // Shorter than the window only while the metric is younger than 30 days (it starts
    // 2026-08-17); say so, or a short chart reads as a rendering fault.
    const shortNote = trendPts.length && trendPts.length < TREND_DAYS
      ? ` Only ${trendPts.length} days so far — the liability metric starts 17 Aug 2026.` : "";
    block.push(liabilityBlock(
      "Last 30 Days",
      "Liability at each day's close over the trailing 30 days; each date on the axis carries its value." + shortNote + gapNote(trendPts),
      trendPts,
      // 30 points: about ten dates on an even stride (the latest always shown) — every 3rd at
      // 30 points, every one while the series is short — and a value label on exactly those
      // dated points. Labelling all 30 would overprint: each day gets ~15pt, a label needs ~25.
      // Day + month because the window spans a month boundary. Taller than the others:
      // 30 points need the vertical room, and it does not fit on the section's first page
      // anyway (card + aging + weekly + daily fill it), so it has a page to itself.
      { height: 170, labelMode: "axis", xLabelEvery: Math.max(1, Math.ceil(trendPts.length / 10)), xLabelFormatter: dayMonth },
      changeLine,
    ));
  }

  // ─── Charts ───
  // `noChart` sections stop here — they are a card (+ table) and nothing else.
  if (sec.noChart) return block;

  const actualDates = [
    ...new Set(
      seriesRows.filter((s) => (s.kind == null || s.kind === "actual")).map((s) => s.pointDate),
    ),
  ].sort();

  // Merged report: one 3-graph block per metric — WEEKLY big on top, then DAILY + MONTHLY
  // small beneath (kept together, never split). No forecast; weekly & monthly carry the
  // dashed to-date point. The multi-series detail lives in the breakdown table above.
  if (CFG.mergedHorizons) {
    // One labelled 3-graph block per charted series (primary + every sub-series), so the
    // detail the daily report charted is preserved — each at daily/weekly/monthly.
    const metricLabelOf = (k) => (metrics.find((m) => m.reportName === sec.name && m.metricKey === k) || {}).metricLabel || k;
    // Permanent per-grain colours (line/area + to-date); titles & point numbers stay navy.
    const lab = (t) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, margin: [0, 0, 0, 1] });

    // Composition section (e.g. Other Expenses): keep it STACKED at all three grains.
    if (sec.components) {
      const dDates = [...new Set(seriesRows.filter((s) => sec.components.includes(s.seriesKey) && (s.kind == null || s.kind === "actual")).map((s) => s.pointDate))].sort();
      const dComps = sec.components.map((k, i) => {
        const m = {}; seriesRows.filter((s) => s.seriesKey === k && (s.kind == null || s.kind === "actual")).forEach((s) => { m[s.pointDate] = Number(s.value) || 0; });
        return { name: metricLabelOf(k), color: COMPONENT_PALETTE[i % COMPONENT_PALETTE.length], values: dDates.map((d) => m[d] || 0) };
      });
      const cArr = (idx, dates) => sec.components.map((k, i) => {
        const m = {}; ((idx && idx[k]) || []).forEach((p) => { m[p.pointDate] = p.value; });
        return { name: metricLabelOf(k), color: COMPONENT_PALETTE[i % COMPONENT_PALETTE.length], values: dates.map((d) => m[d] || 0) };
      });
      const wDates = ((CFG._wk && CFG._wk[sec.components[0]]) || []).map((p) => p.pointDate);
      const mDates = ((CFG._mo && CFG._mo[sec.components[0]]) || []).map((p) => p.pointDate);
      block.push({
        stack: [
          blockHeader("Breakdown (stacked)", "Composition: " + sec.components.map(metricLabelOf).join(" + ")),
          lab("WEEKLY · last 7 weeks"),
          { svg: stackedAreaChart(wDates, cArr(CFG._wk, wDates), [], { width: 515, height: 150, xLabelFormatter: formatWeekLabel }), width: 515 },
          { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: "#000" }], margin: [0, 4, 0, 4] },
          {
            columns: [
              { width: 247, stack: [lab("DAILY · last 7 days"), { svg: stackedAreaChart(dDates, dComps, [], { width: 247, height: 125, showLegend: false }), width: 247 }] },
              { width: 1, canvas: [{ type: "line", x1: 0, y1: 0, x2: 0, y2: 138, lineWidth: 1, lineColor: "#000" }] },
              { width: 247, stack: [lab("MONTHLY · last 7 months"), { svg: stackedAreaChart(mDates, cArr(CFG._mo, mDates), [], { width: 247, height: 125, showLegend: false, denseX: true, xLabelFormatter: formatMonthLabel }), width: 247 }] },
            ], columnGap: 9, margin: [0, 0, 0, 0]
          },
        ],
        margin: [12, 2, 0, 0],
        unbreakable: true,
      });
      return block;
    }

    const chartList = sec.multiCharts
      ? sec.multiCharts.map((mc) => ({ key: mc.series, label: mc.title }))
      : [{ key: sec.series, label: sec.title }];
    // Merged-report-only extra charts (e.g. Active Membership), appended after the multiCharts.
    if (sec.mergedExtraCharts) chartList.push(...sec.mergedExtraCharts.map((mc) => ({ key: mc.series, label: mc.title })));
    // Lead with the section's primary metric (e.g. Wallet Consumption before Recharge).
    const pIdx = chartList.findIndex((c) => c.key === sec.series);
    if (pIdx > 0) chartList.unshift(chartList.splice(pIdx, 1)[0]);

    // Today / This week / This month numbers, shown inside each metric's own block.
    const lastVal = (idx, key) => { const a = idx && idx[key]; return a && a.length ? a[a.length - 1].value : null; };
    // ABS on the baseline for the same reason as reports/lib.js pctDelta — a negative prior
    // (profit) otherwise inverts the sign of the change.
    const pctPrev = (idx, key) => { const a = idx && idx[key]; if (!a || a.length < 2) return null; const c = a[a.length - 1].value, p = a[a.length - 2].value; return p ? ((c - p) / Math.abs(p)) * 100 : null; };
    const numbersRow = (key, unit) => {
      const m = metrics.find((x) => x.reportName === sec.name && x.metricKey === key) || {};
      const getProgress = (reportName, k) => (CFG._progressMap && CFG._progressMap[reportName + "||" + k]) || { wtd: null, wtdDelta: null, mtd: null, mtdDelta: null };
      const prog = getProgress(sec.name, key);
      const cell = (v) => (v == null ? "—"
        : SIGNED_RAW_KEYS.has(key) ? fmtSignedRaw(v, unit)
        : unit === "inr" ? "₹" + fmtShort(v) : num(v));
      const kpi = (l, v, pct) => {
        const d = deltaText(pct); return {
          width: "*", stack: [
            { text: l, fontSize: 7, color: MUTED, characterSpacing: 0.3 },
            { text: cell(v), fontSize: 13, bold: true, color: INK, margin: [0, 1, 0, 0] },
            { text: d.text.replace(" " + CFG.deltaSuffix, ""), fontSize: 7.5, color: d.color },
          ]
        };
      };
      return {
        columns: [
          kpi("PREV DAY", m.value, m.pctDelta),
          kpi("THIS WEEK", prog.wtd, prog.wtdDelta),
          kpi("THIS MONTH", prog.mtd, prog.mtdDelta),
        ], columnGap: 16, margin: [14, 1, 0, 3]
      };
    };

    const todayOnlyNumbersRow = (key, unit) => {
      const m = metrics.find((x) => x.reportName === sec.name && x.metricKey === key) || {};
      const cell = (v) => (v == null ? "—"
        : SIGNED_RAW_KEYS.has(key) ? fmtSignedRaw(v, unit)
        : unit === "inr" ? "₹" + fmtShort(v) : num(v));
      const d = deltaText(m.pctDelta);
      return {
        columns: [
          {
            width: "*", stack: [
              { text: "PREV DAY", fontSize: 7, color: MUTED, characterSpacing: 0.3 },
              { text: cell(m.value), fontSize: 13, bold: true, color: INK, margin: [0, 1, 0, 0] },
              { text: d.text.replace(" " + CFG.deltaSuffix, ""), fontSize: 7.5, color: d.color },
            ]
          }
        ], margin: [14, 1, 0, 3]
      };
    };

    chartList.forEach((cs) => {
      const m = metrics.find((x) => x.reportName === sec.name && x.metricKey === cs.key) || {};
      const unit = m.unit || "inr";
      const daily = seriesRows
        .filter((s) => s.seriesKey === cs.key && (s.kind == null || s.kind === "actual"))
        .map((s) => ({ pointDate: s.pointDate, value: s.value }))
        .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));

      if (sec.name === "routes" || sec.name === "payment_distribution") {
        return; // Handled specially below
      }

      if (sec.name === "active_users" || sec.name === "driver_wallet_balance") {
        // 3+ charts on one page (Active Users: daily/weekly/monthly) need a shorter chart so
        // they all fit without spilling to a second page; 1-2 charts keep the taller 135.
        const chH = chartList.length >= 3 ? 118 : 135;
        block.push({
          stack: [
            // Styled header: section accent + metric name + what-it-is caption (page-identifiable).
            blockHeader(cs.label, SERIES_DESC[cs.key]),
            todayOnlyNumbersRow(cs.key, unit),
            { svg: miniTrendChart(daily, { width: 515, height: chH, color: GRAIN_DAILY, labelColor: INK, gridRight: 46, gridLeft: 6, gridTop: 12, gridBottom: 18 }), width: 515 },
          ],
          margin: [12, 2, 0, 0],
          unbreakable: true,
        });
      } else if (sec.name === "driver_ltv") {
        const mo = (CFG._mo && CFG._mo[cs.key]) || [];
        const isMonthComplete = monthStart(addDays(reportDate, 1)) !== monthStart(reportDate);
        const prog = (CFG._progressMap && CFG._progressMap[sec.name + "||" + cs.key]) || {};
        const mtd = !isMonthComplete && prog.mtd !== undefined ? prog.mtd : (CFG._mtd ? CFG._mtd[cs.key] : undefined);
        block.push({
          stack: [
            // Styled header: section accent + metric name + what-it-is caption (page-identifiable).
            blockHeader(cs.label, SERIES_DESC[cs.key]),
            todayOnlyNumbersRow(cs.key, unit),
            {
              svg: miniTrendChart(mo, {
                width: 515,
                height: 135,
                color: GRAIN_MONTHLY,
                partialColor: GRAIN_PARTIAL,
                labelColor: INK,
                xLabelFormatter: formatMonthLabel,
                partial: mtd != null ? { value: mtd, label: "now" } : null,
                gridRight: 46,
                gridLeft: 6,
                gridTop: 12,
                gridBottom: 18
              }),
              width: 515
            },
          ],
          margin: [12, 2, 0, 0],
          unbreakable: true,
        });
      } else {
        const wk = (CFG._wk && CFG._wk[cs.key]) || [];
        const mo = (CFG._mo && CFG._mo[cs.key]) || [];
        const isWeekComplete = new Date(reportDate + "T00:00:00Z").getUTCDay() === 0; // Sunday
        const isMonthComplete = monthStart(addDays(reportDate, 1)) !== monthStart(reportDate);
        const metricKey = cs.key === "premium_users_daily" ? "premium_users" : cs.key;
        const prog = (CFG._progressMap && CFG._progressMap[sec.name + "||" + metricKey]) || {};
        const wtd = !isWeekComplete && prog.wtd !== undefined ? prog.wtd : (CFG._wtd ? CFG._wtd[cs.key] : undefined);
        const mtd = !isMonthComplete && prog.mtd !== undefined ? prog.mtd : (CFG._mtd ? CFG._mtd[cs.key] : undefined);
        block.push({
          stack: [
            // Styled header: section accent + metric name + what-it-is caption (page-identifiable).
            blockHeader(cs.label, SERIES_DESC[cs.key]),
            numbersRow(metricKey, unit),
            lab("WEEKLY · last 7 weeks"),
            {
              svg: miniTrendChart(wk, {
                width: 515, height: 135, color: GRAIN_WEEKLY, partialColor: GRAIN_PARTIAL, labelColor: INK, xLabelFormatter: formatWeekLabel,
                partial: wtd != null ? { value: wtd, label: "now" } : null
              }), width: 515
            },
            // Horizontal black rule separating the weekly hero from the daily/monthly pair.
            { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: "#000" }], margin: [0, 4, 0, 4] },
            {
              columns: [
                {
                  width: 247, stack: [lab("DAILY · last 7 days"),
                  { svg: miniTrendChart(daily, { width: 247, height: 120, color: GRAIN_DAILY, labelColor: INK, gridRight: 18, gridLeft: 2, gridTop: 14, gridBottom: 16 }), width: 247 }]
                },
                // Vertical black rule between the daily and monthly charts.
                { width: 1, canvas: [{ type: "line", x1: 0, y1: 0, x2: 0, y2: 133, lineWidth: 1, lineColor: "#000" }] },
                {
                  width: 247, stack: [lab("MONTHLY · last 7 months"),
                  {
                    svg: miniTrendChart(mo, {
                      width: 247, height: 120, color: GRAIN_MONTHLY, partialColor: GRAIN_PARTIAL, labelColor: INK, xLabelFormatter: formatMonthLabel,
                      partial: mtd != null ? { value: mtd, label: "now" } : null, denseX: true, gridRight: 20, gridLeft: 2, gridTop: 14, gridBottom: 16
                    }), width: 247
                  }]
                },
              ], columnGap: 9, margin: [0, 0, 0, 0]
            },
          ],
          margin: [12, 2, 0, 0],
          unbreakable: true,
        });
      }
    });

    // Subscription expiry outlook — rendered LAST in the section (below the Active Membership
    // chart), per request: paid-membership expiry counts per month + the current-month recharge.
    if (sec.name === "subscription") {
      const expRows = breakdown.filter((m) => /^sub_(expiry|renewed)_/.test(m.metricKey));
      if (expRows.length) {
        block.push({
          stack: [
            blockHeader("Subscription Expiry Outlook", "Current month frozen on the 1st; renewals out of that cohort; future months live"),
            {
              table: {
                widths: ["*", "auto"],
                body: [
                  [
                    { text: "MONTH", fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, border: [false, false, false, true] },
                    { text: "DRIVERS", fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: "right", border: [false, false, false, true] },
                  ],
                  ...expRows.map((m) => [
                    { text: m.metricLabel, fontSize: 10, color: INK, margin: [0, 3, 0, 0] },
                    { text: num(m.value), fontSize: 10, bold: true, color: INK, alignment: "right", margin: [0, 3, 0, 0] },
                  ]),
                ],
              },
              layout: {
                hLineWidth: (i) => (i === 1 ? 1.2 : 0), vLineWidth: () => 0, hLineColor: () => sec.color,
                paddingLeft: (i) => (i === 0 ? 0 : 14), paddingRight: () => 0, paddingTop: () => 4, paddingBottom: () => 4,
              },
              margin: [12, 0, 0, 8],
            },
          ],
          margin: [12, 6, 0, 0],
          unbreakable: true,
        });
      }

      // Membership Waterfall — month-to-date bridge of the active-membership stock:
      // Opening (1st) + New + Win-backs + Renewed-of-expiring − Expired ± Adj = Closing.
      // Expired is the GROSS cohort due so far (renewed added back separately), so net
      // churn = Expired − Renewed. Adj reconciles the flag-based opening/closing snapshot
      // against the payment/cohort-based flows (different sources — deliberate drift line).
      const mw = (k) => byKey[k] && byKey[k].value != null ? Number(byKey[k].value) : null;
      if (mw("mw_opening") != null && mw("mw_closing") != null) {
        const openLbl = (byKey.mw_opening.metricLabel.match(/1 [A-Za-z]{3}/) || ["Open"])[0];
        const closeLbl = (byKey.mw_closing.metricLabel.match(/\d+ [A-Za-z]{3}/) || ["Now"])[0];
        block.push({
          stack: [
            blockHeader("Membership Waterfall (month-to-date)",
              "Active members bridged 1st → today; expired is gross (renewals added back); Adj = source drift"),
            {
              svg: waterfallChart([
                { label: openLbl,      value: mw("mw_opening"), kind: "total" },
                { label: "New",        value: mw("mw_new"),     kind: "pos" },
                { label: "Win-back",   value: mw("mw_winback"), kind: "pos" },
                { label: "Renewed",    value: mw("mw_renewed"), kind: "pos" },
                { label: "Expired",    value: mw("mw_expired"), kind: "neg" },
                { label: "Adj",        value: mw("mw_drift"),   kind: "adj" },
                { label: closeLbl,     value: mw("mw_closing"), kind: "total" },
              ]),
              margin: [12, 2, 0, 0],
            },
            // What each bar means — kept on the page so the chart reads without the docs.
            {
              margin: [14, 4, 0, 0],
              stack: [
                ["New", "first-ever subscription payment made this month (driver was not due to expire this month)."],
                ["Win-back", "driver whose plan expired in an EARLIER month and who paid again this month."],
                ["Renewed", "driver due to expire THIS month (frozen 1st-of-month cohort) who paid again this month."],
                ["Expired", "due to expire by the report date — gross count; the renewed ones are added back by the Renewed bar, so net churn = Expired − Renewed."],
                ["Adj", "reconciliation remainder — the membership snapshot and the payment-based flows come from different sources, so the small gap is shown honestly instead of hidden."],
              ].map(([term, def]) => ({
                text: [
                  { text: term + " — ", bold: true, color: INK },
                  { text: def, color: MUTED },
                ],
                fontSize: 7,
                margin: [0, 0.5, 0, 0],
              })),
            },
          ],
          margin: [12, 6, 0, 0],
          unbreakable: true,
        });
      }

      // Renewal rate by plan group / by top cities — pooled over the last 3 COMPLETED
      // months' frozen expiry cohorts (rates are final, they don't drift through the
      // month). Bar values are % (rr_ rows); each row's priorValue carries the pooled
      // cohort size for the caption. Cities = top 5 by rate among cohorts ≥ 50 drivers.
      // Explicit ordering — the breakdown array arrives in BigQuery result order, which
      // is arbitrary: plans longest-first (image convention), cities by their emitted
      // rank suffix (rate-descending from the rollup).
      const rrPlanOrder = ["Quarterly", "Monthly"];
      const rrPlans = breakdown.filter((m) => /^rr_plan_/.test(m.metricKey))
        .sort((a, b) => rrPlanOrder.indexOf(a.metricLabel) - rrPlanOrder.indexOf(b.metricLabel));
      const rrCities = breakdown.filter((m) => /^rr_city_/.test(m.metricKey))
        .sort((a, b) => Number(a.metricKey.slice(8)) - Number(b.metricKey.slice(8)));
      const rrDutyOrder = ["rr_duty_0", "rr_duty_1_2", "rr_duty_3_5", "rr_duty_6p"];
      const rrDuties = breakdown.filter((m) => /^rr_duty_/.test(m.metricKey))
        .sort((a, b) => rrDutyOrder.indexOf(a.metricKey) - rrDutyOrder.indexOf(b.metricKey));
      if (rrPlans.length || rrCities.length) {
        const items = (rows) => rows.map((m) => ({ label: m.metricLabel, value: m.value }));
        const cohortNote = (rows) => rows.map((m) => `${m.metricLabel} ${num(m.priorValue)}`).join(" · ");
        const chartCol = (title, rows) => ({
          width: 247, stack: [
            { text: title, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, margin: [0, 0, 0, 1] },
            { svg: pctBarChart(items(rows), { width: 247, height: 150, color: sec.color }), width: 247 },
            { text: "expiring drivers: " + cohortNote(rows), fontSize: 6.5, color: MUTED, italics: true, margin: [0, 2, 0, 0] },
          ],
        });
        block.push({
          stack: [
            blockHeader("Renewal Rate — Last 3 Completed Months",
              "renewed = expiring-cohort driver who paid again within their expiry month; pooled across the 3 monthly cohorts"),
            {
              columns: [
                ...(rrPlans.length ? [chartCol("BY PLAN GROUP", rrPlans)] : []),
                ...(rrCities.length ? [chartCol("BY TOP CITIES · best rate, cohort ≥ 50", rrCities)] : []),
              ],
              columnGap: 12, margin: [12, 2, 0, 0],
            },
            // Third chart on its own row: renewal rate vs duties (customer connections via
            // TripsConfirmed) the driver received in the calendar month BEFORE expiry.
            ...(rrDuties.length ? [{
              columns: [chartCol("BY DUTIES RECEIVED · month before expiry", rrDuties)],
              margin: [12, 6, 0, 0],
            }] : []),
            {
              text: "Active plans only: Quarterly = 3 mo · Monthly = monthly + plusplan (both 30-day). Legacy plans (yearly, half-yearly — no longer sold) are excluded from this chart.",
              fontSize: 7, color: MUTED, italics: true, margin: [14, 3, 0, 0],
            },
          ],
          margin: [12, 6, 0, 0],
          unbreakable: true,
        });
      }
    }
    return block;
  }

  // ─── Daily standalone report: original per-section charts (with forecast) ───
  const forecastPts = seriesRows
    .filter((s) => s.seriesKey === sec.series && s.kind === "forecast")
    .map((s) => ({
      pointDate: s.pointDate,
      value: s.value,
      low: s.lowerBound,
      high: s.upperBound,
    }))
    .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));

  if (sec.multiCharts && actualDates.length) {
    // Multi-chart section: one filled-area chart per subseries, labelled at every
    // actual point, with the standard 1-day forecast continuation + 95% band.
    // Cap each page at 2 charts: every 3rd chart starts a new page.
    sec.multiCharts.forEach((mc, i) => {
      const title = {
        text: mc.title,
        fontSize: 11,
        bold: true,
        color: INK,
        margin: [12, 8, 0, 3],
      };
      if (i > 0 && i % 2 === 0) title.id = `pb-chart-${sec.name}-${i}`;
      // Register for the index's subsection rows (reuse the pb- id when one exists —
      // a node has one id, and the page-break logic keys on the pb- prefix).
      if (!title.id) title.id = `ref-sub-${sec.name}-${SUB_INDEX.length}`;
      SUB_INDEX.push({ section: sec.name, label: mc.title, id: title.id });
      block.push(title);
      const actual = seriesRows
        .filter((s) => s.seriesKey === mc.series && (s.kind == null || s.kind === "actual"))
        .map((s) => ({ pointDate: s.pointDate, value: s.value }))
        .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
      const fc = seriesRows
        .filter((s) => s.seriesKey === mc.series && s.kind === "forecast")
        .map((s) => ({
          pointDate: s.pointDate,
          value: s.value,
          low: s.lowerBound,
          high: s.upperBound,
        }))
        .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
      block.push({
        svg: areaBasicChart(actual, fc, {
          width: 515,
          height: CFG.chartHeights.multi,
          color: sec.color,
          xLabelFormatter: CFG.xLabelFormatter,
        }),
        width: 515,
      });
    });
  } else if (sec.components && actualDates.length) {
    const components = sec.components.map((key, i) => {
      const byDate = {};
      seriesRows
        .filter((s) => s.seriesKey === key && (s.kind == null || s.kind === "actual"))
        .forEach((s) => {
          byDate[s.pointDate] = Number(s.value) || 0;
        });
      const label =
        (
          metrics.find(
            (m) => m.reportName === sec.name && m.metricKey === key,
          ) || {}
        ).metricLabel || key;
      return {
        name: label,
        color: COMPONENT_PALETTE[i % COMPONENT_PALETTE.length],
        values: actualDates.map((d) => byDate[d] || 0),
      };
    });
    block.push({
      svg: stackedAreaChart(actualDates, components, forecastPts, {
        width: 515,
        height: CFG.chartHeights.stacked,
        xLabelFormatter: CFG.xLabelFormatter,
      }),
      width: 515,
    });
    if (forecastPts.length && CFG.includeForecastCaption) {
      block.push({
        text: "Stacked = category breakdown · dashed = 1-day total forecast · shaded = 95% range",
        fontSize: 7,
        color: MUTED,
        italics: true,
        margin: [12, 4, 0, 0],
      });
    }
  } else if (actualDates.length) {
    const seriesLabel = (CFG.sectionTitle[sec.name] || {}).caption || sec.seriesLabel;
    if (seriesLabel) {
      block.push({
        text: seriesLabel,
        fontSize: 11,
        bold: true,
        color: INK,
        margin: [12, 8, 0, 3],
      });
    }
    const actual = seriesRows
      .filter((s) => s.seriesKey === sec.series && (s.kind == null || s.kind === "actual"))
      .map((s) => ({ pointDate: s.pointDate, value: s.value }))
      .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
    const chart =
      sec.chartType === "bar"
        ? barChart
        : sec.chartType === "area-basic"
          ? areaBasicChart
          : areaChart;
    // Keep the chart and its forecast caption together so the tiny caption can never
    // overflow onto the next section's page (a stray-line "bleed").
    const chartStack = [
      { svg: chart(actual, forecastPts, { width: 515, height: CFG.chartHeights.single, color: sec.color, xLabelFormatter: CFG.xLabelFormatter }), width: 515 },
    ];
    if (forecastPts.length && CFG.includeForecastCaption) {
      const cap =
        sec.chartType === "bar"
          ? "Solid bars = actual · faded = 1-day forecast · shaded = 95% range"
          : "Solid = actual · dashed = 1-day forecast · shaded = 95% range";
      chartStack.push({
        text: cap,
        fontSize: 7,
        color: MUTED,
        italics: true,
        margin: [12, 4, 0, 0],
      });
    }
    block.push({ stack: chartStack, unbreakable: true });
  }

  return block;
}

// Cover KPI grid, grouped into labelled rows (4 cards each). Each group renders a
// small accent heading above its row of cards.
const COVER_KPIS = [
  {
    title: "Collections", color: "#2563eb", items: [
      { key: "total_collection", label: "Total Collection" },
      { key: "subscription_collection", label: "Subscription Collection" },
      { key: "wallet_collection", label: "Wallet Collection" },
      { key: "suvidha_collected", label: "Suvidha Collection (Direct)" },
      // Lead Collection — the lead-panel Rs.5,000 advance deposits, which are the ONLY lead
      // money that is gateway collection. They reach businessDataset.Payments under
      // `category='others'`, so they were ALREADY inside Total Collection from 2026-08-12
      // with no line of their own — this card is what makes the four streams reconcile to
      // the total again (BUSINESS_REPORT_LOGIC.md section 2).
      //
      // Same metricKey as the Leads group's "Deposit Collected" card, deliberately: one
      // source of truth, so the two can never print different numbers for the same money.
      // Relabelled here because in a Collections context what matters is that it is the
      // fourth stream of Total Collection, not that it happens to be a deposit. The two
      // labels never collide on one page — the business report hides the Leads group
      // (excludeKpiGroups) and the Lead Model Report whitelists it and drops Collections.
      //
      // Needs no rollup change: lead_model carries the key prev-day, and month_progress /
      // year_progress carry the MTD / YTD sums, so all three horizons resolve as-is.
      //
      // NOT a stock — the deposit FLOW sums over a window, unlike lead_deposit_float, which
      // is the level and lives in STOCK_KEYS. Keep it out of that set.
      //
      // Lead SALES revenue (`lead_revenue`) is deliberately NOT added to this group: every
      // lead purchase is paid by wallet debit (paymentDetails_source='wallet', 110 of 110),
      // so that money already entered as Wallet Collection at top-up time. Adding it here
      // would double-count it and push the parts above the total.
      { key: "lead_deposit_collected", label: "Lead Collection" },
    ]
  },
  {
    title: "Revenue", color: "#b45309", items: [
      { key: "total_revenue", label: "Total Revenue" },
      { key: "rev_subscription_revenue", label: "Subscription Revenue" },
      { key: "rev_booking_revenue", label: "Booking Revenue" },
      { key: "suvidha_total_revenue", label: "Suvidha Revenue" },
      // Vendor Revenue — subscription payments with no driverId and amount > Rs.5,000
      // (GST-excluded). A fifth stream of Total Revenue, carved OUT of Subscription Revenue
      // above rather than added on top, so the streams still sum to the total.
      { key: "rev_vendor_revenue", label: "Vendor Revenue" },
      // ⚠ Lead Sales Revenue is NOT part of Total Revenue above — reports/revenue.js sums
      // subscription + booking + suvidha + guaranteed + vendor only. It sits here because it
      // is revenue and belongs with the other streams, but the cards in this group no longer
      // add up to the Total Revenue card. Folding it in would mean changing revenue.js,
      // profit.js, the forecast union and both progress modules together.
      { key: "lead_revenue", label: "Lead Sales Revenue" },
    ]
  },
  {
    title: "Profit & Expenses", color: "#16a34a", items: [
      { key: "total_profit", label: "Total Profit" },
      { key: "profit_total_expense", label: "Total Expense" },
      { key: "total_expense", label: "Marketing Expense" },
      { key: "total_tech_expense", label: "Tech Expense" },
    ]
  },
  {
    title: "Wallet", color: "#4f46e5", items: [
      { key: "wallet_topup", label: "Wallet Recharge" },
      { key: "wallet_consumption", label: "Wallet Consumption" },
      { key: "booking_consumption", label: "Wallet Booking Consumption" },
      { key: "suvidha_consumption", label: "Wallet Suvidha Consumption" },
      // Lead-panel spend funded from driver wallets. Source-filtered at the view
      // (`v_lead_model_daily.lead_wallet_spend`, paymentDetails_source='wallet'), NOT derived
      // from businessDataset.Wallet — a lead debit is indistinguishable there (category
      // 'others', NULL subcategory, no join key back to LeadPayments).
      //
      // ⚠ This is a NAMED SUB-PART of the 'others' slice of Wallet Consumption, not a fourth
      // sibling of Booking / Suvidha. `others` carries non-lead spend too and stays larger
      // (₹1,727 vs ₹1,498 on 2026-08-17), so these cards do NOT sum to Wallet Consumption.
      //
      // Same money as the Revenue group's "Lead Sales Revenue" seen from the wallet side, but
      // deliberately a SEPARATE key: lead_revenue counts every purchase whatever funded it,
      // this one counts only the wallet-funded ones. They agree today (110/110 wallet) and are
      // allowed to diverge later without either label becoming a lie.
      { key: "lead_wallet_consumption", label: "Wallet Lead Consumption" },
      // Membership paid for out of the driver wallet — the in-app "buy membership from wallet"
      // flow, live since 2026-08-25. Source-filtered at the view
      // (`v_membership_wallet_daily`: the flow's own fixed message since 2026-09-16 — 'Membership
      // purchase', 'Membership purchase (N days)', bare 'membership' — plus the free-text agent
      // notes that preceded it), NOT derived from businessDataset.Wallet: a membership debit is
      // indistinguishable there (category 'others', NULL subcategory) and Wallet has no
      // message column at all.
      //
      // ⚠ Like Wallet Lead Consumption, this is a NAMED SUB-PART of the 'others' slice of
      // Wallet Consumption, not a fourth sibling of Booking / Suvidha. These cards do NOT sum
      // to Wallet Consumption.
      //
      // The count card is the same money seen as volume — how many memberships that spend
      // bought — so the two always move together and a divergence means a price change.
      { key: "membership_wallet_consumption", label: "Wallet Membership Consumption" },
      { key: "membership_wallet_purchases", label: "Membership Purchases (Wallet)" },
      { key: "driver_wallet_balance", label: "Driver Wallet Balance" },
    ]
  },
  {
    title: "Suvidha", color: "#ea580c", items: [
      { key: "suvidha_total_collection", label: "Suvidha Total Collection" },
      { key: "suvidha_tax", label: "Suvidha Govt Amount" },
      { key: "suvidha_taxes_revenue", label: "Taxes Revenue" },
      { key: "suvidha_challan_revenue", label: "Challan Revenue" },
    ]
  },
  {
    title: "Users", color: "#db2777", items: [
      { key: "onboarded_users", label: "Onboarded Users" },
      { key: "active_users_7d", label: "Active Users - 7 days" },
      { key: "active_users_30d", label: "Active Users 30 days" },
      { key: "total_unique_drivers", label: "Driver Value" },
    ]
  },
  // Lead panel (wasted-trip recovery). The two flows sum across all three windows;
  // Deposit Float Held and Active Depositors are live levels, so their cards read
  // "current level" on the month/year pages instead of a to-date subtitle.
  //
  // Excluded from the business report's KPI pages by DEFAULT_CFG.excludeKpiGroups — Lead
  // Sales Revenue lives in the Revenue group there instead. The group is kept defined
  // because the standalone Lead Model Report whitelists it, and it IS that report's summary.
  {
    title: "Leads", color: "#0f766e", items: [
      // Bucketed on the PAYMENT day, so prev-day / MTD / YTD all answer "leads actually bought
      // in this window" regardless of when the trip was created. Emitted by lead-model.js
      // (prev day) and month-progress.js / year-progress.js (MTD / YTD).
      { key: "leads_sold_total", label: "Leads Sold (paid)" },
      { key: "lead_revenue", label: "Lead Sales Revenue" },
      { key: "lead_deposit_collected", label: "Deposit Collected" },
      { key: "lead_deposit_float", label: "Deposit Float Held" },
      { key: "lead_active_depositors", label: "Active Depositors" },
    ]
  },
];

// On-brand KPI-group accents — full brand palette (indigo · plum · coral · gold), cycled.
COVER_KPIS.forEach((g, i) => { g.color = GROUP_PALETTE[i % GROUP_PALETTE.length]; });

function buildDoc({ metrics, series }, reportDate, detailLinks = {}) {
  // Resolve a KPI def to a card; empty placeholder when the metric is missing or blank.
  const emptyCard = { metricKey: null, metricLabel: "", value: null, priorValue: null, pctDelta: null, unit: "" };
  const resolveKpi = (def) => {
    if (def.key === null) return emptyCard;
    // Exclude month_progress — it shares metricKeys with the daily reports, and must not
    // shadow the daily value on the KEY METRICS page (the month page resolves it separately).
    const found = metrics.find((m) => m.metricKey === def.key && m.reportName !== "month_progress");
    return found ? { ...found, metricLabel: def.label } : emptyCard;
  };
  // Full-bleed navy cover — Option B: Bold Statement. Wordmark at top, hero title
  // centered on the page, yellow accent line, date below. Yellow stripe at bottom.
  // All absolutePosition so subsequent page margins are unaffected.
  const content = [
    // Full-page navy background + yellow stripe at bottom + accent line.
    {
      absolutePosition: { x: 0, y: 0 },
      canvas: [
        { type: "rect", x: 0, y: 0, w: PAGE_W_PT, h: 842, color: CW_NAVY },
        { type: "rect", x: 0, y: 836, w: PAGE_W_PT, h: 6, color: CW_YELLOW },
        { type: "rect", x: 50, y: 480, w: 120, h: 3, color: CW_YELLOW },
      ],
    },
    // Cabs/Wale wordmark — yellow "Cabs" + white "Wale".
    {
      absolutePosition: { x: 50, y: 120 },
      text: [
        { text: "Cabs", color: CW_YELLOW, fontSize: 56, bold: true },
        { text: "Wale", color: CW_WHITE, fontSize: 56, bold: true },
      ],
    },
    // Tagline under wordmark.
    {
      absolutePosition: { x: 52, y: 180 },
      text: "Outstation Travel, Reimagined.",
      fontSize: 11,
      color: CW_TAGLINE,
      italics: true,
    },
    // Hero title — all-caps, 48pt, bold.
    {
      absolutePosition: { x: 50, y: 420 },
      text: CFG.heroTitle,
      fontSize: 48,
      bold: true,
      color: CW_WHITE,
    },
    {
      absolutePosition: { x: 50, y: 510 },
      text: CFG.subtitle || prettyDate(reportDate),
      fontSize: 16,
      color: CW_TAGLINE,
    },
    // Empty flow element that triggers the page break — all visible cover content is
    // absolute-positioned, so the document flow on page 1 is otherwise empty.
    { text: "", pageBreak: "after" },
  ];

  // Build every report section FIRST (into an array, not the flow) so blockHeader() has
  // populated SUB_INDEX before the index table below is constructed. The content itself
  // is pushed into the document at its usual position after the progress pages.
  SUB_INDEX.length = 0;
  // Sections/KPI groups this render includes (CFG.sectionNames / CFG.kpiGroups filter
  // the full business layout down — e.g. the Product Report).
  const activeSections = CFG.sectionNames
    ? SECTIONS.filter((s) => CFG.sectionNames.includes(s.name))
    : SECTIONS.filter((s) => !(CFG.excludeSectionNames || []).includes(s.name));
  const activeKpiGroups = CFG.kpiGroups
    ? COVER_KPIS.filter((g) => CFG.kpiGroups.includes(g.title))
    : COVER_KPIS.filter((g) => !(CFG.excludeKpiGroups || []).includes(g.title));
  const sectionContent = [];
  for (const sec of activeSections) {
    const rows = series.filter((s) => s.reportName === sec.name);
    sectionContent.push(...reportSection(sec, metrics, rows, reportDate));
    if (sec.name === "routes") {
      sectionContent.push(routesSection(metrics.filter(m => m.reportName === "routes")));
    }
    if (sec.name === "payment_distribution") {
      sectionContent.push(paymentDistributionSection(metrics.filter(m => m.reportName === "payment_distribution"), sec.color));
    }
    if (sec.name === "state_wise_payment_distribution") {
      sectionContent.push(stateWisePaymentDistributionSection(metrics.filter(m => m.reportName === "state_wise_payment_distribution"), sec.color));
    }
    if (sec.name === "guaranteed_trips") {
      sectionContent.push(guaranteedTripsSection(metrics.filter(m => m.reportName === "guaranteed_trips"), sec.color));
    }
    if (sec.name === "driver_growth") {
      sectionContent.push(driverGrowthSection(
        metrics.filter((m) => m.reportName === "driver_growth"),
        series.filter((sr) => sr.reportName === "driver_growth"),
        sec));
    }
    if (sec.name === "club_analytics") {
      sectionContent.push(clubAnalyticsSection(metrics.filter(m => m.reportName === "club_analytics"), sec.color));
    }
    if (sec.name === "guaranteed_booking_routes") {
      sectionContent.push(guaranteedBookingRoutesSection(metrics.filter(m => m.reportName === "guaranteed_booking_routes"), sec.color));
    }
    // Lead model: the full five-block section only in the Lead Model Report (`leadModelFull`).
    // Every other report carries the one-page summary and links out to it.
    if (sec.name === "lead_model") {
      sectionContent.push(CFG.leadModelFull
        ? leadModelSection(
          metrics.filter(m => m.reportName === "lead_model"),
          series.filter(s => s.reportName === "lead_model"),
          sec)
        : leadModelSummarySection(
          metrics.filter(m => m.reportName === "lead_model"),
          sec,
          detailLinks.lead));
    }
    if (sec.name === "overall_leads") {
      sectionContent.push(overallLeadsSection(
        metrics.filter((m) => m.reportName === "lead_model"),
        series.filter((sr) => sr.reportName === "lead_model"),
        sec));
    }
    if (FUNNEL_COPY[sec.name]) {
      sectionContent.push(funnelSection(
        metrics.filter(m => m.reportName === sec.name), sec.color, FUNNEL_COPY[sec.name]));
    }
    if (sec.name === "app_usage") {
      // section 'usage_data' only — app_usage also emits a 'headline' total_app_users row
      // that belongs on the KEY METRICS page, not as a feature row in this table.
      sectionContent.push(appUsageSection(metrics.filter(m => m.reportName === "app_usage" && m.section === "usage_data"), sec.color));
    }
    if (sec.name === "feature_time") {
      sectionContent.push(featureTimeSection(metrics.filter(m => m.reportName === "feature_time"), sec.color));
    }
    if (sec.name === "support_tickets") {
      sectionContent.push(supportTicketsSection(metrics.filter(m => m.reportName === "support_tickets"), sec.color, reportDate));
    }
    if (sec.name === "flow_distribution") {
      sectionContent.push(flowDistributionSection(
        metrics.filter((m) => m.reportName === "flow_distribution"),
        series.filter((sr) => sr.reportName === "flow_distribution"),
        sec, reportDate));
    }
  }

  // Dynamic Index (Table of Contents)
  const skipIndex = new Set(["daily_arpu", "tech_expenses", "other_expenses"]);
  const formatIndexLabel = (name, defaultTitle) => {
    if (name === "value_drivers") return "Drivers Benefited";
    if (name === "collection") return "Collection (prev day)";
    if (name === "revenue") return "Revenue (prev day)";
    if (name === "profit") return "Profit (prev day)";
    if (name === "consumption") return "Wallet Recharge & Consumption";
    if (name === "driver_ltv") return "Driver LTV & ARPU";
    if (name === "expenses") return "Marketing, Tech & Other Expenses";
    if (name === "users") return "Users Analytics";
    if (name === "trips") return "B2C Trips Analytics (Quotation process)";
    if (name === "routes") return "Top 25 Routes (Customers & Drivers)";
    return defaultTitle;
  };

  const indexBody = [
    [
      { text: "SECTION", fontSize: 9, bold: true, color: INK, characterSpacing: 0.4 },
      { text: "", fontSize: 9, bold: true },
      { text: "PAGE", fontSize: 9, bold: true, color: INK, characterSpacing: 0.4, alignment: "right" }
    ],
    [
      // In compact mode that one page carries all three horizons, so naming it after the
      // prev-day one would undersell it.
      { text: CFG.compactKpiPages ? "Key Metrics" : "Prev Day Metrics", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-key-metrics", color: INK, fontSize: 10, bold: true, alignment: "right" }
    ]
  ];
  if (CFG.skipKpiPages) indexBody.splice(1, 1);

  // Row indices of subsection rows — rendered smaller and tighter than section rows.
  const subIndexRows = new Set();
  for (const sec of activeSections) {
    if (skipIndex.has(sec.name)) continue;
    const title = (CFG.sectionTitle[sec.name] || {}).title || sec.title;
    const label = formatIndexLabel(sec.name, title);
    // A section carrying `newUntil: 'YYYY-MM-DD'` gets a small NEW tag here through that report date.
    const isNew = sec.newUntil && reportDate <= sec.newUntil;
    indexBody.push([
      isNew
        ? { text: [label, { text: "  NEW  ", fontSize: 6.5, bold: true, color: "#FFFFFF", background: CORAL, characterSpacing: 0.4 }],
            color: INK, fontSize: 10, bold: true }
        : { text: label, color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: `ref-sec-${sec.name}`, color: INK, fontSize: 10, bold: true, alignment: "right" }
    ]);
    // Indented sub-rows: every blockHeader() this section rendered (chart blocks, expiry
    // outlook, waterfall, …). Skip a sub that just repeats the section's own title —
    // single-chart sections chart the section metric itself and add nothing to the index.
    for (const sub of SUB_INDEX) {
      if (sub.section !== sec.name) continue;
      if (sub.label.trim().toLowerCase() === label.trim().toLowerCase()
        || sub.label.trim().toLowerCase() === String(title).trim().toLowerCase()) continue;
      subIndexRows.add(indexBody.length);
      indexBody.push([
        { text: sub.label, color: MUTED, fontSize: 8.5, margin: [16, 0, 0, 0] },
        { text: " · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · · ", color: MUTED, fontSize: 8.5, alignment: "right", margin: [0, 0, 5, 0] },
        { pageReference: sub.id, color: MUTED, fontSize: 8.5, alignment: "right" }
      ]);
    }
  }

  content.push(
    ...pageHeading("INDEX", "Report Directory", prettyDate(reportDate)),
    { text: "", margin: [0, 10, 0, 10] },
    {
      table: {
        widths: ["auto", "*", 30],
        body: indexBody
      },
      layout: {
        hLineWidth: (i) => (i === 1 ? 1.2 : 0),
        vLineWidth: () => 0,
        hLineColor: () => INK,
        paddingLeft: () => 0,
        paddingRight: () => 0,
        // Subsection rows sit tight under their section; section rows keep the airy 6pt.
        paddingTop: (i) => (subIndexRows.has(i) ? 1.5 : 6),
        paddingBottom: (i) => (subIndexRows.has(i) ? 1.5 : 6)
      },
      margin: [12, 10, 12, 10]
    },
    { text: "", pageBreak: "after" }
  );

  // The three KPI horizons — prev day, month-to-date, year-to-date — share one card set and
  // differ only in which reportName supplies the value and what the card's subtitle says.
  // A stock (Deposit Float Held, Active Depositors) is a live level, not a running total, so
  // it reads "current level" on the cumulative horizons instead of "month-to-date".
  const monthName = new Date(reportDate + "T00:00:00Z").toLocaleDateString("en-GB", {
    month: "long", year: "numeric", timeZone: "UTC",
  });
  // Indian financial year (1 Apr–31 Mar); Jan–Mar belong to the FY begun the prior April.
  const yd = new Date(reportDate + "T00:00:00Z");
  const fyStart = yd.getUTCMonth() >= 3 ? yd.getUTCFullYear() : yd.getUTCFullYear() - 1;
  const fyLabel = `FY ${fyStart}–${String(fyStart + 1).slice(2)}`;
  const cumulativeCard = (reportName, word) => (def, accent) => {
    if (def.key === null) return emptyCard;
    const found = metrics.find((m) => m.reportName === reportName && m.metricKey === def.key);
    const subtitle = STOCK_KEYS.has(def.key) ? "current level" : word;
    return found ? { ...found, metricLabel: def.label, accent, subtitle, compact: true } : emptyCard;
  };
  const monthCard = cumulativeCard("month_progress", "month-to-date");
  const yearCard = cumulativeCard("year_progress", "year-to-date");
  const gstNote = {
    text: "*Note: All revenue figures are GST-excluded.",
    fontSize: 8,
    color: MUTED,
    italics: true,
    margin: [0, 0, 0, 10],
  };

  // COMPACT KPI MODE (CFG.compactKpiPages) — the three horizons stacked on ONE page instead
  // of one page each. A single-group report like the Lead Model spent three whole pages on
  // three rows of four cards; here the group is named once and the horizons become labelled
  // bands beneath it. Only worth it for a report with few KPI groups, so it is opt-in: the
  // business report keeps the full-page-per-horizon layout, where a page already holds
  // several groups.
  if (!CFG.skipKpiPages && CFG.compactKpiPages) {
    const horizons = [
      {
        key: "Prev Day", band: "PREVIOUS DAY", sub: prettyDate(reportDate),
        card: (d, accent) => ({ ...resolveKpi(d), accent }),
      },
    ];
    if (CFG.includeMonthPage) {
      horizons.push({ key: "Month", band: "THIS MONTH · MONTH-TO-DATE", sub: monthName, card: monthCard });
    }
    if (CFG.includeYearPage) {
      horizons.push({ key: "Year", band: "THIS FINANCIAL YEAR · YEAR-TO-DATE", sub: fyLabel, card: yearCard });
    }

    // Band headline: a full-width filled bar (same device as a section band) naming the
    // horizon and its period. It has to be *loud* — a hairline label was read as decoration
    // and all three card rows were taken for the prev-day one, which is the worst possible
    // misreading on a page where the same four cards repeat three times.
    const bandLabel = (h, accent) => ({
      table: {
        widths: ["*"],
        body: [[
          {
            columns: [
              { width: "*", text: h.band, fontSize: 10, bold: true, color: "#FFFFFF", characterSpacing: 0.8 },
              { width: "auto", text: h.sub, fontSize: 9, color: "#FFFFFF", alignment: "right" },
            ],
            fillColor: accent,
            margin: [9, 5, 9, 5],
          },
        ]],
      },
      layout: "noBorders",
      margin: [0, 6, 0, 6],
    });

    // Title names the horizons rather than repeating the kicker — this one page is what the
    // three "Prev Day Metrics" / "Month-to-Date" / "Year-to-Date" pages used to be. The
    // subtitle says "as of" for the same reason the bands shout: a bare date under a title
    // reads as "everything below is that day".
    const horizonTitle = horizons.map((h) => h.key).join(" · ");
    content.push(
      ...pageHeading("KEY METRICS", horizonTitle, `as of ${prettyDate(reportDate)}`, "pb-key-metrics"),
      gstNote,
    );
    for (const group of activeKpiGroups) {
      const extras = (CFG.extraKpiItems || {})[group.title] || [];
      const items = [...group.items, ...extras].filter((d) => d.key !== "driver_wallet_balance");
      // One unbreakable block per horizon (not one per group) so a band headline can never
      // be orphaned from the card row it names — the group heading rides with the first.
      horizons.forEach((h, i) => {
        content.push({
          unbreakable: true,
          stack: [
            ...(i === 0 ? [groupHeading(group)] : []),
            bandLabel(h, group.color),
            kpiGrid(items.map((d) => h.card(d, group.color))),
          ],
        });
      });
    }
  } else if (!CFG.skipKpiPages) {

    content.push(
      ...pageHeading("KEY METRICS", "Prev Day Metrics", prettyDate(reportDate), "pb-key-metrics"),
      gstNote,
    );
    // One labelled group per row of KPIs — heading above each card row. Wrap each
    // (heading + grid) so the heading never orphans at the foot of a page. Box titles
    // take their group's palette colour (overriding the per-report section colour).
    for (const group of activeKpiGroups) {
      const extras = (CFG.extraKpiItems || {})[group.title] || [];
      const items = [...group.items, ...extras].filter((d) => d.key !== "driver_wallet_balance");
      content.push({
        unbreakable: true,
        stack: [
          groupHeading(group),
          kpiGrid(items.map((d) => ({ ...resolveKpi(d), accent: group.color }))),
        ],
      });
    }
    // Product report: the previous day's top-3 features by engagement count and by average
    // time spent, as KPI cards. Dynamic (recomputed per day from the app_usage /
    // feature_time rows), unlike the static COVER_KPIS key lists.
    if (CFG.topFeatureKpis) {
      const top3 = (reportName, key) => metrics
        .filter((m) => m.reportName === reportName && m.metricKey === key)
        .sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))
        .slice(0, 3);
      const featureGroups = [
        { title: "Top Feature Engagement (Prev Day)", color: INDIGO, cards: top3("app_usage", "prev_day_count") },
        { title: "Top Feature Time Spent (Prev Day)", color: CORAL, cards: top3("feature_time", "prev_day_time") },
      ];
      for (const g of featureGroups) {
        if (!g.cards.length) continue;
        content.push({
          unbreakable: true,
          stack: [
            groupHeading(g),
            kpiGrid(g.cards.map((m) => ({ ...m, accent: g.color, subtitle: "prev day" }))),
          ],
        });
      }
    }
    // Month-to-date progress page — same grouped KPI grid as KEY METRICS, but each value
    // is summed over the current month (from reportName 'month_progress'). Only the fully
    // summable money groups are shown (the Users group is day-only and dropped here).
    // Daily-only: weekly/monthly reports have no month_progress rows, so cfg gates it off.
    if (CFG.includeMonthPage) {
      content.push(
        ...pageHeading("MONTH-TO-DATE PROGRESS", monthName, "Cumulative · to report date", "pb-month"),
      );
      for (const group of activeKpiGroups) {
        if (group.title === "Users") continue;
        content.push({
          unbreakable: true,
          stack: [
            groupHeading(group),
            kpiGrid(group.items.filter((d) => d.key !== "driver_wallet_balance").map((d) => monthCard(d, group.color))),
          ],
        });
      }
    } // end CFG.includeMonthPage

    // Year-to-date page — cumulative from 1 Jan through the report date (reportName
    // 'year_progress'), same grouped money KPIs as month-to-date.
    if (CFG.includeYearPage) {
      content.push(
        ...pageHeading("YEAR-TO-DATE", fyLabel, `Financial year from 1 April ${fyStart}`, "pb-year"),
      );
      for (const group of activeKpiGroups) {
        if (group.title === "Users") continue;
        content.push({
          unbreakable: true,
          stack: [
            groupHeading(group),
            kpiGrid(group.items.map((d) => yearCard(d, group.color))),
          ],
        });
      }
    }

  } // end compact-vs-per-page KPI layout

  // one block per report section — pre-built above (before the index) so SUB_INDEX was
  // populated; pushed into the flow here, at the sections' usual position.
  content.push(...sectionContent);


  // Closing disclaimer page — flags that the report is still under construction.
  content.push(
    {
      id: "pb-closing",
      canvas: [{ type: "rect", x: 0, y: 0, w: 60, h: 4, color: ALERT }],
      margin: [0, 180, 0, 16],
    },
    { text: "Work in Progress", fontSize: 22, bold: true, color: INK },
    {
      text: "This report is under active development.",
      fontSize: 12,
      color: INK,
      margin: [0, 16, 0, 6],
    },
    {
      text: "Numbers have not been fully validated end-to-end — treat figures as indicative, not authoritative.",
      fontSize: 11,
      color: MUTED,
      margin: [0, 0, 0, 16],
    },
    {
      text: "Further charts and sections will be added in upcoming releases.",
      fontSize: 11,
      color: MUTED,
    },
  );

  // Detail-report handoff — the Suvidha and Product reports are not WhatsApp'd; they
  // are published to Google Drive (service/drive.js). Each button opens that report's
  // <prefix>-latest.pdf DIRECTLY — a stable fileId whose content is replaced in place
  // every day, so the link never goes stale and never lands on a folder listing. Falls
  // back to the folder URL only before the -latest file's first upload (or when Drive
  // is unreachable at render time). The detail reports themselves render with
  // includeDetailHandoff:false so they don't cross-link each other.
  if (CFG.includeDetailHandoff) {
    // Button-styled link (single borderless cell, brand fill, white label) — the label
    // text carries the link, so tapping the button opens the PDF.
    const linkButton = (label, url) => ({
      table: {
        widths: ["auto"],
        body: [
          [
            {
              text: `${label}  →`,
              link: url,
              fontSize: 12,
              bold: true,
              color: "#ffffff",
              fillColor: CORAL,
              margin: [18, 9, 18, 9],
              noWrap: true,
            },
          ],
        ],
      },
      layout: "noBorders",
    });
    content.push(
      {
        canvas: [{ type: "rect", x: 0, y: 0, w: 60, h: 4, color: BRAND }],
        margin: [0, 56, 0, 16],
      },
      { text: "Need more detail?", fontSize: 18, bold: true, color: INK },
      {
        // Names only the reports that actually have a button below — the Lead Model one
        // appears once DRIVE_LEAD_FOLDER_ID is configured.
        text: `The daily ${detailLinks.lead ? "Suvidha, Product and Lead Model" : "Suvidha and Product"} reports are published to Google Drive — each button below always opens the latest report.`,
        fontSize: 11,
        color: MUTED,
        margin: [0, 12, 0, 10],
      },
      {
        columns: [
          { width: "auto", ...linkButton("Suvidha Detailed Report", detailLinks.suvidha || SUVIDHA_DRIVE_URL) },
          { width: "auto", ...linkButton("Product Detailed Report", detailLinks.product || PRODUCT_DRIVE_URL) },
        ],
        columnGap: 14,
        margin: [0, 6, 0, 0],
      },
    );
    // Lead Model sits on its own row so three buttons never overflow the page width.
    // Guarded only so a deliberately blank DRIVE_LEAD_FOLDER_ID drops the button rather
    // than shipping a dead link; the summary section still names the report in text.
    if (detailLinks.lead) {
      content.push({
        columns: [{ width: "auto", ...linkButton("Lead Model Detailed Report", detailLinks.lead) }],
        margin: [0, 14, 0, 0],
      });
    }
  }

  // --- Check for missing pageReferences ---
  const ids = new Set();
  const pageRefs = new Set();
  function traverse(node) {
    if (!node) return;
    if (node.id) ids.add(node.id);
    if (node.pageReference) pageRefs.add(node.pageReference);
    if (Array.isArray(node)) {
      node.forEach(traverse);
    } else if (typeof node === 'object') {
      for (const key of Object.keys(node)) {
        traverse(node[key]);
      }
    }
  }
  traverse(content);
  const missing = Array.from(pageRefs).filter(ref => !ids.has(ref));
  if (missing.length > 0) {
    console.warn("MISSING PAGE REFERENCE IDS IN buildDoc:", missing);
    console.warn("ALL DECLARED IDS:", Array.from(ids));
  }

  return {
    pageSize: "A4",
    pageMargins: [40, 44, 40, 48],
    // Force a page break before each section heading / 2-chart boundary (nodes tagged
    // `pb-*`), but ONLY when content already sits on the page. A static
    // `pageBreak:"before"` fires even when the node is already at the top of a fresh
    // page (when the previous section filled to the bottom edge), inserting a blank
    // orphan page. Gating on previousNodesOnPage avoids that double-break.
    pageBreakBefore: (currentNode) => {
      // Force page breaks for our marked pb- tags, plus specifically for the routes and payment sections
      if (currentNode.id === "pb-sec-routes" || currentNode.id === "pb-sec-lead_model" || currentNode.id === "pb-sec-overall_leads" || currentNode.id === "pb-sec-payment_distribution" || currentNode.id === "pb-sec-state_wise_payment_distribution" || currentNode.id === "pb-sec-guaranteed_trips" || currentNode.id === "pb-sec-club_analytics" || currentNode.id === "pb-sec-guaranteed_booking_routes" || currentNode.id === "pb-sec-challan_funnel" || currentNode.id === "pb-sec-border_tax_funnel" || currentNode.id === "pb-sec-state_tax_funnel" || currentNode.id === "pb-sec-sos_funnel" || currentNode.id === "pb-sec-support_funnel" || currentNode.id === "pb-sec-stay_funnel" || currentNode.id === "pb-sec-app_usage" || currentNode.id === "pb-sec-feature_time" || currentNode.id === "pb-sec-support_tickets") {
        return true; // Always start these huge sections on a fresh page
      }
      if (!currentNode.id || !currentNode.id.startsWith("pb-")) return false;
      const ratio = currentNode.startPosition
        ? currentNode.startPosition.verticalRatio
        : 1;
      return ratio > 0.1;
    },
    // liga:false — Roboto's fi/fl ligature glyphs embed a broken ToUnicode map in
    // pdfmake, so copied/extracted text drops a char ("significant" -> "signifcant").
    defaultStyle: {
      font: "Ubuntu",
      fontSize: 10,
      color: INK,
    },
    footer: (page, count) => ({
      columns: [
        { text: "cabswale — confidential", fontSize: 7, color: MUTED },
        {
          text: `${page} / ${count}`,
          fontSize: 7,
          color: MUTED,
          alignment: "right",
        },
      ],
      margin: [40, 0, 40, 0],
    }),
    content,
  };
}

function routesSection(metrics) {
  const customerRows = metrics
    .filter((m) => m.section === "customer_routes")
    .sort((a, b) => a.priorValue - b.priorValue);
  const driverRows = metrics
    .filter((m) => m.section === "driver_routes")
    .sort((a, b) => a.priorValue - b.priorValue);

  const headerStyle = { bold: true, fontSize: 8, color: "#FFFFFF", fillColor: "#4f46e5", margin: [0, 4, 0, 4] };
  const cellStyle = { fontSize: 8, margin: [0, 3, 0, 3] };

  const norm = (str) => {
    if (!str) return "";
    return str.toLowerCase()
      .replace(/_/g, "-")
      .replace(/→/g, "-")
      .replace(/\s+/g, "")
      .replace(/-+/g, "-");
  };

  const customerNorms = new Set(customerRows.map((r) => norm(r.metricLabel)));
  const driverNorms = new Set(driverRows.map((r) => norm(r.metricLabel)));

  const buildTable = (rows, labelCol, valLabel, pctLabel, isCustomer) => {
    const tableBody = [
      [
        { text: "#", ...headerStyle, alignment: "center" },
        { text: labelCol, ...headerStyle },
        { text: valLabel, ...headerStyle, alignment: "right" },
        { text: pctLabel, ...headerStyle, alignment: "right" },
      ]
    ];

    rows.forEach((r, i) => {
      const normRoute = norm(r.metricLabel);
      const inBoth = isCustomer ? driverNorms.has(normRoute) : customerNorms.has(normRoute);
      const fill = inBoth ? (i % 2 === 0 ? "#f9fafb" : "#ffffff") : "#fee2e2";

      tableBody.push([
        { text: String(r.priorValue), ...cellStyle, alignment: "center", fillColor: fill, color: MUTED },
        { text: r.metricLabel ? r.metricLabel.replace(/\s*→\s*/g, "-").replace(/\s*-\s*/g, "-") : "", ...cellStyle, fillColor: fill, bold: true },
        { text: fmtValue(r.value, "count"), ...cellStyle, alignment: "right", fillColor: fill },
        { text: r.pctDelta != null ? r.pctDelta.toFixed(1) + "%" : "0%", ...cellStyle, alignment: "right", fillColor: fill, color: MUTED },
      ]);
    });

    return {
      table: {
        headerRows: 1,
        widths: [15, "*", 40, 50],
        body: tableBody,
      },
      layout: "lightHorizontalLines",
    };
  };

  return {
    columns: [
      {
        width: "48%",
        stack: [
          { text: "Customer Demanded", bold: true, fontSize: 10, margin: [0, 0, 0, 5], color: INDIGO },
          buildTable(customerRows, "Customer Route (From-To)", "Trips", "% of Total", true),
        ]
      },
      { width: "4%", text: "" },
      {
        width: "48%",
        stack: [
          { text: "Driver Demanded", bold: true, fontSize: 10, margin: [0, 0, 0, 5], color: INDIGO },
          buildTable(driverRows, "Driver Route (From-To)", "Drivers", "% of Total", false),
        ]
      }
    ],
    margin: [12, 10, 0, 0]
  };
}

function paymentDistributionSection(metrics, color) {
  const mtd1m = metrics.find(m => m.section === "current_month" && m.metricKey === "1_month_plan");
  const mtd3m = metrics.find(m => m.section === "current_month" && m.metricKey === "3_month_plan");
  const mtd6m = metrics.find(m => m.section === "current_month" && m.metricKey === "6_month_plan");
  const mtdYearly = metrics.find(m => m.section === "current_month" && m.metricKey === "yearly_plan");

  const ytd1m = metrics.find(m => m.section === "financial_year" && m.metricKey === "1_month_plan");
  const ytd3m = metrics.find(m => m.section === "financial_year" && m.metricKey === "3_month_plan");
  const ytd6m = metrics.find(m => m.section === "financial_year" && m.metricKey === "6_month_plan");
  const ytdYearly = metrics.find(m => m.section === "financial_year" && m.metricKey === "yearly_plan");

  const getVal = (m) => m ? m.value : 0;

  const data = [
    { plan: "1 Month Plan (549)", mtd: getVal(mtd1m), ytd: getVal(ytd1m) },
    { plan: "3 Month Plan (749/999)", mtd: getVal(mtd3m), ytd: getVal(ytd3m) },
    { plan: "6 Month Plan (1299)", mtd: getVal(mtd6m), ytd: getVal(ytd6m) },
    { plan: "Yearly Plan (2099)", mtd: getVal(mtdYearly), ytd: getVal(ytdYearly) },
  ];

  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };

  const tableBody = [
    [
      { text: "PLANS", ...headerStyle, alignment: "left" },
      { text: "CURRENT MONTH", ...headerStyle, alignment: "right" },
      { text: "CURRENT FINANCIAL YEAR", ...headerStyle, alignment: "right" },
    ]
  ];

  data.forEach((r, i) => {
    tableBody.push([
      { text: r.plan, ...cellStyle },
      { text: num(r.mtd), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.ytd), ...cellStyle, bold: true, alignment: "right" },
    ]);
  });

  const totalMtd = data.reduce((sum, r) => sum + r.mtd, 0);
  const totalYtd = data.reduce((sum, r) => sum + r.ytd, 0);
  tableBody.push([
    { text: "Total Payments", ...cellStyle, bold: true, margin: [0, 10, 0, 0] },
    { text: num(totalMtd), ...cellStyle, bold: true, alignment: "right", margin: [0, 10, 0, 0] },
    { text: num(totalYtd), ...cellStyle, bold: true, alignment: "right", margin: [0, 10, 0, 0] },
  ]);

  return {
    stack: [
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      },
      {
        text: "*Note: This table counts the volume (number of payment transactions) for each subscription plan. It does not reflect total revenue sums.",
        fontSize: 7,
        color: MUTED,
        italics: true,
        margin: [12, 5, 0, 0]
      }
    ],
    margin: [0, 10, 0, 0]
  };
}

function stateWisePaymentDistributionSection(metrics, color) {
  const byState = {};
  metrics.forEach(m => {
    if (!byState[m.metricLabel]) {
      byState[m.metricLabel] = { state: m.metricLabel, plans: 0, suvidha: 0, booking: 0 };
    }
    if (m.metricKey === "count_plans") byState[m.metricLabel].plans = m.value;
    if (m.metricKey === "count_suvidha") byState[m.metricLabel].suvidha = m.value;
    if (m.metricKey === "count_booking") byState[m.metricLabel].booking = m.value;
  });

  const data = Object.values(byState);
  data.sort((a, b) => b.plans - a.plans);

  let finalData = data;
  if (data.length > 20) {
    const top20 = data.slice(0, 20);
    const others = data.slice(20);
    const othersRow = {
      state: "Others",
      plans: others.reduce((sum, r) => sum + r.plans, 0),
      suvidha: others.reduce((sum, r) => sum + r.suvidha, 0),
      booking: others.reduce((sum, r) => sum + r.booking, 0)
    };
    finalData = [...top20, othersRow];
  }

  // Find maximum values for each column, excluding the "Others" row
  let maxPlans = 0;
  let maxSuvidha = 0;
  let maxBooking = 0;
  finalData.forEach(r => {
    if (r.state !== "Others") {
      if (r.plans > maxPlans) maxPlans = r.plans;
      if (r.suvidha > maxSuvidha) maxSuvidha = r.suvidha;
      if (r.booking > maxBooking) maxBooking = r.booking;
    }
  });

  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };

  const tableBody = [
    [
      { text: "STATE", ...headerStyle, alignment: "left" },
      { text: "COUNT OF PLANS", ...headerStyle, alignment: "right" },
      { text: "COUNT OF SUVIDHA", ...headerStyle, alignment: "right" },
      { text: "COUNT OF BOOKING", ...headerStyle, alignment: "right" },
    ]
  ];

  finalData.forEach((r) => {
    const isPlansMax = r.plans === maxPlans && maxPlans > 0 && r.state !== "Others";
    const isSuvidhaMax = r.suvidha === maxSuvidha && maxSuvidha > 0 && r.state !== "Others";
    const isBookingMax = r.booking === maxBooking && maxBooking > 0 && r.state !== "Others";

    tableBody.push([
      { text: r.state, ...cellStyle },
      { text: num(r.plans), ...cellStyle, bold: true, alignment: "right", ...(isPlansMax ? { fillColor: "#dcfce7" } : {}) },
      { text: num(r.suvidha), ...cellStyle, bold: true, alignment: "right", ...(isSuvidhaMax ? { fillColor: "#dcfce7" } : {}) },
      { text: num(r.booking), ...cellStyle, bold: true, alignment: "right", ...(isBookingMax ? { fillColor: "#dcfce7" } : {}) },
    ]);
  });

  return {
    stack: [
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      }
    ],
    margin: [0, 10, 0, 0]
  };
}

function guaranteedBookingRoutesSection(metrics, color) {
  const byRoute = {};
  metrics.forEach(m => {
    if (!byRoute[m.metricLabel]) {
      byRoute[m.metricLabel] = { route: m.metricLabel, prev: 0, week: 0, month: 0, rank: m.priorValue };
    }
    if (m.metricKey === "prev_day_count") byRoute[m.metricLabel].prev = m.value;
    if (m.metricKey === "this_week_count") byRoute[m.metricLabel].week = m.value;
    if (m.metricKey === "this_month_count") byRoute[m.metricLabel].month = m.value;
  });

  const data = Object.values(byRoute);
  data.sort((a, b) => a.rank - b.rank); // Sort by original rank (which is this_month_count DESC)

  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };

  const tableBody = [
    [
      { text: "ROUTE", ...headerStyle, alignment: "left" },
      { text: "PREV DAY COUNT", ...headerStyle, alignment: "right" },
      { text: "THIS WEEK", ...headerStyle, alignment: "right" },
      { text: "THIS MONTH", ...headerStyle, alignment: "right" },
    ]
  ];

  data.forEach((r) => {
    tableBody.push([
      { text: r.route, ...cellStyle },
      { text: num(r.prev), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.week), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.month), ...cellStyle, bold: true, alignment: "right" },
    ]);
  });

  return {
    stack: [
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      }
    ],
    margin: [0, 10, 0, 0]
  };
}

// Challan Drop-off Funnel — ONE continuous funnel: the app steps and the payment stages on a
// single shared scale, so the collapse from feature-open to paid challan is visible in the bar
// widths rather than split across two charts.
//
// The measurement unit changes partway down (distinct drivers -> sub-challans; see
// reports/challan-funnel.js for why it must), so every bar carries its unit word, and the step
// where it changes prints no retention percentage — challans over drivers is not a ratio.
//
// Because the payment stages are ~3% of the opening step, their bars are only a few points
// wide on the shared scale. That is the finding, not a defect: the count is printed beside the
// bar whenever the bar is too narrow to hold it.
//
// Reads reporting.ReportMetrics rows written by reports/challan-funnel.js: metricLabel is the
// step name, priorValue its position in the funnel, insightText its caption, and unit the row
// kind — 'drivers' / 'challans' (a bar, unit word as shown) or 'leak' (terminal outcome,
// red callout).
//
// Per-funnel prose, keyed by section name. Presence in this map is also what marks a section
// as a funnel section in the render loop, so a new funnel needs an entry here.
const FUNNEL_COPY = {
  challan_funnel: {
    intro: "One funnel, opening the feature through to a paid challan. All bars share the " +
      "same scale, so the payment stages are genuinely this small next to the app steps.",
    footnote: "The unit changes at the payment steps: a driver can have one challan completed " +
      "and another refunded, so payment is counted per sub-challan, not per driver — " +
      "those steps are not a percentage of the driver steps above them. Payment stages are " +
      "cumulative: the lifecycle is sequential (payment initiated, pending, processing, " +
      "then completed / cancelled / expired / refunded), so a challan counts at every " +
      "stage it has passed through — the completed ones are counted in processing too. " +
      "Three app screens were added on 11 August 2026 and had never fired before that date, " +
      "so they read zero or near-zero until the new build reaches drivers: the settlement " +
      "amount status screen (a bar), the error window (red) and the support contact (amber). " +
      "The last two are not stages anyone passes through — they are ways out of the flow — so " +
      "they are drawn as callouts with no bar and no retention percentage.",
  },
  border_tax_funnel: {
    intro: "One funnel, opening the module through to a completed border tax request, now " +
      "instrumented step by step through the payment flow. Every row counts distinct drivers, " +
      "so each percentage is a true share of the step it names. Red rows are failures and " +
      "amber rows are ways out of the flow — neither is a stage everyone passes through, so " +
      "neither gets a bar.",
    footnote: "⚠ TWELVE NEW SCREENS WENT LIVE ON 11 AUGUST 2026 and had fired no events at all " +
      "before that date — the membership gate, the wallet top-up prompt, the Rahi-app " +
      "instructions, the waiting and screenshot steps, and every failure and support row. They " +
      "read zero or near-zero until the new build reaches drivers, so read the shape, not the " +
      "rate, for the rest of this month; the steps are wired now, so the funnel fills in on " +
      "its own as the events land. The membership gate and the wallet prompt are CONDITIONAL — " +
      "a member with a funded wallet never sees either — so each is shown as a share of module " +
      "opens rather than of the row above it, and the gap below them is not called a drop-off. " +
      "\"Payment screen reached\" compares back to module opens for the same reason. Scope is " +
      "the borderTaxNew module only — the legacy borderTax screen is a different flow and is " +
      "excluded, as are the older border_tax_pay_tapped and UPI/wallet events, which fire from " +
      "both modules and so belong cleanly to neither. SuvidhaBorderTax has no status field, " +
      "only a completion timestamp, so there is no request lifecycle to chart. About a tenth " +
      "of requesters have no module screen-view in the window (deep link or legacy module), so " +
      "the chain is not a strict subset.",
  },
  sos_funnel: {
    intro: "The full alert — a driver starting an SOS, through to a nearby driver calling them. " +
      "The first three steps are the DRIVER IN DISTRESS; the rest are the HELPERS one alert " +
      "reaches, which is why the funnel grows rather than shrinks at that point.",
    footnote: "\"SOS started\" is DERIVED and is a LOWER BOUND: the app fires no sos_triggered " +
      "event, so it is reconstructed as the drivers who either cancelled a countdown or later " +
      "confirmed they were safe — the only two ways a started countdown can end. Any alert " +
      "that fired but where the driver never tapped \"I'm safe\" is missing from it. Adding a " +
      "real sos_triggered event is the single most useful change to this module. Cancelled and " +
      "continued are two outcomes of the same step, not a chain, so each is shown as a share " +
      "of \"SOS started\" rather than of the line above it; accepted and declined work the same " +
      "way off \"help request answered\". No percentage is drawn where the population changes " +
      "from the driver in distress to the helpers — one alert notifies many nearby drivers, so " +
      "that ratio is fan-out, not conversion. production.sos is not used: it stopped syncing " +
      "after May 2026, and screen-count events are the source here regardless.",
  },
  stay_funnel: {
    intro: "One funnel, opening the stays module through to a confirmed booking, then on to " +
      "the owner side that lists and pays for a room. Every step counts distinct drivers, so " +
      "each percentage is a true share of the step it names.",
    footnote: "⚠ THE BOOKING STEPS WENT LIVE ON 11 AUGUST 2026 and had fired no events before " +
      "that date — details viewed, viewed on a map, Book Now, and booking confirmed all read " +
      "zero until the new build reaches drivers. They are the module's real demand-side " +
      "funnel and were the piece that never existed before. The entry step is the UNION of " +
      "the old and new opening screens, so the top of the funnel stays continuous across the " +
      "instrumentation change instead of collapsing to zero. Viewing on a map is an optional " +
      "side action off the details screen, not a stage on the way to booking, so it is shown " +
      "as a share of details-viewed and the gap below it is not called a drop-off; Book Now " +
      "is measured against the same step. ⚠ THE OLD SUPPLY-SIDE EVENTS BARELY FIRE: since " +
      "March 2026 this module has logged about 12,000 drivers opening it and roughly 25 " +
      "action events in total, with home_stays_listing_updated and " +
      "home_stays_upi_payment_tapped never firing at all and the wallet-payment event firing " +
      "exactly once, on 29 April. That is missing instrumentation, not driver behaviour, so " +
      "those rows should not be read as conversion. The module has two different journeys (a " +
      "driver seeking a room browses and books; an owner lists one and pays), so the " +
      "supply-side block opens by unioning both sides and is measured against module opens " +
      "rather than against the booking step above it. The payment total is the count of " +
      "DISTINCT drivers who tapped either method, so it is a union rather than wallet plus " +
      "UPI added together — a driver who tried both counts once in the total but appears in " +
      "both method rows, and each method is shown as a share of that total. There is no " +
      "home-stays table in BigQuery, so app events are the only available source.",
  },
  support_funnel: {
    intro: "One funnel, opening the support screen through to a resolved ticket. Every step " +
      "counts distinct drivers, so each percentage is a true share of the step above.",
    footnote: "Ticket status is the LATEST state of each ticket, not any state it passed " +
      "through: the table is a per-update snapshot (~170k rows for ~8.4k tickets a month), so " +
      "each ticket is reduced to its most recent row before counting. Scope is the support " +
      "screen only — support is also reachable from the Raahi assistant chip, profile " +
      "completion and the membership screen, which are entry taps inside other modules with " +
      "different intent. A consequence is that \"ticket raised\" is not a subset of the step " +
      "above it: about a third of the drivers who raise a ticket never opened this screen. " +
      "The app is documented as firing support_query_submitted on successful submit, but that " +
      "event lands zero rows — the ticket table is used instead, which is the better source " +
      "since it carries status.",
  },
  state_tax_funnel: {
    intro: "One funnel, opening the module through to a completed state tax request. Every " +
      "step counts distinct drivers, so each percentage is a true share of the step above.",
    footnote: "\"Payment method tapped\" merges the UPI and wallet taps — the app fires one or " +
      "the other at the same call site, so they are a single decision point, and it records " +
      "intent to pay, not payment success. The State Tax Check service is a separate product " +
      "and is not a stage of this flow, so it is excluded. There is a measurement gap between " +
      "tapping a payment method and the request appearing: the app is meant to fire " +
      "state_tax_request_submitted when the submit sheet is confirmed, but that event is not " +
      "reaching the analytics table, so the step cannot be charted. SuvidhaStateTax has no " +
      "status field, only a completion timestamp. Two support rows were added on 11 August " +
      "2026 and had never fired before that date, so they read zero until the new build " +
      "reaches drivers: tapping Rahi Support, and a support request actually being generated " +
      "out of this flow. Support is reachable from anywhere in the journey, so they are not " +
      "slotted between stages — they hang at the bottom as amber callouts alongside the " +
      "cancel / refund row.",
  },
};

// Shared by every drop-off funnel (challan, border tax, state tax). `opts.intro` and
// `opts.footnote` carry the per-funnel prose; everything else is driven by the rows. The
// still-in-flight callout only fires for a funnel with a challan-style cumulative lifecycle
// (3+ same-unit payment bars plus a leak) and is inert for the single-stage request funnels.
//
// Three row kinds:
//   <unit word>  a funnel bar, counted in that unit ('drivers', 'challans', 'helpers')
//   'leak'       a FAILURE the driver hit — red callout, no bar
//   'exit'       a DIVERSION out of the flow that is not a failure (contacted support, an auto
//                request was raised) — amber callout, no bar
// Callouts are drawn INLINE, in rank order, immediately under the bar they branch off — a
// funnel can carry as many as it has instrumented, which is what makes per-step error
// monitoring possible. (Before 2026-08-11 only one leak was drawn, always at the bottom;
// the old funnels put their single leak last, so they render unchanged.)
function funnelSection(metrics, color, opts) {
  const accent = color || INDIGO;
  const { intro, footnote } = opts || {};

  // `bridge` ("Drivers who paid") was dropped from the funnel on 2026-08-03, but rows for
  // dates rolled up before then are still in ReportMetrics — skip them so re-rendering an
  // older date does not resurrect the step as a bar.
  const byStep = {};
  metrics.filter((m) => m.section === "funnel" && m.unit !== "bridge").forEach((m) => {
    const s = (byStep[m.metricLabel] ||= {
      label: m.metricLabel, note: m.insightText, rank: m.priorValue, kind: m.unit,
      prev: 0, week: 0, month: 0,
    });
    if (m.metricKey === "prev_day_drivers") s.prev = m.value;
    if (m.metricKey === "this_week_drivers") s.week = m.value;
    if (m.metricKey === "this_month_drivers") s.month = m.value;
    // Optional: which rank this step's retention is a share OF. Emitted only by funnels whose
    // steps are not a simple chain — e.g. two SIBLING outcomes of the same parent (cancelled
    // vs continued), where "% of previous step" would divide one sibling by the other. Absent
    // on every other funnel, which falls back to the preceding bar.
    if (m.metricKey === "compare_rank") s.compareRank = m.value;
    // Optional: suppress the red drop-off callout under this bar. Emitted for CONDITIONAL
    // steps — a screen only some drivers are ever shown (the membership gate, the wallet
    // top-up prompt). The gap below such a step is not a loss, so naming it a drop-off would
    // invent one.
    if (m.metricKey === "no_dropoff") s.noDropoff = true;
  });

  const steps = Object.values(byStep).sort((a, b) => a.rank - b.rank);
  if (!steps.length) return { text: "" };

  const isCallout = (s) => s.kind === "leak" || s.kind === "exit";
  const bars = steps.filter((s) => !isCallout(s));

  const TRACK = 290;    // pt available to the widest bar
  const MIN_BAR = 7;    // a sliver, so a tiny stage stays proportional instead of being padded
  const INSIDE_MIN = 46; // below this the count is printed beside the bar, not inside it
  const LABEL_W = 190;
  // Scale anchor = the WIDEST bar, not rank 1. For a simple funnel those are the same bar. They
  // differ when a funnel legitimately grows partway down — the SOS funnel crosses from the
  // driver in distress to the many nearby helpers one alert notifies — and anchoring on rank 1
  // there would compute bar widths above the track and overflow the page.
  const top = bars.length ? Math.max(...bars.map((b) => Number(b.month) || 0)) : 0;

  // Bars walk from the section accent toward a lighter tint so the eye follows the funnel down.
  const FILLS = [accent, "#5B4FB8", "#6355C4", "#6D5FBF", "#7C6FCA", "#8B7FD1",
    "#9A8FD8", "#A99FDF", "#B8AFE6"];

  // A callout, drawn at the indent of the bar track so it reads as hanging off the step above.
  const calloutRow = (text, kind, topMargin) => ({
    columns: [
      { width: LABEL_W, text: "" },
      {
        width: "auto",
        table: {
          widths: ["auto"],
          body: [[{
            text,
            fontSize: 7.5, bold: true,
            color: kind === "exit" ? "#92400e" : "#b91c1c",
            fillColor: kind === "exit" ? "#fef3c7" : "#fee2e2",
            margin: [8, 4, 8, 4],
          }]],
        },
        layout: "noBorders",
      },
    ],
    columnGap: 8,
    margin: [0, topMargin, 0, 6],
  });

  const rows = [];
  let prevBar = null;
  let barIdx = -1;

  // One pass over the ranked list so failure / diversion callouts land at the point in the
  // journey they actually branch off, rather than all being swept to the bottom.
  steps.forEach((s) => {
    if (isCallout(s)) {
      // A callout has no unit word of its own — it is counted in whatever the last bar above
      // it is counted in (sub-challans below the challan payment seam, drivers elsewhere).
      const unit = prevBar ? prevBar.kind : "";
      rows.push(calloutRow(
        `${s.label}: ${num(s.month)}${unit ? " " + unit : ""}` +
          (s.note ? `  ·  ${s.note}` : ""),
        s.kind,
        -2
      ));
      return;
    }
    const i = (barIdx += 1);
    // Retention. Only meaningful between two steps sharing a unit — across the
    // drivers -> challans seam the ratio would divide challans by drivers, so it is
    // suppressed and the unit change is stated instead. A step carrying `compareRank` is a
    // share of THAT step rather than the preceding one (sibling outcomes of one parent), and
    // the denominator is named so the percentage cannot be misread.
    let base = s.compareRank
      ? bars.find((b) => Number(b.rank) === Number(s.compareRank)) || prevBar
      : prevBar;
    // Dark-baseline fallback. A newly instrumented step reads 0 until the app build carrying it
    // reaches drivers, and dividing by that 0 would blank out the percentage of every step
    // BELOW it too — a live step reporting nothing because a dark one sits above it. So when
    // the chosen baseline has not fired at all, walk up to the nearest bar in the SAME unit
    // that has, and name it. Same-unit only, so this never steps over a unit seam. As the new
    // events start landing the fallback stops firing on its own.
    if (base && !base.month) {
      const lit = bars.filter((b) => Number(b.rank) < Number(s.rank) &&
        b.kind === s.kind && Number(b.month) > 0);
      if (lit.length) base = lit[lit.length - 1];
    }
    let retention = null;
    let retentionNote = "entry — 100%";
    if (base) {
      if (base.kind !== s.kind) {
        retentionNote = `unit changes to ${s.kind} — not comparable to the step above`;
      } else if (base.month) {
        retention = (s.month / base.month) * 100;
        retentionNote =
          (retention < 10 ? retention.toFixed(1) : String(Math.round(retention))) +
          (base === prevBar ? "% of previous step" : `% of "${base.label}"`);
      } else {
        retentionNote = "";
      }
    }

    const barW = top > 0 ? Math.max(MIN_BAR, Math.round((s.month / top) * TRACK)) : MIN_BAR;
    const inside = barW >= INSIDE_MIN;
    const countText = [
      { text: num(s.month), bold: true, fontSize: 11 },
      { text: " " + s.kind, fontSize: 7 },
    ];

    const barCell = {
      table: {
        widths: [barW],
        body: [[{
          text: inside ? countText : "",
          color: "#FFFFFF", alignment: "left",
          margin: inside ? [10, 6, 10, 6] : [0, 9, 0, 9],
          fillColor: FILLS[Math.min(i, FILLS.length - 1)],
        }]],
      },
      layout: "noBorders",
      width: "auto",
    };

    const right = inside
      ? [barCell]
      : [barCell, {
          width: "auto",
          text: countText.map((t) => ({ ...t, color: INK })),
          margin: [6, 5, 0, 0],
        }];

    rows.push({
      columns: [
        {
          width: LABEL_W,
          stack: [
            { text: s.label, fontSize: 10, bold: true, color: INK },
            { text: s.note || "", fontSize: 7, color: MUTED, margin: [0, 1, 0, 0] },
            { text: retentionNote, fontSize: 7, bold: true, color: accent, margin: [0, 1, 0, 0] },
          ],
        },
        ...right,
        { width: "*", text: "" },
      ],
      columnGap: 0,
      margin: [0, 0, 0, 6],
    });

    // Drop-off callout — drivers only. Across the seam the "(N drivers)" in the retention note
    // carries the loss instead. On the payment stages a fall between steps is NOT a drop-off:
    // the stages are cumulative, so a challan missing from the next one is either still queued
    // or ended in the leak row — both are accounted for by the two callouts below.
    // A step with an explicit `compareRank` is measured against its parent, so the loss is
    // relative to that parent too — never to whichever sibling happens to sit above it.
    // `noDropoff` suppresses it entirely for a CONDITIONAL screen — one only some drivers are
    // ever shown — where the gap below the step is not a loss at all.
    // A step still reading 0 is also skipped: while a new screen is rolling out that would
    // print "everyone left here", which is an instrumentation gap, not a drop-off. The bar,
    // the 0% retention line and the table row already say the step is empty.
    const lost = base && !s.noDropoff && s.month > 0 && base.kind === s.kind && s.kind === "drivers"
      ? base.month - s.month : 0;
    if (lost > 0) {
      rows.push(calloutRow(
        `Drop-off — ${num(lost)} ${s.kind} left after "${base.label.toLowerCase()}"`,
        "leak",
        -2
      ));
    }

    prevBar = s;
  });

  // Still-in-flight callout. The payment stages are cumulative reached-counts, so the current
  // occupancy of each stage is the difference between consecutive ones — that is where the
  // challans missing from "Completed" actually are, and it is not a loss.
  // The relevant leak is the one BELOW the last challans bar — the challan funnel also carries
  // driver-unit leaks (the app error window) higher up, and those must not enter this sum.
  const challanBars = bars.filter((s) => s.kind === "challans");
  const payLeak = challanBars.length
    ? steps.find((s) => s.kind === "leak" &&
        Number(s.rank) > Number(challanBars[challanBars.length - 1].rank))
    : null;
  if (challanBars.length >= 3 && payLeak) {
    const [initiated, pending, processing] = challanBars;
    const completed = challanBars[challanBars.length - 1];
    const awaiting = pending.month - processing.month;
    const inProcessing = processing.month - completed.month - payLeak.month;
    const inFlight = initiated.month - completed.month - payLeak.month;
    if (inFlight > 0) {
      rows.push(calloutRow(
        `Still in progress — ${num(inFlight)} challans ` +
          `(${num(Math.max(awaiting, 0))} awaiting processing, ` +
          `${num(Math.max(inProcessing, 0))} processing)`,
        "exit",
        -2
      ));
    }
  }

  // Three-window counts for every step, including the callouts.
  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };
  const tableBody = [[
    { text: "STEP", ...headerStyle, alignment: "left" },
    { text: "UNIT", ...headerStyle, alignment: "left" },
    { text: "PREV DAY", ...headerStyle, alignment: "right" },
    { text: "THIS WEEK", ...headerStyle, alignment: "right" },
    { text: "THIS MONTH", ...headerStyle, alignment: "right" },
  ]];
  // A leak / exit row has no unit word of its own — it is counted in whatever the last bar
  // ABOVE IT is counted in (sub-challans below the challan payment seam, drivers elsewhere).
  const unitAtRank = (rank) => {
    let u = "";
    bars.forEach((b) => { if (Number(b.rank) < Number(rank)) u = b.kind; });
    return u;
  };
  steps.forEach((s) => {
    tableBody.push([
      { text: s.label, ...cellStyle },
      {
        text: isCallout(s) ? unitAtRank(s.rank) : s.kind,
        ...cellStyle, fontSize: 8, color: MUTED,
      },
      { text: num(s.prev), ...cellStyle, bold: true, alignment: "right" },
      { text: num(s.week), ...cellStyle, bold: true, alignment: "right" },
      { text: num(s.month), ...cellStyle, bold: true, alignment: "right" },
    ]);
  });

  return {
    stack: [
      { text: intro || "", fontSize: 8, color: MUTED, margin: [12, 0, 0, 10] },
      { stack: rows, margin: [12, 0, 0, 4] },
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto", "auto", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => accent,
          paddingLeft: (i) => (i === 0 ? 0 : 12),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 6, 0, 3],
      },
      { text: footnote || "", fontSize: 7, color: MUTED, italics: true, margin: [12, 8, 0, 0] },
    ],
    margin: [0, 10, 0, 0],
  };
}

// Lead Model Analytics — the wasted-trip recovery engine (reports/lead-model.js).
// Custom section: headline stat cards, the recovery funnel (funnelSection reuse — same
// SVG-band style as every other funnel), daily trend charts in the section accent,
// buyer/corridor tables and the refund watch. All rows come from ReportMetrics /
// ReportTimeseries under reportName 'lead_model'.
const LEAD_FLOW_COPY = {
  intro: "Where a month's trips actually end up. Every trip a customer creates either gets " +
    "CALLED (a number is exchanged — the existing model earns there and the flow ends) or is " +
    "WASTED. Wasted trips are what the lead panel recovers: they are priced, listed, and a " +
    "driver buying one unlocks the customer's real number. Band widths are proportional to " +
    "the month's trip count.",
  footnote: "The diagram above draws the PREVIOUS DAY; the table's week and month columns carry " +
    "the wider windows, and its SHARE column is quoted on the previous day too so the two can " +
    "never disagree. Every stage counts trips by their CREATION day, so each is a true subset " +
    "of its parent — a lead created Monday and sold Wednesday sits in Monday's cohort at every " +
    "stage. That also means \"Sold\" here can differ from the Leads Sold chart further down, " +
    "which counts by the day the lead was bought. A lead counts as EXPIRED once the customer's " +
    "travel date has passed with no buyer — not when its price validity lapsed — so Sold, " +
    "Expired and Still sellable add up to Converted exactly, and \"Still open\" on the diagram " +
    "is the table's Still sellable row. Priced & listed and Not yet priced are a separate cut " +
    "of those same leads (do they carry a price yet), not another outcome. Any band is at least " +
    "2.6pt wide so a stage of a handful of trips stays visible next to one of thousands: read " +
    "the printed counts, not the pixel widths. A band too thin to hold its own label is named " +
    "by a leader line in its own colour, pointing from the label back to the band it counts. " +
    "The lead panel opened on 2026-08-05; earlier days are legitimately all zero.",
};

// Group the section's 'flow' rows — metricKey `flow_<stage>_<prev|week|month>`, with the
// parent stage carried in `unit` as 'trips|<parent>' — into one record per stage.
function leadFlowStages(metrics) {
  const out = {};
  metrics.filter((m) => m.section === "flow").forEach((m) => {
    const parsed = /^flow_([a-z]+)_(prev|week|month)$/.exec(m.metricKey || "");
    if (!parsed) return;
    const [, stage, window] = parsed;
    const g = (out[stage] ||= {
      key: stage, label: m.metricLabel, note: m.insightText, rank: Number(m.priorValue) || 0,
      parent: String(m.unit || "").split("|")[1] || null,
      prev: 0, week: 0, month: 0,
    });
    g[window] = Number(m.value) || 0;
  });
  return out;
}

// Lead Model SUMMARY — the one-page form the business report carries since 2026-08-11, when
// the lead model was split into a report of its own (the same split Suvidha and Product got).
// The full five-block section moved to the Lead Model Report; what stays here is the least a
// reader needs to know whether the recovery engine is working:
//
//   · four KPI cards — deposit collected, recovery %, float held, lead sales revenue
//   · the recovery funnel diagram for the previous day (the one visual that explains the model)
//   · a one-line verdict in words, so the page reads without decoding the diagram
//   · a pointer to the detail report
//
// Deliberately NOT here: the 9-stage funnel table, revenue / deposit trend charts, driver
// adoption and the top-buyer table, marketplace health, and the refund watch. Those are five
// pages of operating detail for the people running the lead panel — they live in the Lead
// Model Report, which renders the SAME leadModelSection() below (LEAD_CFG sets
// `leadModelFull`), so summary and detail can never disagree about a number.
function leadModelSummarySection(metrics, sec, detailUrl) {
  const accent = (sec && sec.color) || INDIGO;
  const byKey = {};
  metrics.filter((m) => m.section === "headline" || m.section === "breakdown")
    .forEach((m) => { byKey[m.metricKey] = m; });

  const fmtPct = (v) => (v == null ? "—" : `${(Math.round(Number(v) * 10) / 10)}%`);
  const fmtInr = (v) => (v == null ? "—" : "₹" + num(v));

  const statCard = (m, valueText, subText, subColor) => ({
    width: "*",
    stack: [
      { text: (m ? m.metricLabel : "").toUpperCase(), fontSize: 7, bold: true, color: accent, characterSpacing: 0.3 },
      { text: valueText, fontSize: 16, bold: true, color: INK, margin: [0, 2, 0, 1] },
      { text: subText || "", fontSize: 7, color: subColor || MUTED },
    ],
  });
  const deltaSub = (m) => {
    if (!m || m.pctDelta == null) return { text: "— ", color: MUTED };
    const d = deltaText(m.pctDelta);
    return { text: d.text, color: d.color };
  };

  // Card order is the order the numbers were asked for: the day's deposit intake first (the
  // flow that actually sums), then the verdict, then the level being held, then lead sales.
  const mCollected = byKey.lead_deposit_collected, mRec = byKey.lead_recovery_pct,
    mFloat = byKey.lead_deposit_float, mDep = byKey.lead_active_depositors,
    mRev = byKey.lead_revenue;
  const cards = {
    columns: [
      statCard(mCollected, fmtInr(mCollected && mCollected.value),
        deltaSub(mCollected).text, deltaSub(mCollected).color),
      statCard(mRec, fmtPct(mRec && mRec.value), deltaSub(mRec).text, deltaSub(mRec).color),
      statCard(mFloat, fmtInr(mFloat && mFloat.value),
        `${mDep ? num(mDep.value) : "0"} active depositor(s) × ₹5,000`, MUTED),
      statCard(mRev, fmtInr(mRev && mRev.value), deltaSub(mRev).text, deltaSub(mRev).color),
    ],
    columnGap: 14,
    margin: [12, 2, 0, 12],
  };

  // The previous day's flow, same diagram and same numbers as the detail report's block 1.
  const flow = leadFlowStages(metrics);
  const st = (k) => (flow[k] || { prev: 0 }).prev || 0;
  const created = st("created"), wasted = st("wasted"), converted = st("converted"),
    sold = st("sold"), expired = st("expired");

  // The verdict in words. Percentages are quoted against the stage each number branches from,
  // matching the diagram, so the sentence and the picture can never disagree.
  const share = (a, b) => (b > 0 ? ((a / b) * 100 < 10
    ? ((a / b) * 100).toFixed(1) : String(Math.round((a / b) * 100))) + "%" : "—");
  const verdict = created > 0
    ? `${num(created)} trips created on the day. ${num(wasted)} went uncalled ` +
      `(${share(wasted, created)}), of which ${num(converted)} entered the lead panel ` +
      `(${share(converted, wasted)}). ${num(sold)} sold (${share(sold, converted)} of the panel) ` +
      `and ${num(expired)} expired unsold.`
    : "No trips were created on this day.";

  return {
    stack: [
      {
        text: "A summary. The recovery funnel in full, revenue and deposit trends, driver " +
          "adoption, marketplace health and the refund watch are in the Lead Model Report.",
        fontSize: 8, color: MUTED, margin: [12, 0, 0, 10],
      },
      cards,
      {
        unbreakable: true,
        stack: [
          { text: "Recovery Funnel — where the previous day's trips ended up", fontSize: 11, bold: true, color: INK, margin: [12, 4, 0, 4] },
          {
            svg: recoveryFlowChart({ created, called: st("called"), wasted, converted, sold, expired },
              { width: 515, height: 250 }),
            width: 515,
            margin: [12, 2, 0, 0],
          },
        ],
      },
      { text: verdict, fontSize: 8.5, color: INK, margin: [12, 8, 0, 0] },
      {
        text: [
          { text: "Full detail: ", fontSize: 8, color: MUTED },
          detailUrl
            ? { text: "Lead Model Report  →", fontSize: 8, bold: true, color: accent, link: detailUrl }
            : { text: "Lead Model Report", fontSize: 8, bold: true, color: accent },
        ],
        margin: [12, 6, 0, 0],
      },
      {
        text: "Every stage counts trips by their CREATION day, so each is a true subset of its " +
          "parent — a lead created Monday and sold Wednesday sits in Monday's cohort at every " +
          "stage. A lead counts as expired once the customer's travel date has passed with no " +
          "buyer, not when its price validity lapsed. The lead panel opened on 2026-08-05; " +
          "earlier days are legitimately all zero.",
        fontSize: 7, color: MUTED, italics: true, margin: [12, 8, 0, 0],
      },
    ],
    margin: [0, 10, 0, 0],
  };
}

// --- Overall Leads Sold -------------------------------------------------------------------
// The PAYMENT-DAY view of lead sales, deliberately independent of the recovery funnel above.
// The funnel counts a trip-CREATION cohort ("of the trips created on the 20th, how many sold"),
// so a lead listed on the 5th and bought today never appears in today's funnel row. This
// section answers the other question — how many leads were actually bought today, this week,
// this month — by bucketing successful LeadPayments on the day the driver paid.
// Series `leads_sold_total`, emitted at all three grains by reports/lead-model.js and its
// weekly/monthly siblings.
function overallLeadsSection(metrics, seriesRows, sec) {
  const accent = sec.color || BRAND;
  const KEY = "leads_sold_total";
  const dPts = seriesRows
    .filter((s) => s.seriesKey === KEY && (s.kind == null || s.kind === "actual"))
    .map((s) => ({ pointDate: s.pointDate, value: Number(s.value) || 0 }))
    .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
  const wPts = (CFG._wk && CFG._wk[KEY]) || [];
  const mPts = (CFG._mo && CFG._mo[KEY]) || [];
  if (!dPts.length && !wPts.length && !mPts.length) return null;

  const prev = metrics.find((m) => m.metricKey === KEY);
  const sum = (pts) => pts.reduce((a, b) => a + (Number(b.value) || 0), 0);
  // This section renders its numbers in plain BLACK, not the brand ink or the grain colour:
  // the coral daily line read as an alert to the people using the page. Line colours below
  // follow suit for the daily chart; weekly/monthly keep their grain hues.
  const NUMBER_COLOR = "#000000";
  const grainLab = (t) => ({ text: t, fontSize: 7.5, bold: true, color: NUMBER_COLOR, characterSpacing: 0.3, margin: [0, 0, 0, 1] });
  const draw = (pts, w, h, color, fmt) => miniTrendChart(pts, {
    width: w, height: h, color, labelColor: NUMBER_COLOR, xLabelFormatter: fmt,
    denseX: fmt === formatMonthLabel,
    ...(w < 300 ? { gridRight: 20, gridLeft: 2, gridTop: 14, gridBottom: 16 } : {}),
  });

  // KPI strip: the day, then what the 7-point windows add up to.
  const kpi = (label, value) => ({
    width: "*",
    stack: [
      { text: label, fontSize: 7.5, bold: true, color: MUTED, characterSpacing: 0.3 },
      { text: fmtValue(value, "count"), fontSize: 17, bold: true, color: NUMBER_COLOR, margin: [0, 1, 0, 0] },
    ],
  });

  const out = [
    {
      text: "Leads bought, counted on the day the driver paid — not the day the trip was created.",
      fontSize: 8, color: MUTED, italics: true, margin: [12, 0, 0, 6],
    },
    {
      columns: [
        kpi("PREV DAY", prev ? Number(prev.value) || 0 : 0),
        kpi("LAST 7 DAYS", sum(dPts)),
        kpi("LAST 7 WEEKS", sum(wPts)),
        kpi("LAST 7 MONTHS", sum(mPts)),
      ],
      columnGap: 10, margin: [12, 0, 0, 8],
    },
  ];

  if (wPts.length || mPts.length) {
    out.push({
      stack: [
        grainLab("WEEKLY · last 7 weeks"),
        { svg: draw(wPts, 515, 135, GRAIN_WEEKLY, formatWeekLabel), width: 515 },
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: "#000" }], margin: [0, 4, 0, 4] },
        {
          columns: [
            { width: 247, stack: [grainLab("DAILY · last 7 days"), { svg: draw(dPts, 247, 120, NUMBER_COLOR, CFG.xLabelFormatter), width: 247 }] },
            { width: 1, canvas: [{ type: "line", x1: 0, y1: 0, x2: 0, y2: 133, lineWidth: 1, lineColor: "#000" }] },
            { width: 247, stack: [grainLab("MONTHLY · last 7 months"), { svg: draw(mPts, 247, 120, GRAIN_MONTHLY, formatMonthLabel), width: 247 }] },
          ],
          columnGap: 9,
        },
      ],
      margin: [12, 2, 0, 0], unbreakable: true,
    });
  } else {
    // Plain daily report — no horizon rollups in scope, so one full-width daily chart.
    out.push({
      stack: [grainLab("DAILY · last 7 days"), { svg: draw(dPts, 515, 150, NUMBER_COLOR, CFG.xLabelFormatter), width: 515 }],
      margin: [12, 2, 0, 0], unbreakable: true,
    });
  }
  return { stack: out };
}

function leadModelSection(metrics, seriesRows, sec) {
  const accent = (sec && sec.color) || INDIGO;
  const secName = (sec && sec.name) || "lead_model";
  const secTitle = ((CFG.sectionTitle || {})[secName] || {}).title || (sec && sec.title) || "Lead Model Analytics";
  const byKey = {};
  metrics.filter((m) => m.section === "headline" || m.section === "breakdown")
    .forEach((m) => { byKey[m.metricKey] = m; });

  const fmtPct = (v) => (v == null ? "—" : `${(Math.round(Number(v) * 10) / 10)}%`);
  const fmtInr = (v) => (v == null ? "—" : "₹" + num(v));

  // A stat card matching the standard headline style: label / big value / sub-line.
  const statCard = (m, valueText, subText, subColor) => ({
    width: "*",
    stack: [
      { text: (m ? m.metricLabel : "").toUpperCase(), fontSize: 7.5, bold: true, color: accent, characterSpacing: 0.4 },
      { text: valueText, fontSize: 18, bold: true, color: INK, margin: [0, 2, 0, 1] },
      { text: subText || "", fontSize: 7.5, color: subColor || MUTED },
    ],
  });
  const deltaSub = (m) => {
    if (!m || m.pctDelta == null) return { text: "— ", color: MUTED };
    const d = deltaText(m.pctDelta);
    return { text: d.text, color: d.color };
  };
  const statRow = (cards) => ({ columns: cards, columnGap: 18, margin: [12, 2, 0, 10] });

  // Sub-section header in the same shape every other merged-report section uses: accent bar,
  // bold label, then "SECTION · what this block is". It registers itself in SUB_INDEX so the
  // report's index lists it as an indented row with a live page number — the anchor id has to
  // sit on the leaf TEXT node, because pdfmake only records layout positions (which
  // pageReference needs) for laid-out leaves, not for wrappers.
  const subHead = (label, desc) => {
    const id = `ref-sub-${secName}-${SUB_INDEX.length}`;
    SUB_INDEX.push({ section: secName, label, id });
    return {
      columns: [
        { width: 5, canvas: [{ type: "rect", x: 0, y: 3, w: 5, h: 22, color: accent }] },
        {
          width: "*", margin: [9, 0, 0, 0], stack: [
            { id, text: label, fontSize: 12.5, bold: true, color: INK },
            {
              text: [
                { text: secTitle.toUpperCase(), color: accent, bold: true },
                { text: desc ? "   " + desc : "", color: MUTED },
              ],
              fontSize: 7.5, margin: [0, 1, 0, 0],
            },
          ],
        },
      ],
      margin: [12, 10, 0, 5],
    };
  };

  // Daily series helpers (7 points; the rollup always emits zeros for quiet days).
  const daily = (key) => seriesRows
    .filter((s) => s.seriesKey === key && (s.kind == null || s.kind === "actual"))
    .map((s) => ({ pointDate: s.pointDate, value: Number(s.value) || 0 }))
    .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
  // Weekly / monthly points for a seriesKey, from the merged report's horizon tables
  // (reporting.ReportTimeseriesWeekly / Monthly via fetchData). Empty in the plain daily
  // report, which is what makes grainBlock fall back to a single daily chart there.
  const wkPts = (key) => (CFG._wk && CFG._wk[key]) || [];
  const moPts = (key) => (CFG._mo && CFG._mo[key]) || [];
  const grainLab = (t) => ({ text: t, fontSize: 7.5, bold: true, color: INK, characterSpacing: 0.3, margin: [0, 0, 0, 1] });

  // House-style three-grain block, identical in shape to every other merged-report section:
  // a wide WEEKLY chart on top, then DAILY and MONTHLY side by side, all kept on one page.
  // `draw(pointsPerKey, width, height, grain)` builds the SVG, so the same block serves both
  // the line charts and the grouped-bar marketplace chart.
  const grainBlock = (title, keys, draw, note) => {
    const dPts = keys.map(daily);
    if (!dPts.some((p) => p.length)) return null;
    const wPts = keys.map(wkPts), mPts = keys.map(moPts);
    const hasW = wPts.some((p) => p.length), hasM = mPts.some((p) => p.length);
    const head = [{ text: title, fontSize: 11, bold: true, color: INK, margin: [0, 6, 0, note ? 1 : 3] }];
    if (note) head.push({ text: note, fontSize: 7, color: MUTED, italics: true, margin: [0, 0, 0, 4] });
    // No horizon rollups in scope — one full-width daily chart is the whole block.
    if (!hasW && !hasM) {
      return {
        stack: [...head, { svg: draw(dPts, 515, 150, "daily"), width: 515 }],
        margin: [12, 2, 0, 0], unbreakable: true,
      };
    }
    return {
      stack: [
        ...head,
        grainLab("WEEKLY · last 7 weeks"),
        { svg: draw(wPts, 515, 135, "weekly"), width: 515 },
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: "#000" }], margin: [0, 4, 0, 4] },
        {
          columns: [
            { width: 247, stack: [grainLab("DAILY · last 7 days"), { svg: draw(dPts, 247, 120, "daily"), width: 247 }] },
            { width: 1, canvas: [{ type: "line", x1: 0, y1: 0, x2: 0, y2: 133, lineWidth: 1, lineColor: "#000" }] },
            { width: 247, stack: [grainLab("MONTHLY · last 7 months"), { svg: draw(mPts, 247, 120, "monthly"), width: 247 }] },
          ],
          columnGap: 9,
        },
      ],
      margin: [12, 2, 0, 0], unbreakable: true,
    };
  };

  // Per-grain colour + x-axis formatter, matching the rest of the merged report
  // (orange = daily, dark purple = weekly, gold = monthly — never blurred together).
  const grainColor = (g) => (g === "weekly" ? GRAIN_WEEKLY : g === "monthly" ? GRAIN_MONTHLY : GRAIN_DAILY);
  const grainX = (g) => (g === "weekly" ? formatWeekLabel : g === "monthly" ? formatMonthLabel : CFG.xLabelFormatter);
  const lineDraw = (pts, w, h, g) => miniTrendChart(pts[0], {
    width: w, height: h, color: grainColor(g), labelColor: INK,
    xLabelFormatter: grainX(g), denseX: g === "monthly",
    ...(w < 300 ? { gridRight: 20, gridLeft: 2, gridTop: 14, gridBottom: 16 } : {}),
  });

  const tableLayout = {
    hLineWidth: (i) => (i === 1 ? 1.2 : 0),
    vLineWidth: () => 0,
    hLineColor: () => accent,
    paddingLeft: (i) => (i === 0 ? 0 : 10),
    paddingRight: () => 0,
    paddingTop: () => 4,
    paddingBottom: () => 4,
  };
  const th = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al || "left" });
  const td = (t, al, colorOverride, noWrap) => ({ text: t, fontSize: 9, color: colorOverride || INK, alignment: al || "left", margin: [0, 2, 0, 0], noWrap: !!noWrap });

  const STATUS_COLOR = {
    "Power buyer": UP, Repeat: INK, New: MUTED, Slowing: "#b45309", "At risk": DOWN,
  };

  // Group ranked table rows: { rank: { label, <metricKey>: value, status } }.
  const grouped = (section, statusKey) => {
    const out = {};
    metrics.filter((m) => m.section === section).forEach((m) => {
      const g = (out[m.priorValue] ||= { rank: m.priorValue, label: m.metricLabel });
      g[m.metricKey] = m.value;
      if (statusKey && m.metricKey === statusKey && m.insightText) g.status = m.insightText;
    });
    return Object.values(out).sort((a, b) => a.rank - b.rank);
  };

  const stack = [];
  // A numbered sub-section: its heading rides inside the first block's unbreakable stack so
  // it can never orphan at the foot of the previous page.
  const pushSection = (heading, desc, blocks) => {
    const list = blocks.filter(Boolean);
    if (!list.length) { stack.push(subHead(heading, desc)); return; }
    stack.push({ stack: [subHead(heading, desc), list[0]], unbreakable: true });
    stack.push(...list.slice(1));
  };

  // ── Headline stat cards ──
  const mRev = byKey.lead_revenue, mFloat = byKey.lead_deposit_float,
    mDep = byKey.lead_active_depositors, mRec = byKey.lead_recovery_pct;
  const depositorsN = mDep ? num(mDep.value) : "0";
  const floatDelta = deltaSub(mFloat);
  stack.push(statRow([
    statCard(mRev, fmtInr(mRev && mRev.value), deltaSub(mRev).text, deltaSub(mRev).color),
    statCard(mFloat, fmtInr(mFloat && mFloat.value),
      `${depositorsN} active depositor(s) × ₹5,000` + (floatDelta.text.trim() !== "—" ? `  ·  ${floatDelta.text}` : ""),
      MUTED),
    statCard(mRec, fmtPct(mRec && mRec.value), deltaSub(mRec).text, deltaSub(mRec).color),
  ]));

  // ── 1 · Recovery funnel — the PREV DAY flow, then every stage across the three windows ──
  const flow = leadFlowStages(metrics);
  const st = (k) => flow[k] || { label: k, month: 0, week: 0, prev: 0, parent: null };
  // Share is quoted on the same window the diagram draws (prev day), so the table's
  // percentage and the diagram's percentage can never disagree.
  const shareOfParent = (s) => {
    const p = s.parent && flow[s.parent];
    if (!p || !p.prev) return null;
    return (s.prev / p.prev) * 100;
  };

  stack.push({
    unbreakable: true,
    stack: [
      subHead("1 · Recovery Funnel", "Where the previous day's trips ended up"),
      {
        svg: recoveryFlowChart({
          created: st("created").prev, called: st("called").prev, wasted: st("wasted").prev,
          converted: st("converted").prev, sold: st("sold").prev, expired: st("expired").prev,
        }, { width: 515, height: 250 }),
        width: 515,
        margin: [12, 2, 0, 0],
      },
    ],
  });

  // Every stage across the three windows.
  const stageRows = Object.values(flow).sort((a, b) => a.rank - b.rank);
  if (stageRows.length) {
    stack.push({
      unbreakable: true,
      stack: [
        {
          table: {
            headerRows: 1,
            widths: ["*", "auto", "auto", "auto", "auto"],
            body: [
              [th("STAGE"), th("SHARE", "right"), th("PREV DAY", "right"), th("THIS WEEK", "right"), th("THIS MONTH", "right")],
              ...stageRows.map((s) => {
                const share = shareOfParent(s);
                return [
                  {
                    stack: [
                      { text: s.label, fontSize: 9, color: INK },
                      { text: s.note || "", fontSize: 6.5, color: MUTED, margin: [0, 0.5, 0, 0] },
                    ],
                    margin: [0, 2, 0, 0],
                  },
                  td(share == null ? "—" : fmtPct(share), "right", MUTED),
                  { text: num(s.prev), fontSize: 9, bold: true, color: INK, alignment: "right", margin: [0, 2, 0, 0] },
                  td(num(s.week), "right"),
                  td(num(s.month), "right"),
                ];
              }),
            ],
          },
          layout: tableLayout,
          margin: [12, 2, 0, 3],
        },
        { text: LEAD_FLOW_COPY.footnote, fontSize: 7, color: MUTED, italics: true, margin: [12, 4, 0, 0] },
      ],
    });
  }

  // ── 2 · Revenue ──
  pushSection("2 · Revenue", "Lead sales and panel deposits, by day, week and month", [
    grainBlock("Lead Sales Revenue", ["lead_revenue"], lineDraw),
    grainBlock("Lead Advance Deposit", ["lead_new_deposits"], lineDraw,
      "New ₹5,000 panel deposits paid — the count of drivers who bought access, not the money held."),
  ]);

  // ── 3 · Driver adoption ──
  stack.push({
    unbreakable: true,
    stack: [
      subHead("3 · Driver Adoption",
        "Did the ₹5,000 deposit turn into a buying habit, or a refund request?"),
      statRow([
        statCard(mDep, depositorsN, deltaSub(mDep).text, deltaSub(mDep).color),
        statCard(byKey.lead_activated_7d_pct, fmtPct(byKey.lead_activated_7d_pct && byKey.lead_activated_7d_pct.value),
          "first lead bought within 7 days of deposit"),
        statCard(byKey.lead_repeat_rate, fmtPct(byKey.lead_repeat_rate && byKey.lead_repeat_rate.value),
          "buyers with 2+ purchases ÷ buyers with 1+"),
      ]),
    ],
  });
  const adoptChart = grainBlock("Avg Leads Bought per Active Buyer", ["lead_avg_leads_per_buyer"], lineDraw);
  if (adoptChart) stack.push(adoptChart);

  const buyers = grouped("lead_buyers", "leads_bought");
  if (buyers.length) {
    stack.push({
      stack: [
        { text: "Top Lead Buyers · last 30 days", fontSize: 11, bold: true, color: INK, margin: [12, 8, 0, 4] },
        {
          table: {
            headerRows: 1,
            widths: ["*", "auto", "auto", "auto"],
            body: [
              [th("DRIVER"), th("LEADS", "right"), th("SPEND", "right"), th("STATUS", "right")],
              ...buyers.map((b) => [
                td(b.label),
                td(num(b.leads_bought), "right"),
                td(fmtInr(b.spend), "right"),
                td(b.status || "—", "right", STATUS_COLOR[b.status] || MUTED, true),
              ]),
            ],
          },
          layout: tableLayout,
          margin: [12, 0, 0, 2],
        },
        {
          text: "Status thresholds — Power buyer: 8+ leads, bought within 7 days · Repeat: 2+ leads, " +
            "within 14 days · Slowing: 2+ leads but quiet for 7+ days · At risk: nothing bought in 14+ days.",
          fontSize: 7, color: MUTED, italics: true, margin: [12, 2, 0, 0],
        },
      ],
      unbreakable: true,
    });
  } else {
    stack.push({ text: "No lead purchases in the last 30 days yet.", fontSize: 8, color: MUTED, italics: true, margin: [12, 4, 0, 0] });
  }

  // ── 4 · Marketplace health — sold vs expired side by side, so the comparison is direct ──
  const barDraw = (ptsPerKey, w, h, g) => {
    const [soldPts, expPts] = ptsPerKey;
    const dates = [...new Set([...soldPts, ...expPts].map((p) => p.pointDate))].sort();
    const fmtX = grainX(g);
    const align = (pts) => {
      const m = {};
      pts.forEach((p) => { m[p.pointDate] = p.value; });
      return dates.map((d) => m[d] || 0);
    };
    // Sold on the bottom of the stack, expiry above it — the bar's full height is every
    // lead that reached a verdict, and the gold share of it is the part that earned money.
    return stackedBarChart(dates.map(fmtX), [
      { name: "Sold", color: GOLD_INK, values: align(soldPts) },
      { name: "Expired unsold", color: CORAL, values: align(expPts) },
      // Legend on the wide chart only — that is the weekly hero in the three-grain layout and
      // the daily chart when it stands alone, so the colours are named exactly once per block
      // and the narrow daily/monthly panes get that space back as chart height.
    ], { width: w, height: h, showLegend: w > 300, percent: true });
  };
  pushSection("4 · Marketplace Health", "Share of leads sold against those lost to expiry", [
    grainBlock("Sell-through vs Expiry", ["leads_sold", "leads_expired"], barDraw,
      "Each bar is the period's split between the two, so the mix stays comparable across " +
      "periods of very different size; the grey number above each bar is that period's raw " +
      "total, which the percentages otherwise hide. Sold is counted on the day a driver bought " +
      "the lead, expired on the customer's travel date — different date bases, so treat the " +
      "split as a balance of the day's wins and losses rather than a true sell-through rate."),
  ]);

  // ── 5 · Refund watch ──
  stack.push({
    unbreakable: true,
    stack: [
      subHead("5 · Refund Watch", "Deposits being handed back, and the reasons given"),
      statRow([
        statCard(byKey.lead_refund_requests_mtd, num(byKey.lead_refund_requests_mtd ? byKey.lead_refund_requests_mtd.value : 0),
          "deposit refund requests this month"),
        statCard(byKey.lead_refund_released_mtd, fmtInr(byKey.lead_refund_released_mtd && byKey.lead_refund_released_mtd.value),
          "deposit money released back this month"),
        statCard(byKey.lead_refund_rate, fmtPct(byKey.lead_refund_rate && byKey.lead_refund_rate.value),
          "of all depositors ever, requested a refund"),
      ]),
    ],
  });
  const refundChart = grainBlock("Refund Requests", ["lead_refund_requests"], lineDraw);
  if (refundChart) stack.push(refundChart);

  const reasons = grouped("lead_refund_reasons");
  if (reasons.length) {
    stack.push({
      stack: [
        { text: "Top Refund Reasons (driver-entered, all-time)", fontSize: 10, bold: true, color: INK, margin: [12, 6, 0, 3] },
        ...reasons.map((r) => ({
          text: [
            { text: "· ", color: accent, bold: true },
            { text: r.label, color: INK },
            { text: `  —  ${num(r.reason_count)} request(s)`, color: MUTED },
          ],
          fontSize: 9, margin: [16, 1, 0, 0],
        })),
      ],
      unbreakable: true,
    });
  }

  return { stack, margin: [0, 0, 0, 0] };
}

function appUsageSection(metrics, color) {
  const byFeature = {};
  metrics.forEach(m => {
    if (!byFeature[m.metricLabel]) {
      byFeature[m.metricLabel] = { feature: m.metricLabel, prev: 0, week: 0, month: 0, rank: m.priorValue };
    }
    if (m.metricKey === "prev_day_count") byFeature[m.metricLabel].prev = m.value;
    if (m.metricKey === "this_week_count") byFeature[m.metricLabel].week = m.value;
    if (m.metricKey === "this_month_count") byFeature[m.metricLabel].month = m.value;
  });

  const data = Object.values(byFeature);
  data.sort((a, b) => a.rank - b.rank); // Sort by original rank (which is this_month_count DESC)

  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };

  const tableBody = [
    [
      { text: "FEATURE NAME", ...headerStyle, alignment: "left" },
      { text: "PREV DAY COUNT", ...headerStyle, alignment: "right" },
      { text: "THIS WEEK", ...headerStyle, alignment: "right" },
      { text: "THIS MONTH", ...headerStyle, alignment: "right" },
    ]
  ];

  data.forEach((r) => {
    tableBody.push([
      { text: r.feature, ...cellStyle },
      { text: num(r.prev), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.week), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.month), ...cellStyle, bold: true, alignment: "right" },
    ]);
  });

  return {
    stack: [
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      }
    ],
    margin: [0, 10, 0, 0]
  };
}

// Feature Time Spent — time counterpart of appUsageSection. Same layout, but each cell is
// the average time a driver spends on that feature (whole seconds), formatted as h/m/s.
function featureTimeSection(metrics, color) {
  const byFeature = {};
  metrics.forEach(m => {
    if (!byFeature[m.metricLabel]) {
      byFeature[m.metricLabel] = { feature: m.metricLabel, prev: 0, week: 0, month: 0, rank: m.priorValue };
    }
    if (m.metricKey === "prev_day_time") byFeature[m.metricLabel].prev = m.value;
    if (m.metricKey === "this_week_time") byFeature[m.metricLabel].week = m.value;
    if (m.metricKey === "this_month_time") byFeature[m.metricLabel].month = m.value;
  });

  const data = Object.values(byFeature);
  data.sort((a, b) => a.rank - b.rank); // rank = this_month avg-time DESC (set in the module)

  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };

  const tableBody = [
    [
      { text: "FEATURE NAME", ...headerStyle, alignment: "left" },
      { text: "PREV DAY (avg/driver)", ...headerStyle, alignment: "right" },
      { text: "THIS WEEK", ...headerStyle, alignment: "right" },
      { text: "THIS MONTH", ...headerStyle, alignment: "right" },
    ]
  ];

  data.forEach((r) => {
    tableBody.push([
      { text: r.feature, ...cellStyle },
      { text: fmtDuration(r.prev), ...cellStyle, bold: true, alignment: "right" },
      { text: fmtDuration(r.week), ...cellStyle, bold: true, alignment: "right" },
      { text: fmtDuration(r.month), ...cellStyle, bold: true, alignment: "right" },
    ]);
  });

  return {
    stack: [
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      }
    ],
    margin: [0, 10, 0, 0]
  };
}

function supportTicketsSection(metrics, color, reportDate) {
  // Month-to-date window the rollup counted: tickets raised 1st of the month → report day.
  const d = new Date(reportDate + "T00:00:00Z");
  const monthName = d.toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
  const windowLabel = `1–${d.getUTCDate()} ${monthName} ${d.getUTCFullYear()}`;

  const byCategory = {};
  const byAgent = {};
  const totals = { total: 0, open: 0, inProgress: 0, hold: 0, resolved: 0 };

  metrics.forEach(m => {
    if (m.section === "headline") {
      if (m.metricKey === "total_tickets") totals.total = m.value;
      if (m.metricKey === "total_open") totals.open = m.value;
      if (m.metricKey === "total_in_progress") totals.inProgress = m.value;
      if (m.metricKey === "total_hold") totals.hold = m.value;
      if (m.metricKey === "total_resolved") totals.resolved = m.value;
      return;
    }

    // Per-agent rows render in their own table below — keep them out of the category bucket.
    if (m.section === "agent_data") {
      const a = m.metricLabel;
      if (!byAgent[a]) byAgent[a] = { agent: a, assigned: 0, open: 0, inProgress: 0, hold: 0, resolved: 0, rank: m.priorValue };
      if (m.metricKey === "agent_assigned") byAgent[a].assigned = m.value;
      if (m.metricKey === "agent_resolved") byAgent[a].resolved = m.value;
      if (m.metricKey === "agent_open") byAgent[a].open = m.value;
      if (m.metricKey === "agent_in_progress") byAgent[a].inProgress = m.value;
      if (m.metricKey === "agent_hold") byAgent[a].hold = m.value;
      return;
    }

    const category = m.metricLabel;
    if (!byCategory[category]) {
      byCategory[category] = { category, total: 0, open: 0, inProgress: 0, hold: 0, resolved: 0, rank: m.priorValue };
    }

    if (m.metricKey === "category_total_tickets") byCategory[category].total = m.value;
    if (m.metricKey === "category_open_count") byCategory[category].open = m.value;
    if (m.metricKey === "category_in_progress_count") byCategory[category].inProgress = m.value;
    if (m.metricKey === "category_hold_count") byCategory[category].hold = m.value;
    if (m.metricKey === "category_resolved_count") byCategory[category].resolved = m.value;
  });

  const data = Object.values(byCategory);
  data.sort((a, b) => a.rank - b.rank); // Sort by total count descending

  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 9, color: INK, margin: [0, 3, 0, 0] };

  // 5 horizontal neobrutalist KPI cards in a single row
  const kpiColumns = [
    {
      width: "*",
      table: {
        widths: ["*"],
        heights: [48],
        body: [[
          {
            stack: [
              { text: "TICKETS RAISED", fontSize: 6.5, bold: true, color: color || BRAND, characterSpacing: 0.4 },
              { text: num(totals.total), fontSize: 13, bold: true, color: INK, margin: [0, 3, 0, 1] },
              { text: windowLabel, fontSize: 7, color: MUTED, italics: true }
            ],
            fillColor: "#FFFFFF"
          }
        ]]
      },
      layout: NB_CARD_LAYOUT
    },
    {
      width: "*",
      table: {
        widths: ["*"],
        heights: [48],
        body: [[
          {
            stack: [
              { text: "TOTAL OPEN", fontSize: 6.5, bold: true, color: color || BRAND, characterSpacing: 0.4 },
              { text: num(totals.open), fontSize: 13, bold: true, color: INK, margin: [0, 3, 0, 1] },
              { text: "status: open", fontSize: 7, color: MUTED, italics: true }
            ],
            fillColor: "#FFFFFF"
          }
        ]]
      },
      layout: NB_CARD_LAYOUT
    },
    {
      width: "*",
      table: {
        widths: ["*"],
        heights: [48],
        body: [[
          {
            stack: [
              { text: "TOTAL IN PROGRESS", fontSize: 6.5, bold: true, color: color || BRAND, characterSpacing: 0.4 },
              { text: num(totals.inProgress), fontSize: 13, bold: true, color: INK, margin: [0, 3, 0, 1] },
              { text: "status: inProgress", fontSize: 7, color: MUTED, italics: true }
            ],
            fillColor: "#FFFFFF"
          }
        ]]
      },
      layout: NB_CARD_LAYOUT
    },
    {
      width: "*",
      table: {
        widths: ["*"],
        heights: [48],
        body: [[
          {
            stack: [
              { text: "TOTAL HOLD", fontSize: 6.5, bold: true, color: color || BRAND, characterSpacing: 0.4 },
              { text: num(totals.hold), fontSize: 13, bold: true, color: INK, margin: [0, 3, 0, 1] },
              { text: "status: hold", fontSize: 7, color: MUTED, italics: true }
            ],
            fillColor: "#FFFFFF"
          }
        ]]
      },
      layout: NB_CARD_LAYOUT
    },
    {
      width: "*",
      table: {
        widths: ["*"],
        heights: [48],
        body: [[
          {
            stack: [
              { text: "TOTAL RESOLVED", fontSize: 6.5, bold: true, color: color || BRAND, characterSpacing: 0.4 },
              { text: num(totals.resolved), fontSize: 13, bold: true, color: INK, margin: [0, 3, 0, 1] },
              { text: "status: resolved", fontSize: 7, color: MUTED, italics: true }
            ],
            fillColor: "#FFFFFF"
          }
        ]]
      },
      layout: NB_CARD_LAYOUT
    }
  ];

  const tableBody = [
    [
      { text: "CATEGORY", ...headerStyle, alignment: "left" },
      { text: "RAISED", ...headerStyle, alignment: "right" },
      { text: "OPEN", ...headerStyle, alignment: "right" },
      { text: "IN PROGRESS", ...headerStyle, alignment: "right" },
      { text: "HOLD", ...headerStyle, alignment: "right" },
      { text: "RESOLVED", ...headerStyle, alignment: "right" },
    ]
  ];

  data.forEach((r) => {
    tableBody.push([
      { text: r.category, ...cellStyle },
      { text: num(r.total), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.open), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.inProgress), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.hold), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.resolved), ...cellStyle, bold: true, alignment: "right" },
    ]);
  });

  // Per-agent performance table — the module's fixed three agents (Raahi Auto, himani (A),
  // tanisha (B)) in its order. Columns mirror the category table's statuses.
  const agentData = Object.values(byAgent).sort((a, b) => a.rank - b.rank);
  const agentBody = [
    [
      { text: "AGENT", ...headerStyle, alignment: "left" },
      { text: "ASSIGNED", ...headerStyle, alignment: "right" },
      { text: "RESOLVED", ...headerStyle, alignment: "right" },
      { text: "OPEN", ...headerStyle, alignment: "right" },
      { text: "IN PROGRESS", ...headerStyle, alignment: "right" },
      { text: "HOLD", ...headerStyle, alignment: "right" },
    ]
  ];
  agentData.forEach((r) => {
    agentBody.push([
      { text: r.agent, ...cellStyle },
      { text: num(r.assigned), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.resolved), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.open), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.inProgress), ...cellStyle, bold: true, alignment: "right" },
      { text: num(r.hold), ...cellStyle, bold: true, alignment: "right" },
    ]);
  });

  return {
    stack: [
      {
        text: `Tickets raised ${windowLabel} (month to date), each counted once at its current status`,
        fontSize: 7.5, color: MUTED, italics: true, margin: [12, 0, 0, 8],
      },
      {
        columns: kpiColumns,
        columnGap: 9,
        margin: [12, 0, 0, 16]
      },
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto", "auto", "auto", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 12),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      },
      // ── Agent performance (Raahi Auto, himani (A), tanisha (B)) ──
      ...(agentData.length ? [
        { text: "AGENT PERFORMANCE", fontSize: 10, bold: true, color: INK, characterSpacing: 0.4, margin: [12, 16, 0, 2] },
        { text: `By agent the ticket is assigned to · tickets raised ${windowLabel} · unassigned tickets not shown`, fontSize: 7.5, color: MUTED, italics: true, margin: [12, 0, 0, 6] },
        {
          table: {
            headerRows: 1,
            widths: ["*", "auto", "auto", "auto", "auto", "auto"],
            body: agentBody,
          },
          layout: {
            hLineWidth: (i) => (i === 1 ? 1.2 : 0),
            vLineWidth: () => 0,
            hLineColor: () => color || INDIGO,
            paddingLeft: (i) => (i === 0 ? 0 : 12),
            paddingRight: () => 0,
            paddingTop: () => 4,
            paddingBottom: () => 4,
          },
          margin: [12, 0, 0, 3],
        },
      ] : []),
    ],
    margin: [0, 10, 0, 0]
  };
}



// Driver Growth Accounting — the latest shown week as seven cards, then the 10-week chart.
// Counts show % change vs the week before; Net Change and Quick Ratio show the absolute change,
// since a % change of a net figure or a ratio reads wrongly. Churned is good when it falls.
function driverGrowthSection(metrics, seriesRows, sec) {
  const byKey = {};
  metrics.forEach((m) => { byKey[m.metricKey] = m; });
  if (!byKey.growth_active) return { text: "No growth accounting data for this date.", fontSize: 9, color: MUTED };

  const weeks = [...new Set(seriesRows.map((r) => String(r.pointDate.value || r.pointDate).slice(0, 10)))].sort();
  const pick = (key) => weeks.map((w) => {
    const r = seriesRows.find((x) => x.seriesKey === key && String(x.pointDate.value || x.pointDate).slice(0, 10) === w);
    return r ? Number(r.value) : null;
  });
  const cols = { active: pick("growth_active"), retained: pick("growth_retained"), new: pick("growth_new"),
    resurrected: pick("growth_resurrected"), churned: pick("growth_churned"), qr: pick("growth_quick_ratio") };
  const rows = weeks.map((_, i) => ({ active: cols.active[i], retained: cols.retained[i], new: cols.new[i],
    resurrected: cols.resurrected[i], churned: cols.churned[i], qr: cols.qr[i] }));
  const dm = (w) => new Date(w + "T00:00:00Z").toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).replace("Sept", "Sep");
  const sunday = (w) => addDays(w, 6);
  const lastW = weeks[weeks.length - 1];

  const card = (key, valueColor, { lowerIsBetter = false, absolute = null } = {}) => {
    const m = byKey[key];
    let sub;
    if (m.priorValue == null) sub = { text: "—", color: MUTED };
    else if (absolute) {
      const d = Number(m.value) - Number(m.priorValue);
      sub = { text: `${d >= 0 ? "+" : "−"}${absolute(d)} vs prev week`, color: d >= 0 ? UP : DOWN };
    } else if (m.pctDelta == null) sub = { text: "—", color: MUTED };
    else {
      const p = Number(m.pctDelta);
      const good = lowerIsBetter ? p <= 0 : p >= 0;
      sub = { text: `${p >= 0 ? "+" : ""}${p.toFixed(1)}% vs prev week`, color: good ? UP : DOWN };
    }
    if (key === "growth_quick_ratio_avg" && m.priorValue != null) {
      sub = { text: `latest week ${Number(m.priorValue).toFixed(2)}`, color: Number(m.priorValue) >= 1 ? UP : DOWN };
    }
    const valueText = key.startsWith("growth_quick_ratio") ? Number(m.value).toFixed(2)
      : key === "growth_net" ? `${m.value >= 0 ? "+" : "−"}${num(Math.abs(m.value))}` : num(m.value);
    return {
      table: { widths: ["*"], body: [[{
        stack: [
          { text: m.metricLabel.toUpperCase(), fontSize: 7, bold: true, color: MUTED, characterSpacing: 0.3 },
          { text: valueText, fontSize: 15, bold: true, color: valueColor, margin: [0, 2, 0, 1] },
          { text: sub.text, fontSize: 7, color: sub.color },
        ],
        fillColor: CARD, margin: [7, 6, 7, 6],
      }]] },
      layout: "noBorders",
    };
  };
  const net = byKey.growth_net, qr = byKey.growth_quick_ratio_avg;

  return {
    stack: [
      { text: `Week-by-week, ${dm(weeks[0])} – ${dm(sunday(lastW))} ${lastW.slice(0, 4)} · latest week ${dm(lastW)} – ${dm(sunday(lastW))}`,
        fontSize: 8.5, color: MUTED, margin: [0, 0, 0, 8] },
      { columns: [card("growth_active", INK), card("growth_retained", INDIGO), card("growth_new", CORAL), card("growth_resurrected", GOLD_INK)],
        columnGap: 6, margin: [0, 0, 0, 6] },
      { columns: [
          card("growth_churned", MUTED, { lowerIsBetter: true }),
          card("growth_net", Number(net.value) >= 0 ? UP : DOWN, { absolute: (d) => num(Math.abs(d)) }),
          card("growth_quick_ratio_avg", Number(qr.value) >= 1 ? UP : DOWN),
        ], columnGap: 6, margin: [0, 0, 0, 14] },
      { svg: growthAccountingChart(weeks.map(dm), rows, { width: 515, height: 380 }), width: 515 },
    ],
  };
}

function guaranteedTripsSection(metrics, color) {
  let total = 0, today = 0, tomorrow = 0, future = 0;
  metrics.forEach(m => {
    if (m.metricKey === "total_created_trips") total = m.value;
    if (m.metricKey === "today_trips") today = m.value;
    if (m.metricKey === "tomorrow_trips") tomorrow = m.value;
    if (m.metricKey === "future_trips") future = m.value;
  });

  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };

  const tableBody = [
    [
      { text: "BIFURCATION", ...headerStyle, alignment: "left" },
      { text: "TRIP COUNT", ...headerStyle, alignment: "right" },
    ],
    [
      { text: "Total Trip Created", ...cellStyle },
      { text: num(total), ...cellStyle, bold: true, alignment: "right" },
    ],
    [
      { text: "Today Trips", ...cellStyle },
      { text: num(today), ...cellStyle, bold: true, alignment: "right" },
    ],
    [
      { text: "Tomorrow Trips", ...cellStyle },
      { text: num(tomorrow), ...cellStyle, bold: true, alignment: "right" },
    ],
    [
      { text: "Future Trips", ...cellStyle },
      { text: num(future), ...cellStyle, bold: true, alignment: "right" },
    ]
  ];

  const bBody = [
    [
      { text: "Metric", ...headerStyle, alignment: "left" },
      { text: "Prev Day", ...headerStyle, alignment: "right" },
      { text: "Current Week", ...headerStyle, alignment: "right" },
      { text: "Current Month", ...headerStyle, alignment: "right" },
    ]
  ];

  const metricsMap = [
    { keyPrefix: 'bookings', label: 'Bookings' },
    { keyPrefix: 'pending', label: 'Pending' },
    { keyPrefix: 'paid', label: 'Paid' },
    { keyPrefix: 'driver_assigned', label: 'Driver Assigned' },
    { keyPrefix: 'trip_locked', label: 'Trip Locked' },
    { keyPrefix: 'trip_started', label: 'Trip Started' },
    { keyPrefix: 'trip_completed', label: 'Trip Completed' },
    { keyPrefix: 'cancelled_trips', label: 'Cancelled Trips' }
  ];

  metricsMap.forEach((mm) => {
    const p = metrics.find(m => m.metricKey === `${mm.keyPrefix}_prev`);
    const w = metrics.find(m => m.metricKey === `${mm.keyPrefix}_week`);
    const mo = metrics.find(m => m.metricKey === `${mm.keyPrefix}_month`);

    bBody.push([
      { text: mm.label, ...cellStyle },
      { text: num(p ? p.value : 0), ...cellStyle, alignment: "right" },
      { text: num(w ? w.value : 0), ...cellStyle, alignment: "right" },
      { text: num(mo ? mo.value : 0), ...cellStyle, alignment: "right" },
    ]);
  });

  return {
    stack: [
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto"],
          body: tableBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 15],
      },
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto", "auto", "auto"],
          body: bBody,
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      }
    ],
    margin: [0, 10, 0, 0]
  };
}

// Club Analytics — three prev/week/month tables (member bifurcation, request funnel,
// plan-name bifurcation) styled to match the Guaranteed Trips section.
function clubAnalyticsSection(metrics, color) {
  const headerStyle = { fontSize: 8, bold: true, color: INK, characterSpacing: 0.3 };
  const cellStyle = { fontSize: 10, color: INK, margin: [0, 3, 0, 0] };
  const subTitle = { fontSize: 9, bold: true, color: color || INDIGO, margin: [12, 0, 0, 6] };
  // Tighter title when a scope note sits directly beneath it, plus the note style itself.
  const subTitleTight = { ...subTitle, margin: [12, 0, 0, 2] };
  const noteStyle = { fontSize: 7, italics: true, color: MUTED, margin: [12, 0, 0, 6] };

  const val = (key) => {
    const m = metrics.find((x) => x.metricKey === key);
    return num(m ? m.value : 0);
  };

  // One prev/week/month table: firstHeader labels the left column, rows are [label, keyPrefix].
  const buildTable = (firstHeader, rows, marginBottom) => ({
    table: {
      headerRows: 1,
      widths: ["*", "auto", "auto", "auto"],
      body: [
        [
          { text: firstHeader, ...headerStyle, alignment: "left" },
          { text: "Prev Day", ...headerStyle, alignment: "right" },
          { text: "Current Week", ...headerStyle, alignment: "right" },
          { text: "Current Month", ...headerStyle, alignment: "right" },
        ],
        ...rows.map(([label, keyPrefix]) => [
          { text: label, ...cellStyle },
          { text: val(`${keyPrefix}_prev`), ...cellStyle, alignment: "right" },
          { text: val(`${keyPrefix}_week`), ...cellStyle, alignment: "right" },
          { text: val(`${keyPrefix}_month`), ...cellStyle, alignment: "right" },
        ]),
      ],
    },
    layout: {
      hLineWidth: (i) => (i === 1 ? 1.2 : 0),
      vLineWidth: () => 0,
      hLineColor: () => color || INDIGO,
      paddingLeft: (i) => (i === 0 ? 0 : 14),
      paddingRight: () => 0,
      paddingTop: () => 4,
      paddingBottom: () => 4,
    },
    margin: [12, 0, 0, marginBottom],
  });

  return {
    stack: [
      { text: "Request Bifurcation (Member vs Non-Member)", ...subTitleTight },
      { text: "Considers all club requests, regardless of status.", ...noteStyle },
      buildTable("REQUEST TYPE", [
        ["Member Requests", "member"],
        ["Non-Member Requests", "nonmember"],
      ], 16),

      { text: "Club Request Funnel", ...subTitle },
      buildTable("STAGE", [
        ["Payment Initiated", "payment_initiated"],
        ["Pending", "pending"],
        ["Started", "started"],
        ["Completed", "completed"],
        ["Cancelled", "cancelled"],
      ], 16),

      { text: "Plan Name Bifurcation", ...subTitleTight },
      { text: "Considers active bookings only — Pending, Started or Completed. Excludes Payment Initiated and Cancelled/Refunded.", ...noteStyle },
      buildTable("PLAN", [
        ["12 Hours", "plan_12h"],
        ["24 Hours", "plan_24h"],
      ], 16),

      // Check-in distribution — a single snapshot count per category (relative to the report
      // day), styled like the Guaranteed Trips top table rather than the prev/week/month tables.
      { text: "Check-in Distribution", ...subTitleTight },
      { text: "Considers active requests only — Payment Initiated, Pending, Started or Completed. Excludes Cancelled/Refunded.", ...noteStyle },
      {
        table: {
          headerRows: 1,
          widths: ["*", "auto"],
          body: [
            [
              { text: "CHECK-IN", ...headerStyle, alignment: "left" },
              { text: "REQUEST COUNT", ...headerStyle, alignment: "right" },
            ],
            ...[
              ["Today's Check-ins", "checkin_today"],
              ["Tomorrow's Check-ins", "checkin_tomorrow"],
              ["Future Check-ins", "checkin_future"],
            ].map(([label, key]) => [
              { text: label, ...cellStyle },
              { text: val(key), ...cellStyle, bold: true, alignment: "right" },
            ]),
          ],
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : 0),
          vLineWidth: () => 0,
          hLineColor: () => color || INDIGO,
          paddingLeft: (i) => (i === 0 ? 0 : 14),
          paddingRight: () => 0,
          paddingTop: () => 4,
          paddingBottom: () => 4,
        },
        margin: [12, 0, 0, 3],
      },
    ],
    margin: [0, 10, 0, 0],
  };
}



async function renderPdf(reportDate, outDir, cfg) {
  outDir = outDir || path.join(__dirname, "..", "out");
  // Reset to daily defaults, then apply per-call overrides — so grains never leak state.
  CFG = { ...DEFAULT_CFG, ...(cfg || {}) };
  console.log(`render — reportDate ${reportDate} (IST)`);

  const data = await fetchData(reportDate);
  if (!data.metrics.length) {
    throw new Error(
      `no rows in reporting.${CFG.metricsTable} for ${reportDate} — run the rollup first`,
    );
  }

  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `${CFG.filePrefix}-${reportDate}.pdf`);
  // Direct links to the always-current Suvidha / Product PDFs on Drive; folder URLs
  // only as a fallback (first-ever run before -latest exists, or Drive unreachable)
  // so a Drive hiccup can never fail the business render.
  const detailLinks = {};
  if (CFG.includeDetailHandoff) {
    const resolve = async (label, lookup) => {
      try {
        return await lookup();
      } catch (e) {
        console.warn(`${label} latest-link lookup failed — falling back to folder URL: ${e.message || e}`);
        return null;
      }
    };
    detailLinks.suvidha = await resolve("suvidha", getLatestReportUrl);
    detailLinks.product = await resolve("product", getLatestProductReportUrl);
    detailLinks.lead = (await resolve("lead", getLatestLeadReportUrl)) || LEAD_DRIVE_URL;
  }
  const doc = buildDoc(data, reportDate, detailLinks);
  if (process.env.DEBUG_IDS === "true") {
    const ids = new Set(), refs = new Set();
    (function walk(n) {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      if (n.id) ids.add(n.id);
      if (n.pageReference) refs.add(n.pageReference);
      for (const k of ["content", "stack", "columns", "text", "ul", "ol"]) if (n[k]) walk(n[k]);
      if (n.table && n.table.body) walk(n.table.body);
    })(doc.content);
    console.log("DEBUG_IDS missing:", [...refs].filter((r) => !ids.has(r)));
  }
  await pdfmake.createPdf(doc).write(outFile);
  console.log(`wrote ${outFile}`);
}

// The merged "Business Report": full daily layout + weekly/monthly mini-charts + YTD page,
// titled "BUSINESS REPORT", with shorter daily charts to fit the longer horizons.
const MERGED_CFG = {
  mergedHorizons: true,
  includeYearPage: true,
  heroTitle: "BUSINESS REPORT",
  chartHeights: { single: 175, multi: 165, stacked: 195 },
};

// The "Product Report": the business report's product-analytics sections only (same
// merged 3-horizon layout, same section content — the business report keeps them too).
// Published to its own Drive folder (service/drive.js) and linked from the business
// report's closing-page button; no cross-links from this report (includeDetailHandoff).
const PRODUCT_CFG = {
  mergedHorizons: true,
  heroTitle: "PRODUCT REPORT",
  filePrefix: "product-report",
  // support_tickets deliberately absent — it belongs to the (future) support report.
  sectionNames: ["users", "active_users", "challan_funnel", "border_tax_funnel", "state_tax_funnel", "sos_funnel", "support_funnel", "stay_funnel", "app_usage", "feature_time"],
  kpiGroups: ["Users"],
  // Product-only KPI: distinct drivers on any app screen (production.driverAppScreenCountEvents).
  // Not in COVER_KPIS itself — the business report keeps the lastAccess-based Users group as-is.
  extraKpiItems: { Users: [{ key: "total_app_users", label: "Total App Users (Screen Events)" }] },
  topFeatureKpis: true,
  includeMonthPage: false,
  includeYearPage: false,
  includeDetailHandoff: false,
  chartHeights: { single: 175, multi: 165, stacked: 195 },
};

// The "Lead Model Report": the wasted-trip recovery engine on its own, for sharing with the
// people running the lead panel without handing over the whole business report. Same merged
// 3-horizon layout and the same section content — this is a filter over the business report,
// not a fork of it, so the two can never drift apart.
const LEAD_CFG = {
  mergedHorizons: true,
  includeYearPage: true,
  heroTitle: "LEAD MODEL REPORT",
  filePrefix: "lead-report",
  sectionNames: ["lead_model", "overall_leads"],
  kpiGroups: ["Leads"],
  includeDetailHandoff: false, // a detail report itself — nothing to hand off to
  // The ONLY report that renders the lead model in full. The business report carries
  // leadModelSummarySection() instead and links here.
  leadModelFull: true,
  // One KPI group (Leads, four cards) — three horizon pages meant three near-identical rows
  // of four cards on three whole pages. Stacked into one.
  compactKpiPages: true,
  chartHeights: { single: 175, multi: 165, stacked: 195 },
};

// The standalone New Flow Distribution report. Its custom section owns the funnel,
// fairness, route-supply, and needs-attention layout, so no generic report sections
// or horizon pages are added around it.
const FLOW_CFG = {
  heroTitle: "NEW FLOW DISTRIBUTION REPORT",
  filePrefix: "new-flow-distribution-report",
  sectionNames: ["flow_distribution"],
  kpiGroups: [],
  skipKpiPages: true,
  includeMonthPage: false,
  includeYearPage: false,
  includeDetailHandoff: false,
  chartHeights: { single: 175, multi: 165, stacked: 195 },
};

// ─── Flow Distribution Analytics Section ────────────────────────────────────────────
// Renders: (1) Headline funnel table (Matched → Selected → Notified → Opened → Clicked → Converted)
//          (2) Per-round breakdown (Round 1 / 2 / 3+)
//          (3) Opportunity Fairness (Gini, histogram, unreached%, top-10% share)
//          (4) Route Supply & Demand table
//          (5) Needs Attention (unconverted trips + unreached drivers)
function flowDistributionSection(metrics, seriesData, sec, reportDate) {
  const accent = sec.color || "#6d28d9";
  const VIOLET = accent;
  const LIGHT_BG = "#f5f3ff";
  const th = (t, al) => ({ text: t, fontSize: 8, bold: true, color: "#ffffff", fillColor: VIOLET, alignment: al || "left", margin: [4, 4, 4, 4] });
  const td = (t, al, bold, fill) => ({ text: String(t ?? "—"), fontSize: 9, bold: !!bold, alignment: al || "left", margin: [4, 3, 4, 3], fillColor: fill || null });
  const pct = (v) => (Number(v) || 0).toFixed(1) + "%";
  const getM = (section, key) => metrics.find((m) => m.section === section && m.metricKey === key);
  const getVal = (section, key) => Number(getM(section, key)?.value || 0);

  // ─── 1. Funnel table (today, WTD, MTD) ────────────────────────────────────
  const FUNNEL_STAGES = [
    { key: "matched",   label: "Matched Pool (Eligible)", of: null },
    { key: "selected",  label: "Selected by Algo",        of: "matched" },
    { key: "notified",  label: "Notified (Delivered)",    of: "selected" },
    { key: "opened",    label: "Opened (Tapped)",         of: "notified" },
    { key: "clicked",   label: "Clicked (Call)",          of: "opened" },
    { key: "converted", label: "Converted",               of: "notified" },
  ];
  const funnelRows = FUNNEL_STAGES.map((s) => {
    const prev  = getVal("funnel", `fd_${s.key}_prev`);
    const week  = getVal("funnel", `fd_${s.key}_week`);
    const month = getVal("funnel", `fd_${s.key}_month`);
    // Rate vs parent (today only)
    let rate = "—";
    if (s.of) {
      const parentPrev = getVal("funnel", `fd_${s.of}_prev`);
      rate = parentPrev > 0 ? pct((prev / parentPrev) * 100) : "—";
    }
    const fill = s.key === "converted" ? LIGHT_BG : null;
    return [
      td(s.label, "left", s.key === "converted", fill),
      td(num(prev), "right", false, fill),
      td(rate, "right", s.key === "converted", fill),
      td(num(week), "right", false, fill),
      td(num(month), "right", false, fill),
    ];
  });

  const funnelTable = {
    table: {
      headerRows: 1,
      widths: ["*", 55, 48, 55, 60],
      body: [
        [th("STAGE"), th("TODAY", "right"), th("RATE", "right"), th("WTD", "right"), th("MTD", "right")],
        ...funnelRows,
      ],
    },
    layout: { hLineWidth: (i) => i === 1 ? 1 : 0.3, vLineWidth: () => 0, hLineColor: () => "#e5e7eb", paddingLeft: () => 0, paddingRight: () => 0 },
    margin: [0, 4, 0, 10],
  };

  // ─── 2. Per-round table ────────────────────────────────────────────────────
  const ROUNDS = [1, 2, 3];
  const ROUND_LABELS = ["Round 1", "Round 2", "Round 3+"];
  const roundMetrics = metrics.filter((m) => m.section === "rounds");
  const getRound = (rg, col) => {
    const m = roundMetrics.find((x) => x.metricKey === `fd_r_${col}_r${rg}`);
    return Number(m?.value || 0);
  };
  const roundTableBody = [
    [th("ROUND"), th("MATCHED", "right"), th("SELECTED", "right"), th("NOTIFIED", "right"), th("OPENED", "right"), th("CONVERTED", "right"), th("CONV RATE", "right")],
  ];
  ROUNDS.forEach((rg, i) => {
    const notif = getRound(rg, "notified");
    const conv  = getRound(rg, "converted");
    const fill  = i % 2 === 0 ? "#fafafa" : null;
    roundTableBody.push([
      td(ROUND_LABELS[i], "left", true, fill),
      td(num(getRound(rg, "matched")), "right", false, fill),
      td(num(getRound(rg, "selected")), "right", false, fill),
      td(num(notif), "right", false, fill),
      td(num(getRound(rg, "opened")), "right", false, fill),
      td(num(conv), "right", false, fill),
      td(notif > 0 ? pct((conv / notif) * 100) : "—", "right", true, fill),
    ]);
  });
  const roundTable = {
    table: { headerRows: 1, widths: ["*", 50, 55, 55, 50, 58, 58], body: roundTableBody },
    layout: { hLineWidth: (i) => i === 1 ? 1 : 0.3, vLineWidth: () => 0, hLineColor: () => "#e5e7eb", paddingLeft: () => 0, paddingRight: () => 0 },
    margin: [0, 4, 0, 10],
  };

  // ─── 3. Fairness section ────────────────────────────────────────────────────
  const WIN_KEYS  = ["day",  "d7",           "mtd"];
  const WIN_LBLS  = ["Today", "Last 7 Days", "MTD"];
  const giniRow   = WIN_KEYS.map((p) => getVal("fairness", `fd_gini_${p}`));
  const unreachRow = WIN_KEYS.map((p) => getVal("fairness", `fd_unreached_pct_${p}`));
  const top10Row  = WIN_KEYS.map((p) => getVal("fairness", `fd_top10_share_${p}`));

  const HIST_KEYS = ["bucket_zero", "bucket_1_2", "bucket_3_5", "bucket_6_10", "bucket_11_20", "bucket_21_plus"];
  const HIST_LBLS = ["0 notifs", "1–2", "3–5", "6–10", "11–20", "21+"];
  const histTableBody = [
    [th("FREQUENCY BUCKET"), ...WIN_LBLS.map((l) => th(l, "right"))],
    ...HIST_KEYS.map((bk, hi) => [
      td(HIST_LBLS[hi], "left", bk === "bucket_21_plus"),
      ...WIN_KEYS.map((p) => td(num(getVal("fairness_histogram", `fd_hist_${p}_${bk}`)), "right")),
    ]),
  ];
  const histTable = {
    table: { headerRows: 1, widths: ["*", 65, 65, 65], body: histTableBody },
    layout: { hLineWidth: (i) => i === 1 ? 1 : 0.3, vLineWidth: () => 0, hLineColor: () => "#e5e7eb", paddingLeft: () => 0, paddingRight: () => 0 },
    margin: [0, 4, 0, 10],
  };

  // ─── 4. Route Supply/Demand table ─────────────────────────────────────────
  const STATUS_COLOR = {
    "Trips Outpace Drivers": "#fee2e2",
    "Balanced": "#d1fae5",
    "Drivers Outpace Trips": "#dbeafe",
  };
  // Deduplicate by routeId (trip_count & driver metrics share the same rank)
  const routeMap = {};
  metrics.filter((m) => m.section === "route_supply" && m.metricKey === "fd_route_trip_count").forEach((m) => {
    routeMap[m.priorValue] = {
      rank: m.priorValue, label: m.metricLabel.replace(" — Trips", ""),
      trips: m.value, status: m.insightText,
    };
  });
  metrics.filter((m) => m.section === "route_supply" && m.metricKey === "fd_route_drivers").forEach((m) => {
    if (routeMap[m.priorValue]) routeMap[m.priorValue].drivers = m.value;
  });
  metrics.filter((m) => m.section === "route_supply" && m.metricKey === "fd_route_ratio").forEach((m) => {
    if (routeMap[m.priorValue]) routeMap[m.priorValue].ratio = m.value;
  });
  const routeEntries = Object.values(routeMap).sort((a, b) => a.rank - b.rank);
  const routeTableBody = [
    [th("ROUTE"), th("TRIPS", "right"), th("ELIGIBLE DRIVERS", "right"), th("DRIVER/TRIP RATIO", "right"), th("STATUS")],
    ...routeEntries.map((r) => {
      const fill = STATUS_COLOR[r.status] || null;
      return [
        td(r.label, "left", false, fill),
        td(num(r.trips), "right", false, fill),
        td(num(r.drivers || 0), "right", false, fill),
        td((Number(r.ratio) || 0).toFixed(1) + "x", "right", true, fill),
        td(r.status || "—", "left", false, fill),
      ];
    }),
  ];
  const routeTable = routeEntries.length ? {
    table: { headerRows: 1, widths: ["*", 40, 70, 70, 100], body: routeTableBody },
    layout: { hLineWidth: (i) => i === 1 ? 1 : 0.3, vLineWidth: () => 0, hLineColor: () => "#e5e7eb", paddingLeft: () => 0, paddingRight: () => 0 },
    margin: [0, 4, 0, 10],
  } : { text: "No route data for today.", color: MUTED, fontSize: 9, margin: [0, 4, 0, 10] };

  // ─── 5. Needs Attention: unconverted trips ─────────────────────────────────
  const unconverted = metrics.filter((m) => m.section === "needs_attention" && m.metricKey === "fd_unconverted_trip")
    .sort((a, b) => a.priorValue - b.priorValue);
  const attnTripsBody = [
    [th("TRIP ID / ROUTE"), th("ELIGIBLE DRIVERS", "right"), th("ROUNDS / CHANNEL")],
    ...unconverted.map((m) => [
      td(m.metricLabel, "left"),
      td(num(m.value), "right"),
      td(m.insightText || "—"),
    ]),
  ];
  const unconvertedTable = unconverted.length ? {
    table: { headerRows: 1, widths: ["*", 80, 100], body: attnTripsBody },
    layout: { hLineWidth: (i) => i === 1 ? 1 : 0.3, vLineWidth: () => 0, hLineColor: () => "#e5e7eb", paddingLeft: () => 0, paddingRight: () => 0 },
    margin: [0, 4, 0, 10],
  } : { text: "All trips converted today.", color: UP, fontSize: 9, margin: [0, 4, 0, 10] };

  // ─── 6. Needs Attention: unreached drivers ─────────────────────────────────
  const unreached = metrics.filter((m) => m.section === "needs_attention" && m.metricKey === "fd_unreached_driver")
    .sort((a, b) => a.priorValue - b.priorValue);
  const attnDriverBody = [
    [th("DRIVER ID (truncated)"), th("TIMES SCORED", "right"), th("LAST NOTIFIED")],
    ...unreached.map((m) => [
      td(m.metricLabel, "left"),
      td(num(m.value), "right"),
      td(m.insightText || "never in 7d"),
    ]),
  ];
  const unreachedTable = unreached.length ? {
    table: { headerRows: 1, widths: ["*", 80, 100], body: attnDriverBody },
    layout: { hLineWidth: (i) => i === 1 ? 1 : 0.3, vLineWidth: () => 0, hLineColor: () => "#e5e7eb", paddingLeft: () => 0, paddingRight: () => 0 },
    margin: [0, 4, 0, 10],
  } : { text: "No eligible unreached drivers today.", color: MUTED, fontSize: 9, margin: [0, 4, 0, 10] };

  // ─── Section label helper ──────────────────────────────────────────────────
  const subLabel = (text) => ({
    columns: [
      { width: 5, canvas: [{ type: "rect", x: 0, y: 3, w: 5, h: 18, color: accent }] },
      { width: "*", margin: [9, 0, 0, 0], text, fontSize: 11.5, bold: true, color: INK },
    ],
    margin: [0, 6, 0, 3],
  });

  // ─── KPI summary row (headline cards) ─────────────────────────────────────
  const headlineKeys = [
    { key: "fd_matched_pool",  label: "Matched Pool",       unit: "count" },
    { key: "fd_algo_selected", label: "Selected by Algo",   unit: "count" },
    { key: "fd_notified",      label: "Notified",           unit: "count" },
    { key: "fd_converted",     label: "Converted",          unit: "count" },
    { key: "fd_notif_rate",    label: "Delivery Rate",      unit: "pct" },
    { key: "fd_tap_rate",      label: "Tap Rate",           unit: "pct" },
    { key: "fd_conv_rate",     label: "Conv Rate",          unit: "pct" },
  ];
  const kpiCard = (label, valStr, subtextStr) => ({
    stack: [
      { text: label.toUpperCase(), fontSize: 7, bold: true, color: MUTED, characterSpacing: 0.4, margin: [0, 0, 0, 2] },
      { text: valStr, fontSize: 18, bold: true, color: INK },
      { text: subtextStr || "", fontSize: 7.5, color: MUTED, margin: [0, 1, 0, 0] },
    ],
    margin: [8, 8, 8, 8],
    fillColor: LIGHT_BG,
    border: [false, false, false, false],
  });
  // Split into two rows of 4
  const kpiCards = headlineKeys.map((hk) => {
    const m = getM("headline", hk.key);
    const v = Number(m?.value || 0);
    const valStr = hk.unit === "pct" ? v.toFixed(1) + "%" : num(v);
    const insight = m?.insightText || "";
    return kpiCard(hk.label, valStr, insight);
  });
  const kpiRow = (cards) => ({
    table: { widths: cards.map(() => "*"), body: [cards] },
    layout: "noBorders",
    margin: [0, 0, 0, 8],
  });

  return {
    stack: [
      // KPI headline cards
      kpiRow(kpiCards.slice(0, 4)),
      kpiRow(kpiCards.slice(4)),

      // Funnel
      subLabel("Notification Funnel (Today / WTD / MTD)"),
      funnelTable,

      // Per-round
      subLabel("Funnel by Notification Round (Today)"),
      roundTable,

      // Fairness summary
      subLabel("Opportunity Fairness"),
      {
        table: {
          widths: ["*", 65, 65, 65],
          headerRows: 1,
          body: [
            [th("METRIC"), ...WIN_LBLS.map((l) => th(l, "right"))],
            [td("Gini Coefficient", "left", true), ...giniRow.map((v) => td(v.toFixed(3), "right", true))],
            [td("Unreached Drivers %"), ...unreachRow.map((v) => td(pct(v), "right"))],
            [td("Top-10% Share of Notifs"), ...top10Row.map((v) => td(pct(v), "right"))],
          ],
        },
        layout: { hLineWidth: (i) => i === 1 ? 1 : 0.3, vLineWidth: () => 0, hLineColor: () => "#e5e7eb", paddingLeft: () => 0, paddingRight: () => 0 },
        margin: [0, 4, 0, 6],
      },
      subLabel("Driver Notification Frequency Distribution"),
      histTable,

      // Route supply
      subLabel("Route Supply & Demand (Today — Top 25 Routes)"),
      { text: "🟢 Balanced (3–15x)   🔴 Trips Outpace Drivers (<3x)   🔵 Drivers Outpace Trips (>15x)", fontSize: 8, color: MUTED, margin: [0, 0, 0, 4] },
      routeTable,

      // Needs attention
      { text: "", pageBreak: "before" },
      subLabel("Needs Attention — Top Unconverted Trips (Today)"),
      unconvertedTable,
      subLabel("Needs Attention — Top Eligible Drivers Never Reached (Today)"),
      unreachedTable,
    ],
  };
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  // MERGED=true → the merged Business Report; PRODUCT=true → the Product Report;
  // LEAD=true → the Lead Model Report; otherwise the plain daily layout.
  const cfg = process.env.PRODUCT === "true" ? PRODUCT_CFG
    : process.env.LEAD === "true" ? LEAD_CFG
    : process.env.FLOW === "true" ? FLOW_CFG
    : process.env.MERGED === "true" ? MERGED_CFG : undefined;
  try {
    await renderPdf(reportDate, undefined, cfg);
  } catch (e) {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { renderPdf, MERGED_CFG, PRODUCT_CFG, LEAD_CFG, FLOW_CFG };
