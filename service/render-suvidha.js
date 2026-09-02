// Suvidha-only PDF report — reads the same reporting.* tables as the merged report,
// but filters to Suvidha-related metrics only. Produces a focused report with:
//   Cover → Prev Day KPIs → MTD KPIs → YTD KPIs → Suvidha Revenue (3-grain charts)
//   → Per-Service Breakdown → Wallet Suvidha Consumption → Unique Suvidha Drivers → Disclaimer
//
//   REPORT_DATE=YYYY-MM-DD   override the report day (default: yesterday IST)
// Output: ./out/suvidha-report-<date>.pdf
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const pdfmake = require("pdfmake");
const {
  query, yesterdayIST, addDays, addMonths, pctDelta,
  formatWeekLabel, formatMonthLabel, weekStartMonday, monthStart,
} = require("../reports/lib");
const {
  areaBasicChart, miniTrendChart, fmtShort,
} = require("./charts");
const { SERVICES, SERVICE_LABELS } = require("../reports/suvidha-per-service");

// --- fonts (same as render.js) ---
const FONT_DIR = path.join(__dirname, "fonts");
pdfmake.setFonts({
  Ubuntu: {
    normal: path.join(FONT_DIR, "Ubuntu-R.ttf"),
    bold: path.join(FONT_DIR, "Ubuntu-B.ttf"),
    italics: path.join(FONT_DIR, "Ubuntu-RI.ttf"),
    bolditalics: path.join(FONT_DIR, "Ubuntu-BI.ttf"),
  },
});
pdfmake.setLocalAccessPolicy((p) => p.startsWith(FONT_DIR));
pdfmake.setUrlAccessPolicy(() => false);

// --- brand palette (matches render.js) ---
const INDIGO = "#1E104E";
const PLUM = "#452E5A";
const CORAL = "#FF653F";
const GOLD = "#FFC85C";
const INK = INDIGO;
const MUTED = "#6b7280";
const UP = "#16a34a";
const DOWN = "#dc2626";
const ALERT = CORAL;

const CW_NAVY = INDIGO;
const CW_YELLOW = GOLD;
const CW_TAGLINE = "#B9A9D6";
const CW_WHITE = "#FFFFFF";
const PAGE_W_PT = 595.28;

// Grain colours
const GRAIN_DAILY = CORAL;
const GRAIN_WEEKLY = INDIGO;
const GRAIN_MONTHLY = "#E0A21A";
const GRAIN_PARTIAL = PLUM;

const SUVIDHA_ACCENT = "#ea580c";  // orange — matches the suvidha section in render.js

// Green "double tick" (✓✓) badge — marks a KPI card as manually validated. Drawn as an SVG
// (two overlapping check marks), NOT a font glyph, so it renders regardless of whether the
// Ubuntu TTF carries U+2713.
const VALIDATED_TICK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="11" viewBox="0 0 16 11">' +
  '<path d="M1 5.5 L4 8.5 L9 2" fill="none" stroke="#16a34a" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M6 5.5 L9 8.5 L14.5 2" fill="none" stroke="#16a34a" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>';

// KPI metricKeys shown with the validated double-tick badge, grouped below by the section they
// appear in. The badge is read by key, so a metric picks it up on the Prev Day, MTD and YTD
// pages alike. Whole sections are validated except Request Count, where Challan Check and
// State Tax Check are still unverified.
const VALIDATED_KEYS = new Set([
  // Collection
  "suvidha_total_collection",
  "suvidha_govt_amount_collection",
  "suvidha_revenue_collection",
  "suvidha_direct_collection",
  "suvidha_direct_taxes",
  "suvidha_direct_challan",
  "suvidha_direct_challan_check",
  // Wallet
  "suvidha_consumption",
  "suvidha_border_tax_wallet",
  "suvidha_state_tax_check_wallet",
  // Revenue
  "suvidha_total_revenue",
  "suvidha_taxes_revenue",
  "suvidha_challan_revenue",
  "suvidha_tax",
  // Request Count
  "suvidha_total_requests",
  "suvidha_taxes_requests",
  "suvidha_challan_payment_requests",
  "suvidha_state_tax_payment_requests",
  // Unique Drivers
  "unique_suvidha_drivers",
  "suvidha_repeat_drivers_30d",
  "suvidha_repeat_drivers_90d",
  "suvidha_repeat_drivers_lifetime",
]);

// --- formatting ---
const num = (v) => Math.round(Number(v) || 0).toLocaleString("en-IN");
const fmtValue = (v, unit) => {
  if (unit === "months") return (Number(v) || 0).toFixed(1) + " mo";
  return (unit === "inr" ? "₹" : "") + num(v);
};

function deltaText(pct) {
  if (pct == null) return { text: "— ", color: MUTED };
  const p = Number(pct);
  return {
    text: `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`,
    color: p >= 0 ? UP : DOWN,
  };
}

function prettyDate(dateStr) {
  return new Date(dateStr + "T00:00:00Z").toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });
}

function getPriorMonthMatchingDay(dateStr) {
  const d = new Date(dateStr + "T00:00:00Z");
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const prevDate = new Date(Date.UTC(year, month - 1, 1));
  const prevYear = prevDate.getUTCFullYear();
  const prevMonth = prevDate.getUTCMonth();
  const lastDayOfPrevMonth = new Date(Date.UTC(prevYear, prevMonth + 1, 0)).getUTCDate();
  const targetDay = Math.min(day, lastDayOfPrevMonth);
  return `${prevYear}-${String(prevMonth + 1).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`;
}

function sumRange(valMap, startStr, endStr) {
  let sum = 0;
  let cur = startStr;
  while (cur <= endStr) {
    if (valMap[cur] !== undefined) sum += valMap[cur];
    cur = addDays(cur, 1);
  }
  return sum;
}

// --- KPI card building blocks (mirrors render.js) ---

const NB_CARD_LAYOUT = {
  hLineWidth: (i, node) => (i === node.table.body.length ? 2.6 : 1.3),
  vLineWidth: (i, node) => (i === node.table.widths.length ? 2.6 : 1.3),
  hLineColor: () => "#0a0a0a",
  vLineColor: () => "#0a0a0a",
  paddingLeft: () => 8, paddingTop: () => 7,
  paddingRight: () => 8, paddingBottom: () => 7,
};

function kpiCard(m) {
  if (m.metricKey === null) return null;
  const third = m.subtitle != null
    ? { text: m.subtitle, fontSize: 8, color: MUTED, italics: true }
    : (() => {
      const d = deltaText(m.pctDelta);
      return { text: d.text, fontSize: 8, color: d.color };
    })();
  const labelText = {
    text: m.metricLabel.toUpperCase(), fontSize: 7, bold: true,
    color: m.accent || SUVIDHA_ACCENT, characterSpacing: 0.4,
  };
  // Validated cards get the green double-tick to the right of the label.
  const labelNode = m.validated
    ? {
      columns: [
        { width: "*", ...labelText },
        { width: "auto", svg: VALIDATED_TICK_SVG, width: 13, margin: [3, 0.5, 0, 0] },
      ],
      columnGap: 0,
    }
    : labelText;
  return {
    stack: [
      labelNode,
      {
        text: m.compact ? (m.unit === "inr" ? "₹" : "") + fmtShort(m.value) : fmtValue(m.value, m.unit),
        fontSize: 15, bold: true, color: INK, margin: [0, 3, 0, 1],
      },
      third,
    ],
    fillColor: "#FFFFFF",
  };
}

