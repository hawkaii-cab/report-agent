// Merged executive PDF — one report, generated daily, every section shows the same metric
// at three horizons: a big DAILY chart (7 complete days + AI.FORECAST dashed tail) over a
// small WEEKLY (7 complete ISO weeks) and small MONTHLY (7 complete months) pair. Flow
// metrics also carry a dashed hollow in-progress "to-date" point (kind wtd/mtd) that grows
// daily; stock metrics show complete periods only. ~2 sections/page.
//
// Reads ONLY reporting.* tables (render contract): ReportMetrics / ReportTimeseries (daily,
// incl. forecast + wtd/mtd partials), and the *Weekly / *Monthly tables (latest reportDate).
//   REPORT_DATE=YYYY-MM-DD   the daily report day (default: yesterday IST)
// Output: ./out/report-<date>.pdf   (same filename as the daily report it replaces)
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const echarts = require("echarts");
const pdfmake = require("pdfmake");
const { query, yesterdayIST, istDateString, weekStartMonday, monthStart,
  formatWeekLabel, formatMonthLabel } = require("../reports/lib");
const { areaBasicChart, fmtShort } = require("./charts");

const FONT_DIR = path.join(path.dirname(require.resolve("pdfmake/package.json")), "fonts", "Roboto");
pdfmake.setFonts({ Roboto: {
  normal: path.join(FONT_DIR, "Roboto-Regular.ttf"), bold: path.join(FONT_DIR, "Roboto-Medium.ttf"),
  italics: path.join(FONT_DIR, "Roboto-Italic.ttf"), bolditalics: path.join(FONT_DIR, "Roboto-MediumItalic.ttf"),
}});
pdfmake.setLocalAccessPolicy((p) => p.startsWith(FONT_DIR));
pdfmake.setUrlAccessPolicy(() => false);

// --- brand palette ---
const INDIGO = "#1E104E";   // primary line / ink / headings
const PLUM = "#452E5A";     // secondary
const CORAL = "#FF653F";    // accent — section underline + in-progress dashed point
const GOLD = "#FFC85C";     // cover highlight
const INK = "#1E104E", MUTED = "#6b7280", UP = "#16a34a", DOWN = "#dc2626";

// Sections in order. seriesKey = the section's primary metric (also its headline metricKey).
// flow=true gets the dashed to-date partial on the weekly/monthly charts; stock=false doesn't.
const SECTIONS = [
  { name: "value_drivers",  title: "Value Drivers (Paid)",  key: "total_unique_drivers",  unit: "count", flow: true },
  { name: "collection",     title: "Collection",            key: "total_collection",      unit: "inr",   flow: true },
  { name: "revenue",        title: "Revenue",               key: "total_revenue",         unit: "inr",   flow: true },
  { name: "profit",         title: "Profit",                key: "total_profit",          unit: "inr",   flow: true },
  { name: "subscription",   title: "Subscription Revenue",  key: "subscription_revenue",  unit: "inr",   flow: true },
  { name: "booking",        title: "Booking Revenue",       key: "booking_revenue",       unit: "inr",   flow: true },
  { name: "suvidha",        title: "Suvidha Revenue",       key: "suvidha_total_revenue", unit: "inr",   flow: true },
  { name: "consumption",    title: "Wallet Consumption",    key: "wallet_consumption",    unit: "inr",   flow: true },
  { name: "expenses",       title: "Marketing Expenses",    key: "total_expense",         unit: "inr",   flow: true },
  { name: "tech_expenses",  title: "Tech Expenses",         key: "total_tech_expense",    unit: "inr",   flow: true },
  { name: "other_expenses", title: "Other Expenses",        key: "total_other_expense",   unit: "inr",   flow: true },
  { name: "users",          title: "Onboarded Drivers",     key: "onboarded_users",       unit: "count", flow: true },
  { name: "driver_ltv",     title: "Driver LTV",            key: "driver_ltv",            unit: "inr",   flow: false },
  { name: "daily_arpu",     title: "ARPU",                  key: "daily_arpu",            unit: "inr",   flow: false },
  { name: "active_users",   title: "Active Users (7d)",     key: "active_users_7d",       unit: "count", flow: false },
];

// --- formatting ---
const num = (v) => Math.round(Number(v) || 0).toLocaleString("en-IN");
const fmtValue = (v, unit) => (unit === "inr" ? "₹" : "") + num(v);
const dstr = (v) => (v && v.value ? v.value : String(v));
const rgba = (hex, a) => { const h = hex.replace("#", ""); return `rgba(${parseInt(h.slice(0,2),16)},${parseInt(h.slice(2,4),16)},${parseInt(h.slice(4,6),16)},${a})`; };
const vGrad = (s) => ({ type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: s });

function deltaText(pct) {
  if (pct == null) return { text: "—", color: MUTED };
  const up = pct >= 0;
  return { text: `${up ? "+" : "−"}${Math.abs(pct).toFixed(1)}%`, color: up ? UP : DOWN };
}

