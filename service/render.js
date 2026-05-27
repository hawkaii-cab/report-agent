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
const { query, yesterdayIST } = require("../reports/lib");
const {
  areaChart,
  barChart,
  stackedAreaChart,
  areaBasicChart,
} = require("./charts");

// --- fonts: Roboto TTFs ship inside the pdfmake package; carry the ₹ glyph ---
const FONT_DIR = path.join(
  path.dirname(require.resolve("pdfmake/package.json")),
  "fonts",
  "Roboto",
);
pdfmake.setFonts({
  Roboto: {
    normal: path.join(FONT_DIR, "Roboto-Regular.ttf"),
    bold: path.join(FONT_DIR, "Roboto-Medium.ttf"),
    italics: path.join(FONT_DIR, "Roboto-Italic.ttf"),
    bolditalics: path.join(FONT_DIR, "Roboto-MediumItalic.ttf"),
  },
});
pdfmake.setLocalAccessPolicy((p) => p.startsWith(FONT_DIR)); // fonts only
pdfmake.setUrlAccessPolicy(() => false); // no external fetches

const BRAND = "#2563eb";
const INK = "#1f2937";
const MUTED = "#6b7280";
const UP = "#16a34a";
const DOWN = "#dc2626";
const CARD = "#f4f6f9";
const ALERT = "#d97706"; // metric outside its AI.FORECAST expected range

// --- CabsWale brand palette (cover page only; ported from invoiceGenerator.js) ---
const CW_NAVY = "#0D1340";
const CW_NAVY2 = "#1B2566";
const CW_YELLOW = "#F5C518";
const CW_TAGLINE = "#B0BBD8";
const CW_WHITE = "#FFFFFF";
const PAGE_W_PT = 595.28; // A4 width in pt

// Report layout order. `color` is the section accent; the chart is a stacked-area
// composition when `components` is set (its category series, bottom->top of stack),
// otherwise a single-series chart of `series` in the section colour — `chartType`
// 'area' for revenue trends, 'bar' for daily counts.
const SECTIONS = [
  {
    name: "value_drivers",
    title: "Value Drivers (Paid)",
    series: "total_unique_drivers",
    color: "#0d9488",
    breakdownLabel: "Value Provided (Paid)",
    multiCharts: [
      { series: "total_unique_drivers", title: "Total Paid Unique Drivers" },
      { series: "unique_customers", title: "Value Customers (Phone Exchanged)" },
    ],
  },
  {
    name: "collection",
    title: "Collection",
    series: "total_collection",
    color: "#2563eb",
    chartType: "area-basic",
    seriesLabel: "Total Collection (subscription + wallet + suvidha)",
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
    title: "Daily ARPU",
    series: "daily_arpu",
    color: "#be123c",
    chartType: "area-basic",
    seriesLabel: "Revenue per Daily Paying Driver",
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
      { series: "active_users_7d", title: "Weekly Active Users (7 days)" },
      { series: "active_users_30d", title: "Monthly Active Users (30 days)" },
    ],
  },
];

// Stacked-composition band colours, applied in component order.
const COMPONENT_PALETTE = ["#2563eb", "#f59e0b", "#10b981"];

const sectionColor = (reportName) =>
  (SECTIONS.find((s) => s.name === reportName) || {}).color || BRAND;

// --- formatting ---

const num = (v) => Math.round(Number(v) || 0).toLocaleString("en-IN");
const fmtValue = (v, unit) => (unit === "inr" ? "₹" : "") + num(v);