function kpiGrid(cards) {
  const emptyCard = { metricKey: null };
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

function groupHeading(title, color) {
  return {
    columns: [
      { width: 13, canvas: [{ type: "rect", x: 0, y: 1, w: 9, h: 9, color: color || SUVIDHA_ACCENT }] },
      { width: "*", text: title.toUpperCase(), fontSize: 10, bold: true, color: color || SUVIDHA_ACCENT, characterSpacing: 0.6 },
    ],
    margin: [0, 8, 0, 5],
  };
}

// --- Suvidha KPI definitions ---

// The Prev Day / MTD / YTD pages share one structure: four subsections — Collection,
// Revenue, Request Count, Unique Drivers — each rendered under its own group header.
//
// Request-count metrics (suvidha_*_requests) are emitted by reports/suvidha.js as 'count'-unit
// breakdown rows; the request-count subsection below reads them by key.
const REQUEST_COUNT_ITEMS = [
  { key: "suvidha_total_requests", label: "Total Requests" },
  { key: "suvidha_taxes_requests", label: "Taxes Requests" },
  { key: "suvidha_challan_check_requests", label: "Challan Check" },
  { key: "suvidha_state_tax_check_requests", label: "State Tax Check" },
  { key: "suvidha_challan_payment_requests", label: "Challan Payment" },
  { key: "suvidha_state_tax_payment_requests", label: "State Tax Payment" },
];

// Refund metrics (suvidha_refunds) — refund events and gross rupees returned, per service.
// Same list drives the Prev Day, MTD and YTD pages, so a card reads identically on all three.
// "Refund requests" counts refund EVENTS: one wallet refund credit, one refunded gateway payment,
// or — for challan — one refunded sub-challan (a parent request can refund several independently).
const REFUND_ITEMS = [
  { key: "suvidha_refund_requests", label: "Total Refund Requests" },
  { key: "suvidha_border_tax_refund_requests", label: "Border Tax Refund Requests" },
  { key: "suvidha_challan_refund_requests", label: "Challan Refund Requests" },
  { key: "suvidha_state_tax_refund_requests", label: "State Tax Refund Requests" },
  { key: "suvidha_puc_refund_requests", label: "PUC Refund Requests" },
  { key: "suvidha_refund_amount", label: "Total Refund Amount" },
];

// Prev Day subsections — items carry their own reportName (metrics span several modules).
const SUVIDHA_KPIS = [
  {
    title: "Collection", items: [
      { reportName: "suvidha", key: "suvidha_total_collection", label: "Total Collection" },
      { reportName: "suvidha", key: "suvidha_govt_amount_collection", label: "Suvidha Govt Amount Collection" },
      { reportName: "suvidha", key: "suvidha_revenue_collection", label: "Suvidha Revenue Collection" },
      { reportName: "suvidha", key: "suvidha_direct_collection", label: "Suvidha Direct Collection" },
      { reportName: "suvidha", key: "suvidha_direct_taxes", label: "Direct Taxes" },
      { reportName: "suvidha", key: "suvidha_direct_challan", label: "Direct Challan" },
      { reportName: "suvidha", key: "suvidha_direct_challan_check", label: "Direct Challan Check" },
    ],
  },
  {
    title: "Wallet", items: [
      { reportName: "consumption", key: "suvidha_consumption", label: "Wallet Suvidha Consumption" },
      { reportName: "consumption", key: "suvidha_border_tax_wallet", label: "Border Tax Wallet" },
      { reportName: "consumption", key: "suvidha_state_tax_check_wallet", label: "State Tax Check Wallet" },
      { reportName: "consumption", key: "suvidha_challan_check_wallet", label: "Challan Check Wallet" },
    ],
  },
  {
    title: "Revenue", items: [
      { reportName: "suvidha", key: "suvidha_total_revenue", label: "Total Suvidha Revenue" },
      { reportName: "suvidha", key: "suvidha_taxes_revenue", label: "Taxes Revenue" },
      { reportName: "suvidha", key: "suvidha_challan_revenue", label: "Challan Revenue" },
      { reportName: "suvidha", key: "suvidha_tax", label: "Suvidha Govt Amount Paid" },
    ],
  },
  {
    title: "Suvidha Request Count",
    items: REQUEST_COUNT_ITEMS.map((it) => ({ reportName: "suvidha", ...it })),
  },
  {
    title: "Refunds",
    items: REFUND_ITEMS.map((it) => ({ reportName: "suvidha_refunds", ...it })),
  },
  {
    title: "Unique Drivers", items: [
      { reportName: "value_drivers", key: "unique_suvidha_drivers", label: "Unique Suvidha Drivers" },
      { reportName: "value_drivers", key: "suvidha_repeat_drivers_30d", label: "Repeat (Last 30 Days)" },
      { reportName: "value_drivers", key: "suvidha_repeat_drivers_90d", label: "Repeat (Last 90 Days)" },
      { reportName: "value_drivers", key: "suvidha_repeat_drivers_lifetime", label: "Repeat (Lifetime)" },
    ],
  },
];

// MTD / YTD subsections — same four groups, but every metric comes from a single
// progress report (month_progress / year_progress). Only keys those reports actually emit.
const PROGRESS_SECTIONS = [
  {
    title: "Collection", items: [
      { key: "suvidha_total_collection", label: "Total Collection" },
      { key: "suvidha_govt_amount_collection", label: "Suvidha Govt Amount Collection" },
      { key: "suvidha_revenue_collection", label: "Suvidha Revenue Collection" },
      { key: "suvidha_direct_collection", label: "Suvidha Direct Collection" },
      { key: "suvidha_direct_taxes", label: "Direct Taxes" },
      { key: "suvidha_direct_challan", label: "Direct Challan" },
      { key: "suvidha_direct_challan_check", label: "Direct Challan Check" },
    ],
  },
  {
    title: "Wallet", items: [
      { key: "suvidha_consumption", label: "Wallet Suvidha Consumption" },
      { key: "suvidha_border_tax_wallet", label: "Border Tax Wallet" },
      { key: "suvidha_state_tax_check_wallet", label: "State Tax Check Wallet" },
      { key: "suvidha_challan_check_wallet", label: "Challan Check Wallet" },
    ],
  },
  {
    title: "Revenue", items: [
      { key: "suvidha_total_revenue", label: "Total Suvidha Revenue" },
      { key: "suvidha_taxes_revenue", label: "Taxes Revenue" },
      { key: "suvidha_challan_revenue", label: "Challan Revenue" },
      { key: "suvidha_tax", label: "Suvidha Govt Amount Paid" },
    ],
  },
  { title: "Suvidha Request Count", items: REQUEST_COUNT_ITEMS },
  { title: "Refunds", items: REFUND_ITEMS },
  {
    title: "Unique Drivers", items: [
      { key: "unique_suvidha_drivers", label: "Unique Suvidha Drivers" },
    ],
  },
];

// Chart sections (primary metrics with multi-grain trends)
const CHART_SECTIONS = [
  {
    reportName: "suvidha",
    title: "Suvidha Revenue",
    color: SUVIDHA_ACCENT,
    charts: [
      { key: "suvidha_total_revenue", label: "Total Suvidha Revenue", desc: "Suvidha service-charge revenue — taxes + challan" },
      { key: "suvidha_taxes_revenue", label: "Taxes Revenue", desc: "Non-challan services (Border Tax, PUC, etc.)" },
      { key: "suvidha_challan_revenue", label: "Challan Revenue", desc: "Challan Requests (current + legacy app) + Challan Check" },
      { key: "suvidha_total_collection", label: "Total Collection", desc: "Full transaction amount (govt fees + service charge)" },
    ],
  },
  {
    reportName: "consumption",
    title: "Wallet Suvidha Consumption",
    color: "#4f46e5",
    charts: [
      { key: "suvidha_consumption", label: "Suvidha Wallet Consumption", desc: "Wallet debits for Suvidha services" },
    ],
  },
];

// --- Data fetching ---

async function fetchSuvidhaData(reportDate) {
  // All daily metrics for Suvidha-related reports
  const relevantReports = ["suvidha", "suvidha_per_service", "suvidha_agents", "suvidha_refunds", "border_tax_requests", "challan_analytics", "consumption", "value_drivers", "month_progress", "year_progress"];
  const reportFilter = relevantReports.map((r) => `'${r}'`).join(",");

  const metrics = await query(
    "SELECT reportName, section, metricKey, metricLabel, value, priorValue, pctDelta, " +
    "unit, insightText, expectedLow, expectedHigh, inRange " +
    "FROM `bwi-cabswalle.reporting.ReportMetrics` WHERE reportDate = DATE(@d) " +
    `AND reportName IN (${reportFilter}) ` +
    "ORDER BY reportName, section, metricKey",
    { d: reportDate },
  );

  const series = await query(
    "SELECT reportName, seriesKey, CAST(pointDate AS STRING) AS pointDate, value, kind " +
    "FROM `bwi-cabswalle.reporting.ReportTimeseries` WHERE reportDate = DATE(@d) " +
    `AND reportName IN (${reportFilter}) ORDER BY pointDate`,
    { d: reportDate },
  );

  // Weekly and monthly trends (latest complete period)
  const horizon = (table) => query(
    "SELECT seriesKey, CAST(pointDate AS STRING) AS pointDate, value FROM `bwi-cabswalle.reporting." + table +
    "` WHERE reportDate = (SELECT MAX(reportDate) FROM `bwi-cabswalle.reporting." + table + "`) " +
    "AND reportName = 'suvidha' ORDER BY pointDate");

  const [wk, mo] = await Promise.all([
    horizon("ReportTimeseriesWeekly"),
    horizon("ReportTimeseriesMonthly"),
  ]);

  const group = (rows) => rows.reduce((m, r) => {
    (m[r.seriesKey] = m[r.seriesKey] || []).push({ pointDate: r.pointDate, value: Number(r.value) || 0 });
    return m;
  }, {});
  const wkIdx = group(wk);
  const moIdx = group(mo);

  // WTD / MTD partials (from daily timeseries)
  const partials = series.filter((s) => s.kind === "wtd" || s.kind === "mtd");
  const wtdMap = {};
  const mtdMap = {};
  for (const r of partials) {
    (r.kind === "wtd" ? wtdMap : mtdMap)[r.seriesKey] = Number(r.value) || 0;
  }

  // Compute progressMap (WTD/MTD) for breakdown table — same pattern as render.js
  const monthStartDay = monthStart(reportDate);
  const weekStart = weekStartMonday(reportDate);
  const prevWeekStart = addDays(weekStart, -7);
  const prevWeekEnd = addDays(reportDate, -7);
  const priorMonthMatchingDay = getPriorMonthMatchingDay(reportDate);
  const prevMonthStartDay = monthStart(addMonths(reportDate, -1));
  const historyStart = prevMonthStartDay;

  const history = await query(
    "SELECT reportName, metricKey, CAST(reportDate AS STRING) AS rDate, value " +
    "FROM `bwi-cabswalle.reporting.ReportMetrics` " +
    "WHERE reportDate BETWEEN DATE(@start) AND DATE(@d) " +
    `AND reportName IN (${reportFilter})`,
    { start: historyStart, d: reportDate }
  );

  const historyMap = {};
  for (const row of history) {
    const ck = row.reportName + "||" + row.metricKey;
    if (!historyMap[ck]) historyMap[ck] = [];
    historyMap[ck].push({ rDate: row.rDate, value: Number(row.value) || 0 });
  }

  const progressMap = {};
  for (const ck of Object.keys(historyMap)) {
    const valMap = {};
    for (const pt of historyMap[ck]) valMap[pt.rDate] = pt.value;
    const wtdVal = sumRange(valMap, weekStart, reportDate);
    const priorWtdVal = sumRange(valMap, prevWeekStart, prevWeekEnd);
    const mtdVal = sumRange(valMap, monthStartDay, reportDate);
    const priorMtdVal = sumRange(valMap, prevMonthStartDay, priorMonthMatchingDay);
    progressMap[ck] = {
      wtd: wtdVal,
      wtdDelta: pctDelta(wtdVal, priorWtdVal),
      mtd: mtdVal,
      mtdDelta: pctDelta(mtdVal, priorMtdVal),
    };
  }

  return { metrics, series, wkIdx, moIdx, wtdMap, mtdMap, progressMap };
}

// --- Document builder ---

function buildDoc(data, reportDate) {
  const { metrics, series, wkIdx, moIdx, wtdMap, mtdMap, progressMap } = data;

  const emptyCard = { metricKey: null, metricLabel: "", value: null, priorValue: null, pctDelta: null, unit: "" };

  // Find a metric by reportName + metricKey
  const findMetric = (rn, key) => metrics.find((m) => m.reportName === rn && m.metricKey === key);

  // --- Cover page ---
  const content = [
    {
      absolutePosition: { x: 0, y: 0 },
      canvas: [
        { type: "rect", x: 0, y: 0, w: PAGE_W_PT, h: 842, color: CW_NAVY },
        { type: "rect", x: 0, y: 836, w: PAGE_W_PT, h: 6, color: CW_YELLOW },
        { type: "rect", x: 50, y: 480, w: 120, h: 3, color: CW_YELLOW },
      ],
    },
    {
      absolutePosition: { x: 50, y: 120 },
      text: [
        { text: "Cabs", color: CW_YELLOW, fontSize: 56, bold: true },
        { text: "Wale", color: CW_WHITE, fontSize: 56, bold: true },
      ],
    },
    {
      absolutePosition: { x: 52, y: 180 },
      text: "Outstation Travel, Reimagined.",
      fontSize: 11, color: CW_TAGLINE, italics: true,
    },
    {
      absolutePosition: { x: 50, y: 420 },
      text: "SUVIDHA REPORT",
      fontSize: 48, bold: true, color: CW_WHITE,
    },
    {
      absolutePosition: { x: 50, y: 510 },
      text: prettyDate(reportDate),
      fontSize: 16, color: CW_TAGLINE,
    },
    { text: "", pageBreak: "after" },
  ];

  // --- Index page ---
  const indexBody = [
    [
      { text: "SECTION", fontSize: 9, bold: true, color: INK, characterSpacing: 0.4 },
      { text: "", fontSize: 9, bold: true },
      { text: "PAGE", fontSize: 9, bold: true, color: INK, characterSpacing: 0.4, alignment: "right" },
    ],
    [
      { text: "Prev Day Metrics", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-key-metrics", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Month-to-Date Progress", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-month", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Year-to-Date", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-year", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Suvidha Revenue Charts", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-sec-suvidha-revenue", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Per-Service Breakdown", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-sec-per-service", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Wallet Suvidha Consumption", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-sec-wallet-consumption", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Unique Suvidha Drivers", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-sec-unique-drivers", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Border Tax Requests", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-sec-border-tax-requests", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Challan Analytics", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-sec-challan-analytics", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
    [
      { text: "Agent Performance", color: INK, fontSize: 10, bold: true },
      { text: " . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . ", color: MUTED, fontSize: 10, alignment: "right", margin: [0, 0, 5, 0] },
      { pageReference: "pb-sec-agent-performance", color: INK, fontSize: 10, bold: true, alignment: "right" },
    ],
  ];

  content.push(
    ...pageHeading("INDEX", "Report Directory", prettyDate(reportDate)),
    { text: "", margin: [0, 10, 0, 10] },
    {
      table: {
        widths: ["auto", "*", 30],
        body: indexBody,
      },
      layout: {
        hLineWidth: (i) => (i === 1 ? 1.2 : 0),
        vLineWidth: () => 0,
        hLineColor: () => INK,
        paddingLeft: () => 0, paddingRight: () => 0,
        paddingTop: () => 6, paddingBottom: () => 6,
      },
      margin: [12, 10, 12, 10],
    },
    { text: "", pageBreak: "after" },
  );

  // --- Prev Day KPIs page ---
  content.push(
    ...pageHeading("KEY METRICS", "Prev Day Metrics", prettyDate(reportDate), "pb-key-metrics"),
    { text: "*Note: All revenue figures are GST-excluded.", fontSize: 8, color: MUTED, italics: true, margin: [0, 0, 0, 10] },
  );

  for (const group of SUVIDHA_KPIS) {
    const cards = group.items.map((def) => {
      const found = findMetric(def.reportName, def.key);
      return found
        ? { ...found, metricLabel: def.label, accent: SUVIDHA_ACCENT, validated: VALIDATED_KEYS.has(def.key) }
        : emptyCard;
    });
    content.push({
      unbreakable: true,
      stack: [groupHeading(group.title, SUVIDHA_ACCENT), kpiGrid(cards)],
    });
  }

  // --- Month-to-Date page ---
  const monthName = new Date(reportDate + "T00:00:00Z").toLocaleDateString("en-GB", {
    month: "long", year: "numeric", timeZone: "UTC",
  });
  content.push(
    ...pageHeading("MONTH-TO-DATE PROGRESS", monthName, "Cumulative · to report date", "pb-month"),
  );
  // Build the four progress subsections (Collection / Revenue / Request Count / Unique Drivers)
  // from a single progress report. Money cards show compact ₹; count cards show exact integers.
  const progressCards = (items, reportName, subtitle) => items.map((def) => {
    const found = metrics.find((m) => m.reportName === reportName && m.metricKey === def.key);
    return found
      ? { ...found, metricLabel: def.label, accent: SUVIDHA_ACCENT, subtitle, compact: found.unit === "inr", validated: VALIDATED_KEYS.has(def.key) }
      : emptyCard;
  });
  for (const sec of PROGRESS_SECTIONS) {
    content.push({
      unbreakable: true,
      stack: [groupHeading(sec.title, SUVIDHA_ACCENT), kpiGrid(progressCards(sec.items, "month_progress", "month-to-date"))],
    });
  }

  // --- Year-to-Date page ---
  const yd = new Date(reportDate + "T00:00:00Z");
  const fyStart = yd.getUTCMonth() >= 3 ? yd.getUTCFullYear() : yd.getUTCFullYear() - 1;
  const fyLabel = `FY ${fyStart}–${String(fyStart + 1).slice(2)}`;
  content.push(
    ...pageHeading("YEAR-TO-DATE", fyLabel, `Financial year from 1 April ${fyStart}`, "pb-year"),
  );
  for (const sec of PROGRESS_SECTIONS) {
    content.push({
      unbreakable: true,
      stack: [groupHeading(sec.title, SUVIDHA_ACCENT), kpiGrid(progressCards(sec.items, "year_progress", "year-to-date"))],
    });
  }

  // --- Helper: styled sub-section header ---
  const blockHeader = (label, desc, color) => ({
    columns: [
      { width: 5, canvas: [{ type: "rect", x: 0, y: 3, w: 5, h: 22, color: color || SUVIDHA_ACCENT }] },
      {
        width: "*", margin: [9, 0, 0, 0], stack: [
          { text: label, fontSize: 12.5, bold: true, color: INK },
          { text: desc ? desc : "", fontSize: 7.5, color: MUTED, margin: [0, 1, 0, 0] },
        ],
      },
    ],
    margin: [0, 5, 0, 3],
  });

  const lab = (t) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, margin: [0, 0, 0, 1] });

  const cell = (v, unit) => (v == null ? "—" : unit === "inr" ? "₹" + fmtShort(v) : num(v));

  // Numbers row: PREV DAY / THIS WEEK / THIS MONTH
  const numbersRow = (reportName, key, unit) => {
    const m = findMetric(reportName, key) || {};
    const prog = progressMap[reportName + "||" + key] || { wtd: null, wtdDelta: null, mtd: null, mtdDelta: null };
    const kpi = (l, v, pct) => {
      const d = deltaText(pct);
      return {
        width: "*", stack: [
          { text: l, fontSize: 7, color: MUTED, characterSpacing: 0.3 },
          { text: cell(v, unit), fontSize: 13, bold: true, color: INK, margin: [0, 1, 0, 0] },
          { text: d.text, fontSize: 7.5, color: d.color },
        ],
      };
    };
    return {
      columns: [
        kpi("PREV DAY", m.value, m.pctDelta),
        kpi("THIS WEEK", prog.wtd, prog.wtdDelta),
        kpi("THIS MONTH", prog.mtd, prog.mtdDelta),
      ], columnGap: 16, margin: [14, 1, 0, 3],
    };
  };

  // --- Suvidha Revenue charts section ---
  content.push({
    table: {
      widths: ["*"], body: [[{
        id: "pb-sec-suvidha-revenue",
        text: "SUVIDHA REVENUE", color: "#FFFFFF", bold: true, fontSize: 13,
        fillColor: SUVIDHA_ACCENT, margin: [10, 6, 10, 6], characterSpacing: 0.5,
      }]],
    },
    layout: "noBorders",
    id: "pb-band-suvidha-revenue",
    margin: [0, 0, 0, 8],
  });

  // Headline metrics for suvidha section
  const suvHeadOrder = ["suvidha_total_collection", "suvidha_total_revenue", "suvidha_taxes_revenue", "suvidha_challan_revenue"];
  const suvHeadline = suvHeadOrder.map((k) => findMetric("suvidha", k)).filter(Boolean);
  if (suvHeadline.length) {
    const byKey = {};
    metrics.filter((m) => m.reportName === "suvidha").forEach((m) => { byKey[m.metricKey] = m; });
    content.push({
      columns: suvHeadline.map((m) => {
        const d = deltaText(m.pctDelta);
        const lines = [
          { text: m.metricLabel, fontSize: 10, bold: true, color: INK },
        ];
        const gross = byKey[m.metricKey.replace("_revenue", "_gross")];
        if (gross && gross.metricKey !== m.metricKey) {
          lines.push({
            text: `including GST: ${fmtValue(gross.value, gross.unit)}`,
            fontSize: 7, color: MUTED, margin: [0, 1, 0, 0],
          });
        }
        lines.push(
          { text: fmtValue(m.value, m.unit), fontSize: 22, bold: true, color: INK, margin: [0, 2, 0, 1] },
          { text: d.text + " vs prev day", fontSize: 9, color: d.color },
        );
        return { stack: lines };
      }),
      columnGap: 24,
      margin: [12, 0, 0, 8],
    });
  }

  // Suvidha revenue charts (multi-grain: weekly hero + daily/monthly pair)
  for (const cs of CHART_SECTIONS[0].charts) {
    const daily = series
      .filter((s) => s.reportName === "suvidha" && s.seriesKey === cs.key && (s.kind == null || s.kind === "actual"))
      .map((s) => ({ pointDate: s.pointDate, value: s.value }))
      .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));

    const wk = wkIdx[cs.key] || [];
    const mo = moIdx[cs.key] || [];

    const isWeekComplete = new Date(reportDate + "T00:00:00Z").getUTCDay() === 0;
    const isMonthComplete = monthStart(addDays(reportDate, 1)) !== monthStart(reportDate);

    const prog = progressMap["suvidha||" + cs.key] || {};
    const wtd = !isWeekComplete && prog.wtd !== undefined ? prog.wtd : (wtdMap[cs.key] != null ? wtdMap[cs.key] : undefined);
    const mtd = !isMonthComplete && prog.mtd !== undefined ? prog.mtd : (mtdMap[cs.key] != null ? mtdMap[cs.key] : undefined);

    content.push({
      stack: [
        blockHeader(cs.label, cs.desc, SUVIDHA_ACCENT),
        numbersRow("suvidha", cs.key, "inr"),
        ...(cs.key === 'suvidha_total_collection' ? [{
          text: [
            { text: "Wallet Paid (Border Tax): ", color: MUTED },
            { text: cell(findMetric("consumption", "suvidha_border_tax_wallet")?.value, "inr"), color: INK, bold: true },
            { text: "  |  Wallet Paid (Challan Check): ", color: MUTED },
            { text: cell(findMetric("consumption", "suvidha_challan_check_wallet")?.value, "inr"), color: INK, bold: true },
          ],
          fontSize: 8,
          margin: [14, 0, 0, 8]
        }] : []),
        lab("WEEKLY · last 7 weeks"),
        {
          svg: miniTrendChart(wk, {
            width: 515, height: 135, color: GRAIN_WEEKLY, partialColor: GRAIN_PARTIAL, labelColor: INK, xLabelFormatter: formatWeekLabel,
            partial: wtd != null ? { value: wtd, label: "now" } : null,
          }), width: 515,
        },
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: "#000" }], margin: [0, 4, 0, 4] },
        {
          columns: [
            {
              width: 247, stack: [lab("DAILY · last 7 days"),
              { svg: miniTrendChart(daily, { width: 247, height: 120, color: GRAIN_DAILY, labelColor: INK, gridRight: 18, gridLeft: 2, gridTop: 14, gridBottom: 16 }), width: 247 }],
            },
            { width: 1, canvas: [{ type: "line", x1: 0, y1: 0, x2: 0, y2: 133, lineWidth: 1, lineColor: "#000" }] },
            {
              width: 247, stack: [lab("MONTHLY · last 7 months"),
              {
                svg: miniTrendChart(mo, {
                  width: 247, height: 120, color: GRAIN_MONTHLY, partialColor: GRAIN_PARTIAL, labelColor: INK, xLabelFormatter: formatMonthLabel,
                  partial: mtd != null ? { value: mtd, label: "now" } : null, denseX: true, gridRight: 20, gridLeft: 2, gridTop: 14, gridBottom: 16,
                }), width: 247,
              }],
            },
          ], columnGap: 9, margin: [0, 0, 0, 0],
        },
      ],
      margin: [12, 2, 0, 0],
      unbreakable: true,
    });
  }

  // --- Per-Service Breakdown section ---
  content.push({
    table: {
      widths: ["*"], body: [[{
        id: "pb-sec-per-service",
        text: "PER-SERVICE BREAKDOWN", color: "#FFFFFF", bold: true, fontSize: 13,
        fillColor: SUVIDHA_ACCENT, margin: [10, 6, 10, 6], characterSpacing: 0.5,
      }]],
    },
    layout: "noBorders",
    id: "pb-band-per-service",
    margin: [0, 0, 0, 8],
  });

  // Per-service table: PREV DAY / THIS WEEK / THIS MONTH
  const perServiceMetrics = metrics.filter((m) => 
    m.reportName === "suvidha_per_service" && 
    m.section === "headline" && 
    SERVICES.some((svc) => m.metricKey === `svc_${svc}_revenue`)
  );
  if (perServiceMetrics.length) {
    const hdr = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al, border: [false, false, false, true] });
    const valCell = (v, unit, pct) => {
      const d = deltaText(pct);
      return {
        stack: [
          { text: cell(v, unit), fontSize: 10, bold: true, color: INK, alignment: "right" },
          { text: d.text, fontSize: 6.5, color: d.color, alignment: "right" },
        ],
      };
    };

    const getProgress = (key) => progressMap["suvidha_per_service||" + key] || { wtd: null, wtdDelta: null, mtd: null, mtdDelta: null };

    content.push({
      table: {
        widths: ["*", "auto", "auto", "auto"],
        body: [
          [hdr("SERVICE", "left"), hdr("PREV DAY", "right"), hdr("THIS WEEK", "right"), hdr("THIS MONTH", "right")],
          ...perServiceMetrics
            .sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0))
            .map((m) => {
              const prog = getProgress(m.metricKey);
              return [
                { text: m.metricLabel, fontSize: 10, color: INK, margin: [0, 3, 0, 0] },
                valCell(m.value, m.unit, m.pctDelta),
                valCell(prog.wtd, m.unit, prog.wtdDelta),
                valCell(prog.mtd, m.unit, prog.mtdDelta),
              ];
            }),
        ],
      },
      layout: {
        hLineWidth: (i) => (i === 1 ? 1.2 : 0), vLineWidth: () => 0, hLineColor: () => SUVIDHA_ACCENT,
        paddingLeft: (i) => (i === 0 ? 0 : 14), paddingRight: () => 0, paddingTop: () => 4, paddingBottom: () => 4,
      },
      margin: [12, 0, 0, 3],
    });
    content.push({
      text: [
        { text: "How to read.  ", bold: true, color: INK },
        { text: "PREV DAY", bold: true, color: INK }, " is the latest single day.  ",
        { text: "THIS WEEK", bold: true, color: INK }, " and ",
        { text: "THIS MONTH", bold: true, color: INK }, " are running totals so far — week- and month-to-date.  The small ",
        { text: "%", bold: true, color: INK }, " beneath each figure is its change versus the previous day, week or month.",
      ],
      fontSize: 7, color: MUTED, lineHeight: 1.25, margin: [12, 1, 0, 8],
    });
  }

  // Per-service trend charts (daily mini charts)
  const perServiceSeries = series.filter((s) => s.reportName === "suvidha_per_service" && (s.kind == null || s.kind === "actual"));

  for (const svc of SERVICES) {
    const key = `svc_${svc}_revenue`;
    const pts = perServiceSeries
      .filter((s) => s.seriesKey === key)
      .map((s) => ({ pointDate: s.pointDate, value: Number(s.value) || 0 }))
      .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));

    if (pts.length) {
      const m = findMetric("suvidha_per_service", key) || {};
      content.push({
        stack: [
          blockHeader(SERVICE_LABELS[svc], `Revenue trend (pre-GST) — ${SERVICE_LABELS[svc]}`, SUVIDHA_ACCENT),
          {
            columns: [
              {
                width: "*", stack: [
                  { text: "PREV DAY", fontSize: 7, color: MUTED, characterSpacing: 0.3 },
                  { text: cell(m.value, "inr"), fontSize: 13, bold: true, color: INK, margin: [0, 1, 0, 0] },
                  { text: deltaText(m.pctDelta).text, fontSize: 7.5, color: deltaText(m.pctDelta).color },
                ],
              },
            ], margin: [14, 1, 0, 3],
          },
          { svg: miniTrendChart(pts, { width: 515, height: 110, color: SUVIDHA_ACCENT, labelColor: INK, gridRight: 46, gridLeft: 6, gridTop: 12, gridBottom: 16 }), width: 515 },
        ],
        margin: [12, 2, 0, 0],
        unbreakable: true,
      });
    }
  }

  // --- Wallet Suvidha Consumption section ---
  content.push({
    table: {
      widths: ["*"], body: [[{
        id: "pb-sec-wallet-consumption",
        text: "WALLET SUVIDHA CONSUMPTION", color: "#FFFFFF", bold: true, fontSize: 13,
        fillColor: "#4f46e5", margin: [10, 6, 10, 6], characterSpacing: 0.5,
      }]],
    },
    layout: "noBorders",
    id: "pb-band-wallet-consumption",
    margin: [0, 0, 0, 8],
  });

  const consumptionDaily = series
    .filter((s) => s.reportName === "consumption" && s.seriesKey === "suvidha_consumption" && (s.kind == null || s.kind === "actual"))
    .map((s) => ({ pointDate: s.pointDate, value: Number(s.value) || 0 }))
    .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));

  if (consumptionDaily.length) {
    content.push({
      stack: [
        blockHeader("Suvidha Wallet Consumption", "Wallet debits for Suvidha services", "#4f46e5"),
        numbersRow("consumption", "suvidha_consumption", "inr"),
        { svg: miniTrendChart(consumptionDaily, { width: 515, height: 150, color: "#4f46e5", labelColor: INK, gridRight: 46, gridLeft: 6, gridTop: 12, gridBottom: 18 }), width: 515 },
      ],
      margin: [12, 2, 0, 0],
      unbreakable: true,
    });
  }

  // --- Refund Analytics ---
  // Refund events and the gross rupees returned to drivers, across the four payable Suvidha
  // services. Reads reporting.* only; the three-rail definition (wallet credit / payment gateway /
  // sub-challan ledger) and the reason challan must NOT come from paymentsV2 live in
  // reports/sql/v_suvidha_refund_daily.sql. Border Tax carries the large majority of refunds.
  const REFUND_ACCENT = "#b91c1c";
  const refundMetrics = metrics.filter((m) => m.reportName === "suvidha_refunds");

  if (refundMetrics.length) {
    const rfMetric = (key) => refundMetrics.find((x) => x.metricKey === key);
    const rfVal = (key) => Number(rfMetric(key) ? rfMetric(key).value : 0) || 0;
    const rfSeries = (key) => series
      .filter((x) => x.reportName === "suvidha_refunds" && x.seriesKey === key && (x.kind == null || x.kind === "actual"))
      .map((x) => ({ pointDate: x.pointDate, value: Number(x.value) || 0 }))
      .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));

    const totalRefunds = rfVal("suvidha_refund_requests");
    const totalAmount = rfVal("suvidha_refund_amount");

    content.push({
      table: {
        widths: ["*"], body: [[{
          id: "pb-sec-refund-analytics",
          text: "REFUND ANALYTICS", color: "#FFFFFF", bold: true, fontSize: 13,
          fillColor: REFUND_ACCENT, margin: [10, 6, 10, 6], characterSpacing: 0.5,
        }]],
      },
      layout: "noBorders",
      id: "pb-band-refund-analytics",
      margin: [0, 0, 0, 8],
    });

    // Headline pair — refund events, and the money that actually went back out.
    const rfHeadline = (label, key, unit) => {
      const m = rfMetric(key);
      const d = deltaText(m ? m.pctDelta : null);
      return {
        stack: [
          { text: label, fontSize: 10, bold: true, color: INK },
          { text: unit === "inr" ? fmtValue(rfVal(key), "inr") : num(rfVal(key)), fontSize: 22, bold: true, color: INK, margin: [0, 2, 0, 1] },
          { text: d.text + " vs prev day", fontSize: 9, color: d.color },
        ],
      };
    };
    content.push({
      columns: [
        rfHeadline("Total Refund Requests", "suvidha_refund_requests", "count"),
        rfHeadline("Total Refund Amount", "suvidha_refund_amount", "inr"),
      ],
      columnGap: 24,
      margin: [12, 0, 0, 10],
    });

    // Bifurcation table — one row per service, ranked by amount refunded.
    content.push(
      blockHeader("Refund Bifurcation", "Refund requests and gross amount returned, by service", REFUND_ACCENT)
    );

    const rfHdr = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al, border: [false, false, false, true] });
    const rfBody = [[
      rfHdr("SERVICE"), rfHdr("REFUND REQUESTS", "right"), rfHdr("AMOUNT REFUNDED", "right"),
      rfHdr("SHARE OF AMOUNT", "right"), rfHdr("AVG PER REFUND", "right"),
    ]];

    const rfRows = [
      { label: "Border Tax", key: "border_tax" },
      { label: "Challan", key: "challan" },
      { label: "State Tax", key: "state_tax" },
      { label: "PUC", key: "puc" },
    ].map((r) => ({
      label: r.label,
      n: rfVal("suvidha_" + r.key + "_refund_requests"),
      amt: rfVal("suvidha_" + r.key + "_refund_amount"),
    })).sort((a, b) => b.amt - a.amt);

    const txt = (t, al, bold) => ({ text: t, fontSize: 9, bold: !!bold, color: INK, alignment: al, margin: [0, 3, 0, 3] });
    for (const r of rfRows) {
      rfBody.push([
        txt(r.label), txt(num(r.n), "right"), txt(fmtValue(r.amt, "inr"), "right"),
        txt(totalAmount ? ((100 * r.amt) / totalAmount).toFixed(1) + "%" : "-", "right"),
        txt(r.n ? fmtValue(r.amt / r.n, "inr") : "-", "right"),
      ]);
    }
    rfBody.push([
      txt("TOTAL", null, true), txt(num(totalRefunds), "right", true), txt(fmtValue(totalAmount, "inr"), "right", true),
      txt(totalAmount ? "100.0%" : "-", "right", true),
      txt(totalRefunds ? fmtValue(totalAmount / totalRefunds, "inr") : "-", "right", true),
    ]);

    content.push({
      table: { widths: ["*", "auto", "auto", "auto", "auto"], body: rfBody },
      layout: {
        // heavy rule under the header and above the TOTAL row, light rules between services
        hLineWidth: (i, node) => (i === 1 || i === node.table.body.length - 1 ? 1.2 : i > 1 ? 0.5 : 0),
        vLineWidth: () => 0,
        hLineColor: (i, node) => (i === 1 || i === node.table.body.length - 1 ? REFUND_ACCENT : "#e5e7eb"),
        paddingLeft: (i) => (i === 0 ? 0 : 8),
        paddingRight: () => 0,
        paddingTop: () => 2,
        paddingBottom: () => 2,
      },
      margin: [12, 8, 0, 12],
    });

    content.push({
      text: [
        { text: "How a refund is counted.  ", bold: true, color: INK },
        "One refund request = one refund event: a wallet refund credit, a refunded payment-gateway " +
        "transaction, or - for Challan - one refunded sub-challan, since a single challan request pays " +
        "for many challans and each can be refunded on its own. Amount refunded is the ",
        { text: "gross", bold: true, color: INK },
        " sum returned to the driver (government fees and service charge together), not cabswale's " +
        "revenue portion alone.",
      ],
      fontSize: 7.5, color: MUTED, lineHeight: 1.25, margin: [12, 0, 0, 12],
    });

    // Daily trends - refund count and refunded rupees over the last 7 days, side by side.
    const refundCountDaily = rfSeries("suvidha_refund_requests");
    const refundAmountDaily = rfSeries("suvidha_refund_amount");
    if (refundCountDaily.length || refundAmountDaily.length) {
      content.push({
        stack: [
          blockHeader("Refund Trend", "Refund requests and amount refunded - last 7 days", REFUND_ACCENT),
          {
            columns: [
              { width: 247, stack: [
                lab("REFUND REQUESTS · last 7 days"),
                { svg: miniTrendChart(refundCountDaily, { width: 247, height: 140, color: REFUND_ACCENT, labelColor: INK, gridRight: 30, gridLeft: 2, gridTop: 14, gridBottom: 16 }), width: 247 },
              ] },
              { width: 247, stack: [
                lab("AMOUNT REFUNDED · last 7 days"),
                { svg: miniTrendChart(refundAmountDaily, { width: 247, height: 140, color: CORAL, labelColor: INK, gridRight: 30, gridLeft: 2, gridTop: 14, gridBottom: 16 }), width: 247 },
              ] },
            ],
            columnGap: 12, margin: [0, 4, 0, 0],
          },
        ],
        margin: [12, 2, 0, 10],
        unbreakable: true,
      });
    }

    // Per-service refund-request trends. Border Tax dominates the total by an order of magnitude,
    // so the four are charted separately rather than stacked - matching the repeat-driver grid.
    const svcCharts = [
      { key: "suvidha_border_tax_refund_requests", label: "BORDER TAX · REFUND REQUESTS", color: REFUND_ACCENT },
      { key: "suvidha_challan_refund_requests", label: "CHALLAN · REFUND REQUESTS", color: INDIGO },
      { key: "suvidha_state_tax_refund_requests", label: "STATE TAX · REFUND REQUESTS", color: "#0d9488" },
      { key: "suvidha_puc_refund_requests", label: "PUC · REFUND REQUESTS", color: PLUM },
    ];
    const svcRows = [];
    for (let i = 0; i < svcCharts.length; i += 2) {
      svcRows.push({
        columns: svcCharts.slice(i, i + 2).map((sc) => ({
          width: "*", stack: [
            lab(sc.label),
            { svg: miniTrendChart(rfSeries(sc.key), { width: 247, height: 140, color: sc.color, labelColor: INK, gridRight: 30, gridLeft: 2, gridTop: 14, gridBottom: 16 }), width: 247 },
          ],
        })),
        columnGap: 12, margin: [0, 4, 0, 0],
      });
    }
    content.push({
      stack: [
        blockHeader("Refunds by Service", "Refund requests per service - last 7 days", REFUND_ACCENT),
        ...svcRows,
      ],
      margin: [12, 6, 0, 10],
      unbreakable: true,
    });
  }

  // --- Unique Suvidha Drivers ---
  const driverDaily = series
    .filter((s) => s.reportName === "value_drivers" && s.seriesKey === "unique_suvidha_drivers" && (s.kind == null || s.kind === "actual"))
    .map((s) => ({ pointDate: s.pointDate, value: Number(s.value) || 0 }))
    .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));

  if (driverDaily.length) {
    content.push({
      table: {
        widths: ["*"], body: [[{
          id: "pb-sec-unique-drivers",
          text: "UNIQUE SUVIDHA DRIVERS", color: "#FFFFFF", bold: true, fontSize: 13,
          fillColor: "#0d9488", margin: [10, 6, 10, 6], characterSpacing: 0.5,
        }]],
      },
      layout: "noBorders",
      id: "pb-band-unique-drivers",
      margin: [0, 0, 0, 8],
    });

    content.push({
      stack: [
        blockHeader("Unique Suvidha Drivers", "Distinct drivers who used any Suvidha service", "#0d9488"),
        numbersRow("value_drivers", "unique_suvidha_drivers", null),
        { svg: miniTrendChart(driverDaily, { width: 515, height: 150, color: "#0d9488", labelColor: INK, gridRight: 46, gridLeft: 6, gridTop: 12, gridBottom: 18 }), width: 515 },
      ],
      margin: [12, 2, 0, 0],
      unbreakable: true,
    });

    // Repeat / returning drivers — 30d / 90d / lifetime cohorts, each its own 7-day trend chart.
    const repeatPts = (key) => {
      const m = {};
      series
        .filter((s) => s.reportName === "value_drivers" && s.seriesKey === key && (s.kind == null || s.kind === "actual"))
        .forEach((s) => { m[s.pointDate] = Number(s.value) || 0; });
      return driverDaily.map((p) => ({ pointDate: p.pointDate, value: m[p.pointDate] != null ? m[p.pointDate] : 0 }));
    };
    const repeatCharts = [
      { key: "suvidha_repeat_drivers_30d", label: "REPEAT · LAST 30 DAYS", color: CORAL },
      { key: "suvidha_repeat_drivers_90d", label: "REPEAT · LAST 90 DAYS", color: INDIGO },
      { key: "suvidha_repeat_drivers_lifetime", label: "REPEAT · LIFETIME", color: "#0d9488" },
    ];
    if (driverDaily.length) {
      const chartStack = (rc, w, gridRight) => ({
        stack: [
          lab(rc.label),
          { svg: miniTrendChart(repeatPts(rc.key), { width: w, height: 140, color: rc.color, labelColor: INK, gridRight, gridLeft: 2, gridTop: 14, gridBottom: 16 }), width: w },
        ],
      });
      // Two charts per row; a lone trailing chart (Lifetime) expands to the full row width.
      const repeatRows = [];
      for (let i = 0; i < repeatCharts.length; i += 2) {
        const slice = repeatCharts.slice(i, i + 2);
        if (slice.length === 2) {
          repeatRows.push({
            columns: slice.map((rc) => ({ width: "*", ...chartStack(rc, 247, 30) })),
            columnGap: 12, margin: [0, 4, 0, 0],
          });
        } else {
          repeatRows.push({ ...chartStack(slice[0], 515, 46), margin: [0, 4, 0, 0] });
        }
      }
      content.push({
        stack: [
          blockHeader("Repeat Suvidha Drivers", "Of each day's unique drivers, how many had used Suvidha before — last 7 days", "#0d9488"),
          ...repeatRows,
        ],
        margin: [12, 6, 0, 0],
        unbreakable: true,
      });
    }
  }
  // --- Border Tax Requests ---
  const borderTaxMetrics = metrics.filter((m) => m.reportName === "border_tax_requests");

  if (borderTaxMetrics.length) {
    const btVal = (key) => {
      const m = borderTaxMetrics.find((x) => x.metricKey === key);
      return Number(m ? m.value : 0) || 0;
    };
    const total = btVal("bt_total_requests");

    content.push({
      table: {
        widths: ["*"], body: [[{
          id: "pb-sec-border-tax-requests",
          text: "BORDER TAX REQUESTS", color: "#FFFFFF", bold: true, fontSize: 13,
          fillColor: SUVIDHA_ACCENT, margin: [10, 6, 10, 6], characterSpacing: 0.5,
        }]],
      },
      layout: "noBorders",
      id: "pb-band-border-tax-requests",
      margin: [0, 0, 0, 8],
    });

    content.push(
      blockHeader("Completed Request Classification", "Completed border-tax requests split by payment type and membership", SUVIDHA_ACCENT)
    );

    const btBody = [
      [
        { text: "CLASSIFICATION", fontSize: 8, bold: true, color: INK, border: [false, false, false, true] },
        { text: "REQUESTS", fontSize: 8, bold: true, color: INK, alignment: "right", border: [false, false, false, true] },
      ],
      [
        { text: "Total Requests", fontSize: 9, bold: true, color: INK, margin: [0, 3, 0, 3] },
        { text: num(total), fontSize: 9, bold: true, color: INK, alignment: "right", margin: [0, 3, 0, 3] },
      ],
    ];

    [
      { label: "Zero Service Charge", value: btVal("bt_credit_requests") },
      { label: "Service Charge Request", value: btVal("bt_normal_requests") + btVal("bt_non_member_requests") + btVal("bt_other_requests") },
    ].forEach((row) => {
      btBody.push([
        { text: row.label, fontSize: 9, color: INK, margin: [0, 3, 0, 3] },
        { text: num(row.value), fontSize: 9, color: INK, alignment: "right", margin: [0, 3, 0, 3] },
      ]);
    });

    content.push({
      table: {
        widths: ["*", "auto"],
        body: btBody,
      },
      layout: {
        hLineWidth: (i) => (i === 1 ? 1.2 : i > 1 ? 0.5 : 0),
        vLineWidth: () => 0,
        hLineColor: (i) => (i === 1 ? SUVIDHA_ACCENT : "#e5e7eb"),
        paddingLeft: (i) => (i === 0 ? 0 : 8),
        paddingRight: () => 0,
        paddingTop: () => 2,
        paddingBottom: () => 2,
      },
      margin: [12, 10, 0, 15],
    });

    content.push({
      text: [
        { text: "Border Tax Request Breakdown.  ", bold: true, color: INK },
        "Total completed border-tax requests for the day, classified as ",
        { text: "Zero Service Charge", bold: true, color: INK },
        " (paid via credit, no service charge applied) and ",
        { text: "Service Charge Request", bold: true, color: INK },
        " (a service charge was levied — covering member, non-member and other paid requests).",
      ],
      fontSize: 7.5, color: MUTED, lineHeight: 1.25, margin: [12, 1, 0, 10],
    });

    // Manual vs auto bifurcation — prev day / this week / this month (NULL processType = manual).
    content.push(
      blockHeader("Manual vs Auto Requests", "Border-tax requests by processing type, by completion date", SUVIDHA_ACCENT)
    );
    const mvaHdr = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al, border: [false, false, false, true] });
    const mvaCell = (v) => ({ text: num(v), fontSize: 11, bold: true, color: INK, alignment: "right", margin: [0, 3, 0, 3] });
    content.push({
      table: {
        widths: ["*", "auto", "auto", "auto"],
        body: [
          [mvaHdr("PROCESSING TYPE", "left"), mvaHdr("PREV DAY", "right"), mvaHdr("THIS WEEK", "right"), mvaHdr("THIS MONTH", "right")],
          [
            { text: "Manual", fontSize: 9, color: INK, margin: [0, 3, 0, 3] },
            mvaCell(btVal("bt_manual_requests_prev_day")), mvaCell(btVal("bt_manual_requests_wtd")), mvaCell(btVal("bt_manual_requests_mtd")),
          ],
          [
            { text: "Auto (AI Agent)", fontSize: 9, color: INK, margin: [0, 3, 0, 3] },
            mvaCell(btVal("bt_auto_requests_prev_day")), mvaCell(btVal("bt_auto_requests_wtd")), mvaCell(btVal("bt_auto_requests_mtd")),
          ],
        ],
      },
      layout: {
        hLineWidth: (i) => (i === 1 ? 1.2 : i > 1 ? 0.5 : 0),
        vLineWidth: () => 0,
        hLineColor: (i) => (i === 1 ? SUVIDHA_ACCENT : "#e5e7eb"),
        paddingLeft: (i) => (i === 0 ? 0 : 8), paddingRight: () => 0, paddingTop: () => 2, paddingBottom: () => 2,
      },
      margin: [12, 4, 0, 12],
    });

    // External Request Analytics — completed external border-tax requests by team, all-time.
    // Sourced from businessDataset.SuvidhaBorderTax (externalRequest + teamId); team names come
    // from businessDataset.SuvidhaTeams. Zero until the external-request flow goes live.
    content.push(
      blockHeader("External Request Analytics", "Completed external border-tax requests by team (all-time)", SUVIDHA_ACCENT)
    );
    content.push({
      text: [
        { text: "Total External Requests Completed:  ", color: MUTED },
        { text: num(btVal("bt_ext_completed_total")), color: INK, bold: true, fontSize: 12 },
      ],
      fontSize: 9, margin: [12, 4, 0, 8],
    });

    const extTeamRows = borderTaxMetrics
      .filter((m) => m.metricKey.startsWith("bt_ext_team_"))
      .sort((a, b) => Number(a.priorValue) - Number(b.priorValue));
    const extHdr = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al, border: [false, false, false, true] });
    const extBody = [[extHdr("TEAM", "left"), extHdr("COMPLETED REQUESTS", "right")]];
    if (extTeamRows.length) {
      extTeamRows.forEach((m) => {
        extBody.push([
          { text: m.metricLabel, fontSize: 9, color: INK, margin: [0, 3, 0, 3] },
          { text: num(m.value), fontSize: 9, bold: true, color: INK, alignment: "right", margin: [0, 3, 0, 3] },
        ]);
      });
    } else {
      extBody.push([
        { text: "No teams found", fontSize: 9, italics: true, color: MUTED, margin: [0, 3, 0, 3], colSpan: 2 }, {},
      ]);
    }
    content.push({
      table: { widths: ["*", "auto"], body: extBody },
      layout: {
        hLineWidth: (i) => (i === 1 ? 1.2 : i > 1 ? 0.5 : 0),
        vLineWidth: () => 0,
        hLineColor: (i) => (i === 1 ? SUVIDHA_ACCENT : "#e5e7eb"),
        paddingLeft: (i) => (i === 0 ? 0 : 8), paddingRight: () => 0, paddingTop: () => 2, paddingBottom: () => 2,
      },
      margin: [12, 4, 0, 10],
    });
    content.push({
      text: [
        { text: "External Requests.  ", bold: true, color: INK },
        "Border-tax requests fulfilled on behalf of external partner teams, counted once completed (all-time). Ranked by completed volume — currently zero, as the external-request flow is not yet live.",
      ],
      fontSize: 7.5, color: MUTED, lineHeight: 1.25, margin: [12, 1, 0, 10],
    });
  }

  // --- Challan Analytics ---
  // Sourced from businessDataset.SubChallanRequests via reporting.v_challan_requests_daily.
  // Four sub-blocks: request funnel (by subStatus), type distribution, settlement analytics
  // (all-time, with the Cabswale/Challanwala service-charge split), and total challan amount
  // collected (Completed challans only). All windowed blocks are bucketed by IST created-day.
  const challanMetrics = metrics.filter((m) => m.reportName === "challan_analytics");
  {
    content.push({
      table: {
        widths: ["*"], body: [[{
          id: "pb-sec-challan-analytics",
          text: "CHALLAN ANALYTICS", color: "#FFFFFF", bold: true, fontSize: 13,
          fillColor: SUVIDHA_ACCENT, margin: [10, 6, 10, 6], characterSpacing: 0.5,
        }]],
      },
      layout: "noBorders",
      id: "pb-band-challan-analytics",
      margin: [0, 0, 0, 8],
    });

    const cVal = (key) => {
      const m = challanMetrics.find((x) => x.metricKey === key);
      return m ? Number(m.value) || 0 : 0;
    };

    // Shared 3-window table: LABEL | PREV DAY | THIS WEEK | THIS MONTH (integer counts).
    const win3Hdr = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al, border: [false, false, false, true] });
    const win3Num = (v) => ({ text: num(v), fontSize: 10, bold: true, color: INK, alignment: "right", margin: [0, 2, 0, 2] });
    const win3Layout = {
      hLineWidth: (i) => (i === 1 ? 1.2 : i > 1 ? 0.5 : 0),
      vLineWidth: () => 0,
      hLineColor: (i) => (i === 1 ? SUVIDHA_ACCENT : "#e5e7eb"),
      paddingLeft: (i) => (i === 0 ? 0 : 10), paddingRight: () => 0, paddingTop: () => 3, paddingBottom: () => 3,
    };

    // 1) Challan Request Funnel
    content.push(blockHeader("Challan Request Funnel", "Requests by current stage — bucketed by created date", SUVIDHA_ACCENT));
    const FUNNEL_ROWS = [
      { key: "pending", label: "Pending" },
      { key: "processing", label: "Processing" },
      { key: "completed", label: "Completed" },
      { key: "cancelled_refunded", label: "Cancelled / Refunded" },
    ];
    content.push({
      table: {
        widths: ["*", "auto", "auto", "auto"],
        body: [
          [win3Hdr("STAGE", "left"), win3Hdr("PREV DAY", "right"), win3Hdr("THIS WEEK", "right"), win3Hdr("THIS MONTH", "right")],
          ...FUNNEL_ROWS.map((r) => [
            { text: r.label, fontSize: 9, color: INK, margin: [0, 2, 0, 2] },
            win3Num(cVal(`${r.key}_prev`)), win3Num(cVal(`${r.key}_week`)), win3Num(cVal(`${r.key}_month`)),
          ]),
        ],
      },
      layout: win3Layout,
      margin: [12, 4, 0, 12],
    });

    // 2) Challan Type Distribution (dynamic rows — one per challan type)
    content.push(blockHeader("Challan Type Distribution", "Challans grouped by type — bucketed by created date", SUVIDHA_ACCENT));
    const typeGroups = {}; // rank -> { label, prev, week, month }
    challanMetrics
      .filter((m) => /^challan_type_\d+_(prev|week|month)$/.test(m.metricKey))
      .forEach((m) => {
        const [, rank, tf] = m.metricKey.match(/^challan_type_(\d+)_(prev|week|month)$/);
        const g = typeGroups[rank] || (typeGroups[rank] = { label: m.metricLabel, prev: 0, week: 0, month: 0 });
        g[tf] = Number(m.value) || 0;
      });
    const typeRows = Object.keys(typeGroups).sort((a, b) => Number(a) - Number(b)).map((k) => typeGroups[k]);
    if (typeRows.length) {
      content.push({
        table: {
          widths: ["*", "auto", "auto", "auto"],
          body: [
            [win3Hdr("TYPE", "left"), win3Hdr("PREV DAY", "right"), win3Hdr("THIS WEEK", "right"), win3Hdr("THIS MONTH", "right")],
            ...typeRows.map((r) => [
              { text: r.label, fontSize: 9, color: INK, margin: [0, 2, 0, 2] },
              win3Num(r.prev), win3Num(r.week), win3Num(r.month),
            ]),
          ],
        },
        layout: win3Layout,
        margin: [12, 4, 0, 12],
      });
    } else {
      content.push({ text: "No challan type data yet.", italics: true, fontSize: 9, color: MUTED, margin: [12, 4, 0, 12] });
    }

    // 3) Settlement Analytics (all-time) — count + service-charge split per settlement party
    content.push(blockHeader("Settlement Analytics", "Challans by settlement party with service-charge split — all-time", SUVIDHA_ACCENT));
    const settleGroups = {}; // rank -> { label, count, cabswale_sc, challanwala_sc, total_sc }
    challanMetrics
      .filter((m) => /^challan_settle_\d+_(count|cabswale_sc|challanwala_sc|total_sc)$/.test(m.metricKey))
      .forEach((m) => {
        const [, rank, field] = m.metricKey.match(/^challan_settle_(\d+)_(count|cabswale_sc|challanwala_sc|total_sc)$/);
        const g = settleGroups[rank] || (settleGroups[rank] = { label: m.metricLabel });
        g[field] = Number(m.value) || 0;
      });
    const settleRows = Object.keys(settleGroups).sort((a, b) => Number(a) - Number(b)).map((k) => settleGroups[k]);
    if (settleRows.length) {
      const scHdr = (t, al) => ({ text: t, fontSize: 8, bold: true, color: INK, characterSpacing: 0.3, alignment: al, border: [false, false, false, true] });
      const scMoney = (v) => ({ text: "₹" + num(v), fontSize: 10, bold: true, color: INK, alignment: "right", margin: [0, 2, 0, 2] });
      content.push({
        table: {
          widths: ["*", "auto", "auto", "auto", "auto"],
          body: [
            [scHdr("SETTLEMENT BY", "left"), scHdr("CHALLANS", "right"), scHdr("CABSWALE SC", "right"), scHdr("CHALLANWALA SC", "right"), scHdr("TOTAL SC", "right")],
            ...settleRows.map((r) => [
              { text: r.label, fontSize: 9, color: INK, margin: [0, 2, 0, 2] },
              { text: num(r.count || 0), fontSize: 10, bold: true, color: INK, alignment: "right", margin: [0, 2, 0, 2] },
              scMoney(r.cabswale_sc || 0),
              scMoney(r.challanwala_sc || 0),
              scMoney(r.total_sc || 0),
            ]),
          ],
        },
        layout: {
          hLineWidth: (i) => (i === 1 ? 1.2 : i > 1 ? 0.5 : 0),
          vLineWidth: () => 0,
          hLineColor: (i) => (i === 1 ? SUVIDHA_ACCENT : "#e5e7eb"),
          paddingLeft: (i) => (i === 0 ? 0 : 10), paddingRight: () => 0, paddingTop: () => 3, paddingBottom: () => 3,
        },
        margin: [12, 4, 0, 6],
      });
      content.push({
        text: [
          { text: "Service charge rule.  ", bold: true, color: INK },
          "When a challan is settled by ", { text: "Cabswale", bold: true, color: INK },
          ", the Challanwala service charge is 0. When settled by ", { text: "Challanwala", bold: true, color: INK },
          ", both the Cabswale and Challanwala service charges apply; ",
          { text: "TOTAL SC", bold: true, color: INK }, " is their sum.",
        ],
        fontSize: 7.5, color: MUTED, lineHeight: 1.25, margin: [12, 1, 0, 12],
      });
    } else {
      content.push({ text: "No settlement data yet.", italics: true, fontSize: 9, color: MUTED, margin: [12, 4, 0, 12] });
    }

    // 4) Total Challan Amount Collected (Completed challans only)
    content.push(blockHeader("Total Challan Amount Collected", "Sum of challan amount for Completed challans only", SUVIDHA_ACCENT));
    const amtKpi = (l, v) => ({
      width: "*", stack: [
        { text: l, fontSize: 7, color: MUTED, characterSpacing: 0.3 },
        { text: "₹" + num(v), fontSize: 14, bold: true, color: INK, margin: [0, 1, 0, 0] },
      ],
    });
    content.push({
      columns: [
        amtKpi("PREV DAY", cVal("challan_amount_prev")),
        amtKpi("THIS WEEK", cVal("challan_amount_week")),
        amtKpi("THIS MONTH", cVal("challan_amount_month")),
      ],
      columnGap: 16, margin: [14, 4, 0, 8],
    });
  }

  // --- Agent Performance ---
  // Sourced from businessDataset.cwPartners: per-agent cumulative COMPLETED-request counts by
  // service. One numeric column per service plus a Total, ranked by Total (desc). Rank is carried
  // on priorValue by the rollup. Only service columns the rollup actually emitted are shown (the
  // cwPartners schema varies), so the table widens/narrows to match the data. Keys/labels mirror
  // KNOWN_SERVICES in reports/suvidha-agents.js.
  const agentMetrics = metrics.filter((m) => m.reportName === "suvidha_agents");
  const completedMetrics = agentMetrics.filter((m) => m.metricKey.endsWith("_completed"));
  const cancelledMetrics = agentMetrics.filter((m) => m.metricKey.endsWith("_cancelled"));
  const presentKeys = new Set(completedMetrics.map((m) => m.metricKey));
  const AGENT_COLS = [
    { key: "agent_aitp_completed", label: "AITP" },
    { key: "agent_puc_completed", label: "PUC" },
    { key: "agent_state_tax_completed", label: "STATE TAX" },
    { key: "agent_border_tax_completed", label: "BORDER TAX" },
    { key: "agent_challan_completed", label: "CHALLAN" },
  ].filter((c) => presentKeys.has(c.key)).concat([{ key: "agent_total_completed", label: "TOTAL", bold: true }]);

  // Build one {name -> {rank, counts}} map per metric group, keyed by agent name. Rank is carried
  // on priorValue (own ranking per group), so completed and cancelled tables order independently.
  const buildAgentMap = (rows) => {
    const map = {};
    rows.forEach((m) => {
      const name = m.metricLabel;
      if (!map[name]) map[name] = { name, rank: m.priorValue || 999, counts: {} };
      map[name].counts[m.metricKey] = Number(m.value) || 0;
    });
    return Object.values(map).sort((a, b) => a.rank - b.rank);
  };
  const sortedAgents = buildAgentMap(completedMetrics);

  // Section band (always rendered so the index page-reference resolves even before the nightly
  // cwPartners sync populates the table).
  content.push({
    table: {
      widths: ["*"], body: [[{
        id: "pb-sec-agent-performance",
        text: "AGENT PERFORMANCE", color: "#FFFFFF", bold: true, fontSize: 13,
        fillColor: SUVIDHA_ACCENT, margin: [10, 6, 10, 6], characterSpacing: 0.5,
      }]],
    },
    layout: "noBorders",
    id: "pb-band-agent-performance",
    margin: [0, 0, 0, 8],
  });

  content.push(
    blockHeader("Agent Processing Stats", "Completed requests per agent, by service — all-time", SUVIDHA_ACCENT)
  );

  if (sortedAgents.length) {
    // Grid: agent name + one column per service + Total, under a two-row header.
    const NUMCOLS = AGENT_COLS.length;
    const grpHdr = (t) => ({ text: t, fontSize: 7.5, bold: true, color: SUVIDHA_ACCENT, colSpan: NUMCOLS, alignment: "center", characterSpacing: 0.3, margin: [0, 0, 0, 2] });
    const colHdr = (t, bold) => ({ text: t, fontSize: 6.5, bold: true, color: bold ? SUVIDHA_ACCENT : INK, alignment: "right" });
    const numCell = (v, bold) => ({ text: num(v), fontSize: 8.5, bold: !!bold, color: INK, alignment: "right", margin: [0, 3, 0, 3] });

    const agentBody = [
      [
        { text: "AGENT NAME", fontSize: 8, bold: true, color: INK, rowSpan: 2, margin: [0, 6, 0, 0] },
        grpHdr("COMPLETED REQUESTS (ALL-TIME)"), ...Array(NUMCOLS - 1).fill({}),
      ],
      [
        {},
        ...AGENT_COLS.map((c) => colHdr(c.label, c.bold)),
      ],
    ];

    sortedAgents.forEach((agent) => {
      agentBody.push([
        { text: agent.name, fontSize: 9, color: INK, margin: [0, 3, 0, 3] },
        ...AGENT_COLS.map((c) => numCell(agent.counts[c.key] || 0, c.bold)),
      ]);
    });

    content.push({
      table: {
        widths: ["*", ...Array(NUMCOLS).fill("auto")],
        body: agentBody,
      },
      layout: {
        // underline beneath the two-row header (i===2); thin separators between data rows.
        hLineWidth: (i) => (i === 2 ? 1.2 : i > 2 ? 0.5 : 0),
        vLineWidth: () => 0,
        hLineColor: (i) => (i === 2 ? SUVIDHA_ACCENT : "#e5e7eb"),
        vLineColor: () => "#e5e7eb",
        paddingLeft: (i) => (i === 0 ? 0 : 6),
        paddingRight: () => 6,
        paddingTop: () => 2,
        paddingBottom: () => 2,
      },
      margin: [12, 10, 0, 15],
    });
  } else {
    content.push({
      text: "No agent data yet — this table is populated nightly from cwPartners.",
      italics: true, fontSize: 9, color: MUTED, margin: [12, 10, 0, 15],
    });
  }

  content.push({
    text: [
      { text: "Agent Performance Summary.  ", bold: true, color: INK },
      "This section lists every agent with at least one completed request, sourced from the ",
      { text: "cwPartners", bold: true, color: INK },
      " master table. Each column is the agent's cumulative ",
      { text: "completed", bold: true, color: INK },
      " request count for that service; the ",
      { text: "TOTAL", bold: true, color: INK },
      " column sums all services and sets the ranking.",
    ],
    fontSize: 7.5, color: MUTED, lineHeight: 1.25, margin: [12, 1, 0, 10],
  });

  // --- Agent Cancellations (below completed; same section) ---
  // Refunded/cancelled requests per agent — Border Tax only for now, all-time. Own ranking and
  // agent list (independent of the completed table above). Mirrors the completed table layout.
  const cancelPresentKeys = new Set(cancelledMetrics.map((m) => m.metricKey));
  const CANCEL_COLS = [
    { key: "agent_border_tax_cancelled", label: "BORDER TAX" },
    { key: "agent_challan_cancelled", label: "CHALLAN" },
  ].filter((c) => cancelPresentKeys.has(c.key)).concat([{ key: "agent_total_cancelled", label: "TOTAL", bold: true }]);
  const sortedCancelAgents = buildAgentMap(cancelledMetrics);

  // Cancellations stay part of the Agent Performance section (no band of their own) but start on a
  // fresh page: the pb- id on the header triggers pageBreakBefore, so the completed table keeps its
  // own page and the cancellation table flows onto the next.
  content.push({
    ...blockHeader("Cancellation Stats", "Refunded / cancelled requests per agent — all-time", SUVIDHA_ACCENT),
    id: "pb-agent-cancellation",
  });

  if (sortedCancelAgents.length) {
    const NUMCOLS = CANCEL_COLS.length;
    const grpHdr = (t) => ({ text: t, fontSize: 7.5, bold: true, color: SUVIDHA_ACCENT, colSpan: NUMCOLS, alignment: "center", characterSpacing: 0.3, margin: [0, 0, 0, 2] });
    const colHdr = (t, bold) => ({ text: t, fontSize: 6.5, bold: true, color: bold ? SUVIDHA_ACCENT : INK, alignment: "right" });
    const numCell = (v, bold) => ({ text: num(v), fontSize: 8.5, bold: !!bold, color: INK, alignment: "right", margin: [0, 3, 0, 3] });

    const cancelBody = [
      [
        { text: "AGENT NAME", fontSize: 8, bold: true, color: INK, rowSpan: 2, margin: [0, 6, 0, 0] },
        grpHdr("CANCELLED REQUESTS (ALL-TIME)"), ...Array(NUMCOLS - 1).fill({}),
      ],
      [
        {},
        ...CANCEL_COLS.map((c) => colHdr(c.label, c.bold)),
      ],
    ];

    sortedCancelAgents.forEach((agent) => {
      cancelBody.push([
        { text: agent.name, fontSize: 9, color: INK, margin: [0, 3, 0, 3] },
        ...CANCEL_COLS.map((c) => numCell(agent.counts[c.key] || 0, c.bold)),
      ]);
    });

    content.push({
      table: {
        widths: ["*", ...Array(NUMCOLS).fill("auto")],
        body: cancelBody,
      },
      layout: {
        hLineWidth: (i) => (i === 2 ? 1.2 : i > 2 ? 0.5 : 0),
        vLineWidth: () => 0,
        hLineColor: (i) => (i === 2 ? SUVIDHA_ACCENT : "#e5e7eb"),
        vLineColor: () => "#e5e7eb",
        paddingLeft: (i) => (i === 0 ? 0 : 6),
        paddingRight: () => 6,
        paddingTop: () => 2,
        paddingBottom: () => 2,
      },
      margin: [12, 10, 0, 15],
    });
  } else {
    content.push({
      text: "No cancellation data yet — refunded / cancelled border-tax and challan requests will appear here.",
      italics: true, fontSize: 9, color: MUTED, margin: [12, 10, 0, 15],
    });
  }

  content.push({
    text: [
      { text: "Cancellation Summary.  ", bold: true, color: INK },
      "Per-agent count of requests with status ",
      { text: "refunded", bold: true, color: INK },
      " or ",
      { text: "cancelled", bold: true, color: INK },
      " (all-time), sourced from ",
      { text: "production.borderTaxRequests", bold: true, color: INK },
      " (Border Tax) and ",
      { text: "production.challanRequestsRaw", bold: true, color: INK },
      " (Challan — payments only). Additional services (state tax, …) will be added as their sources are wired in; the ",
      { text: "TOTAL", bold: true, color: INK },
      " column sums all services and sets the ranking.",
    ],
    fontSize: 7.5, color: MUTED, lineHeight: 1.25, margin: [12, 1, 0, 10],
  });

  // --- Disclaimer page ---
  content.push(
    {
      id: "pb-closing",
      canvas: [{ type: "rect", x: 0, y: 0, w: 60, h: 4, color: ALERT }],
      margin: [0, 180, 0, 16],
    },
    { text: "Work in Progress", fontSize: 22, bold: true, color: INK },
    {
      text: "This report is under active development.",
      fontSize: 12, color: INK, margin: [0, 16, 0, 6],
    },
    {
      text: "Numbers have not been fully validated end-to-end — treat figures as indicative, not authoritative.",
      fontSize: 11, color: MUTED, margin: [0, 0, 0, 16],
    },
    {
      text: "Further charts and sections will be added in upcoming releases.",
      fontSize: 11, color: MUTED,
    },
  );

  return {
    pageSize: "A4",
    pageMargins: [40, 44, 40, 48],
    pageBreakBefore: (currentNode) => {
      if (!currentNode.id || !currentNode.id.startsWith("pb-")) return false;
      const ratio = currentNode.startPosition ? currentNode.startPosition.verticalRatio : 1;
      return ratio > 0.1;
    },
    defaultStyle: { font: "Ubuntu", fontSize: 10, color: INK },
    footer: (page, count) => ({
      columns: [
        { text: "cabswale — suvidha report · confidential", fontSize: 7, color: MUTED },
        { text: `${page} / ${count}`, fontSize: 7, color: MUTED, alignment: "right" },
      ],
      margin: [40, 0, 40, 0],
    }),
    content,
  };
}

// --- Main ---

async function renderSuvidhaPdf(reportDate, outDir) {
  outDir = outDir || path.join(__dirname, "..", "out");
  console.log(`render-suvidha — reportDate ${reportDate} (IST)`);

  const data = await fetchSuvidhaData(reportDate);
  if (!data.metrics.length) {
    throw new Error(`no Suvidha metrics in reporting.ReportMetrics for ${reportDate} — run the rollup first`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `suvidha-report-${reportDate}.pdf`);
  await pdfmake.createPdf(buildDoc(data, reportDate)).write(outFile);
  console.log(`wrote ${outFile}`);
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try {
    await renderSuvidhaPdf(reportDate);
  } catch (e) {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { renderSuvidhaPdf };