// --- data ---
async function fetchData(reportDate) {
  const headlineMetrics = async (table, where) => query(
    `SELECT metricKey, value, pctDelta FROM \`bwi-cabswalle.reporting.${table}\` WHERE ${where}`, { d: reportDate });
  const seriesRows = async (table, where) => query(
    `SELECT reportName, seriesKey, CAST(pointDate AS STRING) AS pointDate, value, kind, lowerBound, upperBound ` +
    `FROM \`bwi-cabswalle.reporting.${table}\` WHERE ${where} ORDER BY pointDate`, { d: reportDate });
  const LATEST = (t) => `reportDate = (SELECT MAX(reportDate) FROM \`bwi-cabswalle.reporting.${t}\`)`;

  const [dm, wm, mm, ds, ws, ms] = await Promise.all([
    headlineMetrics("ReportMetrics", "reportDate = DATE(@d)"),
    headlineMetrics("ReportMetricsWeekly", LATEST("ReportMetricsWeekly")),
    headlineMetrics("ReportMetricsMonthly", LATEST("ReportMetricsMonthly")),
    seriesRows("ReportTimeseries", "reportDate = DATE(@d)"),
    seriesRows("ReportTimeseriesWeekly", LATEST("ReportTimeseriesWeekly")),
    seriesRows("ReportTimeseriesMonthly", LATEST("ReportTimeseriesMonthly")),
  ]);
  const byKey = (rows) => { const m = {}; for (const r of rows) m[r.metricKey] = r; return m; };
  return { dm: byKey(dm), wm: byKey(wm), mm: byKey(mm), ds, ws, ms };
}

const seriesFor = (rows, key, kind) => rows
  .filter((r) => r.seriesKey === key && (kind ? r.kind === kind : (r.kind == null || r.kind === "actual")))
  .map((r) => ({ pointDate: dstr(r.pointDate), value: Number(r.value) || 0, low: Number(r.lowerBound) || 0, high: Number(r.upperBound) || 0 }));
const oneFor = (rows, key, kind) => { const s = seriesFor(rows, key, kind); return s.length ? s[s.length - 1] : null; };

// Small self-scaled area panel + optional dashed hollow in-progress point.
function smallChart(points, labels, color, partial) {
  const N = points.length;
  const allLabels = partial ? [...labels, partial.label] : labels;
  const solid = partial ? [...points.map((p) => p.value), null] : points.map((p) => p.value);
  const dashed = partial ? [...Array(N - 1).fill(null), points[N - 1].value, partial.value] : null;
  const series = [{
    type: "line", data: solid, smooth: true, symbol: "circle", symbolSize: 3,
    lineStyle: { color, width: 2.5 }, itemStyle: { color },
    areaStyle: { color: vGrad([{ offset: 0, color: rgba(color, 0.34) }, { offset: 1, color: rgba(color, 0.02) }]) },
    label: { show: true, position: "top", fontSize: 8, fontWeight: "bold", color,
      formatter: (o) => (o.dataIndex === N - 1 ? fmtShort(o.value) : "") },
  }];
  if (partial) series.push({
    type: "line", data: dashed, smooth: false, symbol: "emptyCircle", symbolSize: 7,
    lineStyle: { color: CORAL, width: 2, type: "dashed" }, itemStyle: { color: CORAL },
    label: { show: true, position: "top", fontSize: 8, color: CORAL,
      formatter: (o) => (o.dataIndex === allLabels.length - 1 ? fmtShort(o.value) : "") },
  });
  const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 245, height: 116 });
  chart.setOption({ animation: false,
    grid: { left: 6, right: 46, top: 10, bottom: 18, containLabel: true },
    xAxis: { type: "category", data: allLabels, boundaryGap: false,
      axisLine: { lineStyle: { color: "#d0d0d0" } }, axisTick: { show: false },
      axisLabel: { color: "#888", fontSize: 8, interval: 0, hideOverlap: true } },
    yAxis: { type: "value", splitLine: { lineStyle: { color: "#eee" } },
      axisLabel: { color: "#aaa", fontSize: 8, formatter: fmtShort } },
    series });
  const svg = chart.renderToSVGString(); chart.dispose(); return svg;
}

function kpiCol(label, metric, unit) {
  const value = metric ? Number(metric.value) || 0 : 0;
  const d = deltaText(metric ? metric.pctDelta : null);
  return { width: "*", stack: [
    { text: label, fontSize: 7.5, color: MUTED },
    { text: fmtValue(value, unit), fontSize: 15, bold: true, color: INK, margin: [0, 1, 0, 0] },
    { text: d.text, fontSize: 8, color: d.color },
  ] };
}