// { text, color } for a percent delta; em-dash when there is no baseline.
function deltaText(pct) {
  if (pct == null) return { text: "— ", color: MUTED };
  const p = Number(pct);
  return {
    text: `${p >= 0 ? "+" : ""}${p.toFixed(1)}% vs prev day`,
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

// --- data ---

async function fetchData(reportDate) {
  const metrics = await query(
    "SELECT reportName, section, metricKey, metricLabel, value, priorValue, pctDelta, " +
    "unit, insightText, expectedLow, expectedHigh, inRange " +
    "FROM `bwi-cabswalle.reporting.ReportMetrics` WHERE reportDate = DATE(@d) " +
    "ORDER BY reportName, section, metricKey",
    { d: reportDate },
  );
  const series = await query(
    "SELECT reportName, seriesKey, CAST(pointDate AS STRING) AS pointDate, value, " +
    "kind, lowerBound, upperBound " +
    "FROM `bwi-cabswalle.reporting.ReportTimeseries` WHERE reportDate = DATE(@d) ORDER BY pointDate",
    { d: reportDate },
  );
  return { metrics, series };
}

// --- pdf building blocks ---

// A KPI card: label / big value / delta — used in the cover grid.
function kpiCard(m) {
  if (m.metricKey === null) {
    return { text: "", border: [false, false, false, false] };
  }
  const d = deltaText(m.pctDelta);
  return {
    stack: [
      {
        text: m.metricLabel.toUpperCase(),
        fontSize: 7,
        bold: true,
        color: sectionColor(m.reportName),
        characterSpacing: 0.4,
      },
      {
        text: fmtValue(m.value, m.unit),
        fontSize: 15,
        bold: true,
        color: m.metricKey === 'total_profit' ? (m.value >= 0 ? UP : DOWN) : INK,
        margin: [0, 3, 0, 1],
      },
      { text: d.text.replace(" vs prev day", ""), fontSize: 8, color: d.color },
    ],
    fillColor: CARD,
    margin: [8, 8, 8, 8],
  };
}

// The cover grid of headline KPIs, 4 per row (white gutters between cards).
function kpiGrid(cards) {
  const rows = [];
  for (let i = 0; i < cards.length; i += 4) {
    const row = cards.slice(i, i + 4).map(kpiCard);
    while (row.length < 4)
      row.push({ text: "", border: [false, false, false, false] });
    rows.push(row);
  }
  return {
    table: { widths: ["*", "*", "*", "*"], body: rows },
    layout: {
      hLineWidth: () => 4,
      vLineWidth: () => 4,
      hLineColor: () => "white",
      vLineColor: () => "white",
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
    margin: [0, 0, 0, 0],
  };
}

// One report section: heading, headline number(s), breakdown table, trend chart.
// `seriesRows` = every ReportTimeseries row for this report.
function reportSection(sec, metrics, seriesRows) {
  const rows = metrics.filter((m) => m.reportName === sec.name);
  const byKey = {};
  rows.forEach(m => { byKey[m.metricKey] = m; });
  const headline = rows.filter((m) => m.section === "headline");
  const breakdown = rows.filter((m) => m.section === "breakdown");

  if (sec.name === "suvidha") {
    const headOrder = ["suvidha_total_revenue", "suvidha_taxes_revenue", "suvidha_challan_revenue"];
    headline.sort((a, b) => headOrder.indexOf(a.metricKey) - headOrder.indexOf(b.metricKey));

    const breakOrder = ["suvidha_total_gross", "suvidha_taxes_gross", "suvidha_challan_gross"];
    breakdown.sort((a, b) => breakOrder.indexOf(a.metricKey) - breakOrder.indexOf(b.metricKey));
  } else {
    headline.sort((a, b) => (Number(a.value) || 0) - (Number(b.value) || 0));
    breakdown.sort((a, b) => (Number(b.value) || 0) - (Number(a.value) || 0));
  }

  const block = [];
  // each section owns a page — heading carries the section accent colour
  block.push({
    columns: [
      {
        canvas: [{ type: "rect", x: 0, y: 1, w: 4, h: 16, color: sec.color }],
        width: 4,
      },
      {
        text: sec.title,
        fontSize: 14,
        bold: true,
        color: INK,
        margin: [8, 0, 0, 0],
      },
    ],
    pageBreak: "before",
    margin: [0, 0, 0, 10],
  });

  // Headline metric(s) — shown large, with delta + forecast expected-range verdict.
  block.push({
    columns: headline.map((m) => {
      const d = deltaText(m.pctDelta);
      // const r = rangeText(m);
      const lines = [
        { text: m.metricLabel, fontSize: 10, bold: true, color: INK },
      ];
      if (sec.name === 'suvidha') {
        const gross = byKey[m.metricKey.replace('_revenue', '_gross')];
        if (gross) lines.push({
          text: `including GST: ${fmtValue(gross.value, gross.unit)}`,
          fontSize: 7, color: MUTED, margin: [0, 1, 0, 0],
        });
      }
      lines.push(
        { text: fmtValue(m.value, m.unit), fontSize: 22, bold: true, color: m.metricKey === 'total_profit' ? (m.value >= 0 ? UP : DOWN) : INK, margin: [0, 2, 0, 1] },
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

  // Breakdown table.
  if (breakdown.length && sec.name !== 'suvidha') {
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
                text: d.text.replace(" vs prev day", ""),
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

  // Trend chart — stacked composition for breakdown reports, single-series otherwise.
  const forecastPts = seriesRows
    .filter((s) => s.seriesKey === sec.series && s.kind === "forecast")
    .map((s) => ({
      pointDate: s.pointDate,
      value: s.value,
      low: s.lowerBound,
      high: s.upperBound,
    }))
    .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
  const actualDates = [
    ...new Set(
      seriesRows.filter((s) => s.kind !== "forecast").map((s) => s.pointDate),
    ),
  ].sort();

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
      if (i > 0 && i % 2 === 0) title.pageBreak = "before";
      block.push(title);
      const actual = seriesRows
        .filter((s) => s.seriesKey === mc.series && s.kind !== "forecast")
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
          height: 240,
          color: sec.color,
        }),
        width: 515,
      });
    });
  } else if (sec.components && actualDates.length) {
    const components = sec.components.map((key, i) => {
      const byDate = {};
      seriesRows
        .filter((s) => s.seriesKey === key && s.kind !== "forecast")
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
        height: 280,
      }),
      width: 515,
    });
    block.push({
      text: "Stacked = category breakdown · dashed = 1-day total forecast · shaded = 95% range",
      fontSize: 7,
      color: MUTED,
      italics: true,
      margin: [12, 4, 0, 0],
    });
  } else if (actualDates.length) {
    if (sec.seriesLabel) {
      block.push({
        text: sec.seriesLabel,
        fontSize: 11,
        bold: true,
        color: INK,
        margin: [12, 8, 0, 3],
      });
    }
    const actual = seriesRows
      .filter((s) => s.seriesKey === sec.series && s.kind !== "forecast")
      .map((s) => ({ pointDate: s.pointDate, value: s.value }))
      .sort((a, b) => (a.pointDate < b.pointDate ? -1 : 1));
    const chart =
      sec.chartType === "bar"
        ? barChart
        : sec.chartType === "area-basic"
          ? areaBasicChart
          : areaChart;
    block.push({
      svg: chart(actual, forecastPts, {
        width: 515,
        height: 280,
        color: sec.color,
      }),
      width: 515,
    });
    if (forecastPts.length) {
      const cap =
        sec.chartType === "bar"
          ? "Solid bars = actual · faded = 1-day forecast · shaded = 95% range"
          : "Solid = actual · dashed = 1-day forecast · shaded = 95% range";
      block.push({
        text: cap,
        fontSize: 7,
        color: MUTED,
        italics: true,
        margin: [12, 4, 0, 0],
      });
    }
  }

  return block;
}