function sectionBlock(sec, data, elapsed) {
  const dailyActual = seriesFor(data.ds, sec.key); // kind null/'actual'
  const dailyForecast = seriesFor(data.ds, sec.key, "forecast");
  const weekly = seriesFor(data.ws, sec.key);
  const monthly = seriesFor(data.ms, sec.key);
  const wtd = sec.flow ? oneFor(data.ds, sec.key, "wtd") : null;
  const mtd = sec.flow ? oneFor(data.ds, sec.key, "mtd") : null;

  const wkLabels = weekly.map((p) => formatWeekLabel(p.pointDate));
  const moLabels = monthly.map((p) => formatMonthLabel(p.pointDate));
  const sub = (t) => ({ text: t, fontSize: 8, color: MUTED, margin: [0, 3, 0, 1] });

  return [
    { columns: [
      { text: sec.title.toUpperCase(), fontSize: 13, bold: true, color: INK },
      { text: "daily · weekly · monthly", fontSize: 8, color: MUTED, alignment: "right", margin: [0, 4, 0, 0] },
    ], margin: [0, 0, 0, 1] },
    { canvas: [{ type: "line", x1: 0, y1: 2, x2: 515, y2: 2, lineWidth: 1.5, lineColor: CORAL }], margin: [0, 0, 0, 6] },
    { columns: [
      kpiCol("Latest day", data.dm[sec.key], sec.unit),
      kpiCol("Latest week", data.wm[sec.key], sec.unit),
      kpiCol("Latest month", data.mm[sec.key], sec.unit),
    ], margin: [0, 0, 0, 2] },
    sub("Last 7 days"),
    { svg: areaBasicChart(dailyActual, dailyForecast, { width: 515, height: 150, color: INDIGO }), width: 515 },
    { columns: [
      { width: "*", stack: [sub(sec.flow ? `Last 7 weeks  +  this week (${elapsed.wk}/7)` : "Last 7 weeks"),
        { svg: smallChart(weekly, wkLabels, INDIGO, wtd ? { value: wtd.value, label: "now" } : null), width: 245 }] },
      { width: "*", stack: [sub(sec.flow ? `Last 7 months  +  this month (${elapsed.mo})` : "Last 7 months"),
        { svg: smallChart(monthly, moLabels, INDIGO, mtd ? { value: mtd.value, label: "now" } : null), width: 245 }] },
    ], columnGap: 24 },
    { text: "", margin: [0, 0, 0, 16] },
  ];
}

function prettyDate(dateStr) {
  return new Date(dateStr + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function coverPage(reportDate) {
  return [
    { canvas: [{ type: "rect", x: 0, y: 0, w: 515, h: 150, color: INDIGO }], margin: [0, 140, 0, 0] },
    { text: "CABSWALE", fontSize: 12, bold: true, color: GOLD, absolutePosition: { x: 56, y: 168 } },
    { text: "BUSINESS REPORT", fontSize: 30, bold: true, color: "#FFFFFF", absolutePosition: { x: 56, y: 188 } },
    { text: prettyDate(reportDate), fontSize: 13, color: "#B0BBD8", absolutePosition: { x: 56, y: 226 } },
    { text: "Every metric at three horizons — daily (7 days), weekly (7 weeks), monthly (7 months).",
      fontSize: 9, color: MUTED, absolutePosition: { x: 56, y: 320 } },
    { text: "", pageBreak: "after" },
  ];
}

async function renderMergedPdf(reportDate, outDir) {
  outDir = outDir || path.join(__dirname, "..", "out");
  const data = await fetchData(reportDate);
  if (!data.ds.length) throw new Error(`no rows in reporting.ReportTimeseries for ${reportDate} — run the rollup first`);

  const today = istDateString();
  const wkMon = weekStartMonday(today);
  const elapsed = {
    wk: Math.round((Date.parse(today) - Date.parse(wkMon)) / 86400000) + 1,
    mo: `${Number(today.slice(8))}/${new Date(Date.UTC(+today.slice(0,4), +today.slice(5,7), 0)).getUTCDate()}`,
  };

  const content = [...coverPage(reportDate)];
  for (const sec of SECTIONS) content.push(...sectionBlock(sec, data, elapsed));

  const doc = {
    pageSize: "A4", pageMargins: [40, 40, 40, 40],
    footer: (cur, total) => ({ text: `CabsWale Business Report · ${prettyDate(reportDate)} · ${cur}/${total}`,
      fontSize: 7, color: MUTED, alignment: "center", margin: [0, 6, 0, 0] }),
    content, defaultStyle: { font: "Roboto" },
  };
  const outFile = path.join(outDir, `report-${reportDate}.pdf`);
  await pdfmake.createPdf(doc).write(outFile);
  console.log(`wrote ${outFile}`);
  return outFile;
}

async function cliMain() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  try { await renderMergedPdf(reportDate); }
  catch (e) { console.error("FATAL:", e.stack || e.message || e); process.exit(1); }
}

if (require.main === module) cliMain();
module.exports = { renderMergedPdf };