const COVER_KPIS = [
  // Row 1: Collections
  { key: "total_collection", label: "Total Collection" },
  { key: "subscription_collection", label: "Subscription Collection" },
  { key: "wallet_collection", label: "Wallet Collection" },
  { key: "suvidha_collected", label: "Suvidha Collection" },

  // Row 2: Revenues
  { key: "total_revenue", label: "Total Revenue" },
  { key: "rev_subscription_revenue", label: "Subscription Revenue" },
  { key: "rev_booking_revenue", label: "Booking Revenue" },
  { key: "suvidha_total_revenue", label: "Suvidha Revenue" }, // Swapped here

  // Row 3: Profit & Expenses
  { key: "total_profit", label: "Total Profit" },
  { key: "profit_total_expense", label: "Total Expense" },
  { key: "total_expense", label: "Marketing Expense" },
  { key: "total_tech_expense", label: "Tech Expense" },

  // Row 4: Wallet
  { key: "wallet_topup", label: "Wallet Recharge" },
  { key: "wallet_consumption", label: "Wallet Consumption" },
  { key: "booking_consumption", label: "Wallet Booking Consumption" },
  { key: "suvidha_consumption", label: "Wallet Suvidha Consumption" },

  // Row 5: Suvidha
  { key: "suvidha_tax", label: "Suvidha Govt Amount" },
  { key: "suvidha_taxes_revenue", label: "Taxes Revenue" },
  { key: "suvidha_challan_revenue", label: "Challan Revenue" },
  { key: null, label: "" },

  // Row 6: Users
  { key: "onboarded_users", label: "Onboarded Users" },
  { key: "active_users_7d", label: "Active Users - 7 days" },
  { key: "active_users_30d", label: "Active Users 30 days" },
  { key: "total_unique_drivers", label: "Total Paid Unique Drivers" }
];

function buildDoc({ metrics, series }, reportDate) {
  // Ordered and labeled list of KPIs for the cover grid
  const kpis = [];
  for (const def of COVER_KPIS) {
    if (def.key === null) {
      kpis.push({ metricKey: null, metricLabel: "", value: null, priorValue: null, pctDelta: null, unit: "" });
      continue;
    }
    const found = metrics.find((m) => m.metricKey === def.key);
    if (found) {
      kpis.push({
        ...found,
        metricLabel: def.label
      });
    }
  }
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
      text: "DAILY REPORT",
      fontSize: 48,
      bold: true,
      color: CW_WHITE,
    },
    {
      absolutePosition: { x: 50, y: 510 },
      text: prettyDate(reportDate),
      fontSize: 16,
      color: CW_TAGLINE,
    },
    // Empty flow element that triggers the page break — all visible cover content is
    // absolute-positioned, so the document flow on page 1 is otherwise empty.
    { text: "", pageBreak: "after" },
  ];

  content.push(
    {
      text: "KEY METRICS",
      fontSize: 8,
      bold: true,
      color: MUTED,
      characterSpacing: 0.5,
      margin: [0, 0, 0, 2],
    },
    {
      text: "*Note: All revenue figures are GST-excluded.",
      fontSize: 8,
      color: MUTED,
      italics: true,
      margin: [0, 0, 0, 8],
    },
    kpiGrid(kpis),
  );

  // one block per report section
  for (const sec of SECTIONS) {
    const rows = series.filter((s) => s.reportName === sec.name);
    content.push(...reportSection(sec, metrics, rows));
  }

  // Closing disclaimer page — flags that the report is still under construction.
  content.push(
    { text: "", pageBreak: "before" },
    {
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

  return {
    pageSize: "A4",
    pageMargins: [40, 44, 40, 48],
    // liga:false — Roboto's fi/fl ligature glyphs embed a broken ToUnicode map in
    // pdfmake, so copied/extracted text drops a char ("significant" -> "signifcant").
    defaultStyle: {
      font: "Roboto",
      fontSize: 10,
      color: INK,
      fontFeatures: { liga: false },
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

async function renderPdf(reportDate, outDir) {
  outDir = outDir || path.join(__dirname, "..", "out");
  console.log(`render — reportDate ${reportDate} (IST)`);

  const data = await fetchData(reportDate);
  if (!data.metrics.length) {
    throw new Error(
      `no rows in reporting.ReportMetrics for ${reportDate} — run the rollup first`,
    );
  }

  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `report-${reportDate}.pdf`);
  await pdfmake.createPdf(buildDoc(data, reportDate)).write(outFile);
  console.log(`wrote ${outFile}`);
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try {
    await renderPdf(reportDate);
  } catch (e) {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { renderPdf };
