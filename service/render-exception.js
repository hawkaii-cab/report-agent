// Render the daily exception summary PDF from reporting.ReportExceptions.
// reports/run-exception.js computes every flag and number; this module only lays them out.
//   REPORT_DATE=YYYY-MM-DD   override the report day (default: yesterday IST)
// Output: ./out/summary-<date>.pdf  (filename must stay in sync with the `summary` grain's
// filePrefix in service/notify.js — that is how notify locates the rendered file.)
//
// Render contract, same as service/render.js: this file reads ONLY reporting.* — never a
// source table. If something is missing from the page, check ReportExceptions first.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const pdfmake = require("pdfmake");
const { query, yesterdayIST } = require("../reports/lib");

// Bundled in-repo so they ship with the deploy — the Cloud Run buildpack image has no
// system Ubuntu fonts (see service/render.js).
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

// brand palette, matching service/render.js
const INDIGO = "#1E104E";
const PLUM = "#452E5A";
const CORAL = "#FF653F";
const GOLD_INK = "#E0A21A";
const INK = INDIGO;
const MUTED = "#6b7280";
const GREEN = "#16a34a";
const RED = "#dc2626";
const CARD = "#f4f6f9";
const RULE = "#e3e6ec";

// One accent per report, matching the hues those sections use in the full reports.
const REPORT_COLOR = { business: INDIGO, product: "#0d9488", suvidha: "#ea580c", lead: "#7c3aed" };
const REPORT_META = {
  business: { label: "BUSINESS", blurb: "revenue · collection · profit · wallet · trips" },
  product: { label: "PRODUCT", blurb: "feature funnels · app usage · activity" },
  suvidha: { label: "SUVIDHA", blurb: "services · challan · taxes" },
  lead: { label: "LEAD MODEL", blurb: "trip pipeline · deposits · lead sales" },
};
const SEV = {
  critical: { label: "CRITICAL", color: CORAL },
  watch: { label: "WATCH", color: GOLD_INK },
  good: { label: "GOOD", color: GREEN },
};

const MAX_PER_REPORT = 4;

// --- formatting ---
const num = (v) => Math.round(Number(v) || 0).toLocaleString("en-IN");
const fmtValue = (v, unit) => {
  if (v == null) return "—";
  if (unit === "pct") return num(v) + "%";
  if (unit === "seconds") {
    const s = Math.round(Number(v)), m = Math.floor(s / 60);
    return m > 0 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
  }
  const n = Number(v);
  return (n < 0 ? "-" : "") + (unit === "inr" ? "₹" : "") + num(Math.abs(n));
};
const ordinal = (n) => {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};
const prettyDate = (d) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", {
    weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
  });

// Severity chip as a one-cell fillColor table. Width is computed rather than 'auto' —
// pdfmake under-measures a table nested in a columns entry and breaks short labels
// across two lines ("DATA" became "DAT / A").
function chip(label, color) {
  return {
    width: label.length * 4.3 + 10, margin: [0, 0, 6, 0],
    table: {
      widths: ["*"],
      body: [[{ text: label, color: "#FFFFFF", bold: true, fontSize: 6.5, alignment: "center",
        fillColor: color, border: [false, false, false, false], margin: [0, 1, 0, 1] }]],
    },
    layout: "noBorders",
  };
}

// --- vector charts (no ECharts — keeps the page light) ---
function sparkline(values, color, w = 96, h = 24) {
  const vals = (values || []).filter((v) => v != null).map(Number);
  if (vals.length < 3) return { text: "" };
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const x = (i) => (i / (vals.length - 1)) * w;
  const y = (v) => h - ((v - min) / span) * h;
  const canvas = [{ type: "line", x1: 0, y1: h + 3, x2: w, y2: h + 3, lineWidth: 0.5, lineColor: RULE }];
  for (let i = 1; i < vals.length; i++) {
    canvas.push({ type: "line", x1: x(i - 1), y1: y(vals[i - 1]), x2: x(i), y2: y(vals[i]), lineWidth: 1.1, lineColor: color });
  }
  canvas.push({ type: "ellipse", x: x(vals.length - 1), y: y(vals[vals.length - 1]), r1: 2.2, r2: 2.2, color });
  return { canvas, margin: [0, 2, 0, 0] };
}

// The 95% forecast interval with today's value marked — shows at a glance how far outside
// normal a value landed, which a bare percentage cannot convey.
function bandGauge(f, w = 96, h = 8) {
  if (f.expectedLow == null || f.expectedHigh == null) return { text: "" };
  const lo = f.expectedLow, hi = f.expectedHigh, v = f.value;
  const pad = (hi - lo) * 0.55 || Math.abs(v) * 0.2 || 1;
  const aMin = Math.min(lo - pad, v), aMax = Math.max(hi + pad, v);
  const span = aMax - aMin || 1;
  const px = (x) => ((x - aMin) / span) * w;
  const inBand = v >= lo && v <= hi;
  return {
    canvas: [
      { type: "rect", x: 0, y: h / 2 - 1, w, h: 2, color: RULE },
      { type: "rect", x: px(lo), y: 0, w: Math.max(px(hi) - px(lo), 1.5), h, color: "#cfe3d4" },
      { type: "rect", x: Math.min(Math.max(px(v) - 1.2, 0), w - 2.4), y: -2, w: 2.4, h: h + 4, color: inBand ? GREEN : CORAL },
    ],
    margin: [0, 3, 0, 0],
  };
}

// Why this item is on the page at all.
function evidenceText(f) {
  const bits = [];
  if (f.bandBreach) bits.push({ text: `outside expected ${fmtValue(f.expectedLow, f.unit)}–${fmtValue(f.expectedHigh, f.unit)}`, color: CORAL });
  if (f.zScore != null && Math.abs(f.zScore) >= 2) bits.push({ text: `${Math.abs(f.zScore).toFixed(1)}σ from 28-day norm`, color: MUTED });
  if (f.streakDays >= 3) bits.push({ text: `${ordinal(f.streakDays)} day moving the wrong way (${Number(f.streakMovePct).toFixed(1)}% cumulative)`, color: MUTED });
  if (f.windowPct != null) {
    bits.push({
      text: `14-day trend ${f.windowPct >= 0 ? "+" : ""}${Number(f.windowPct).toFixed(1)}% ` +
        `(${fmtValue(f.windowPrior, f.unit)} → ${fmtValue(f.windowRecent, f.unit)} median)`,
      color: f.severity === "good" ? GREEN : CORAL,
    });
  }
  if (f.suspectDataGap) bits.push({ text: "below any value in 60 days — VERIFY DATA FIRST", color: RED });
  if (f.provisional) bits.push({ text: "short baseline — provisional", color: MUTED });
  const out = [];
  bits.forEach((b, i) => {
    if (i) out.push({ text: "  ·  ", color: RULE, fontSize: 7 });
    out.push({ ...b, fontSize: 7 });
  });
  return out;
}

function metricRow(f) {
  const sev = SEV[f.severity] || SEV.watch;
  const delta = f.pctDelta == null ? null : {
    text: `${f.pctDelta >= 0 ? "+" : ""}${Number(f.pctDelta).toFixed(1)}%`,
    color: f.pctDelta >= 0 ? GREEN : RED, bold: true, fontSize: 9.5,
  };
  return {
    columns: [
      {
        stack: [
          { columns: [chip(sev.label, sev.color), { text: f.displayLabel, bold: true, fontSize: 9.5, color: INK, width: "*", margin: [0, 1, 0, 0] }], columnGap: 0 },
          {
            columns: [
              { text: fmtValue(f.value, f.unit), fontSize: 12, bold: true, color: INK, width: "auto", margin: [0, 2, 8, 0] },
              delta ? { ...delta, width: "auto", margin: [0, 5, 0, 0] } : { text: "", width: "auto" },
            ],
          },
          { text: evidenceText(f), margin: [0, 1, 0, 0] },
          f.insightText ? { text: f.insightText, fontSize: 8, color: PLUM, italics: true, margin: [0, 3, 0, 0] } : {},
        ],
      },
      {
        width: 104,
        stack: [
          sparkline(f.detail.trail, f.severity === "critical" ? CORAL : GOLD_INK),
          { text: "last 14 days", fontSize: 5.5, color: MUTED, alignment: "center", margin: [0, 6, 0, 0] },
          bandGauge(f),
          f.expectedLow != null ? { text: "vs forecast band", fontSize: 5.5, color: MUTED, alignment: "center", margin: [0, 5, 0, 0] } : {},
        ],
      },
    ],
    columnGap: 10,
  };
}

// A stalled expense source. Deliberately loud: the stored figure decays ~5%/day and reads
// as a cost saving, so the danger is that nobody notices anything is wrong at all.
function stallRow(f) {
  const d = f.detail;
  return {
    stack: [
      {
        columns: [chip("CRITICAL", CORAL), chip("DATA", RED),
          { text: f.displayLabel, bold: true, fontSize: 9.5, color: INK, width: "*", margin: [0, 1, 0, 0] }],
        columnGap: 0,
      },
      {
        text: [
          { text: `₹0 real ${String(d.component || "").toLowerCase()} spend for ${d.stallDays} days`, fontSize: 11, bold: true, color: RED },
          { text: `   ·   last movement ${d.stallSince}`, fontSize: 8, color: MUTED },
        ],
        margin: [0, 3, 0, 0],
      },
      {
        text: `Month-to-date total frozen at ${fmtValue(d.frozenMtd, "inr")} since then. The report still shows ` +
          `${fmtValue(d.storedValue, "inr")} because expense is stored as month-to-date total ÷ day-of-month — ` +
          `with the source frozen that number falls about 5% a day on its own and reads as a genuine cost ` +
          `saving. Total Expense and Profit are understated until it is fixed.`,
        fontSize: 8, color: PLUM, margin: [0, 3, 0, 0], lineHeight: 1.25,
      },
      f.insightText ? { text: f.insightText, fontSize: 8, color: PLUM, italics: true, margin: [0, 3, 0, 0] } : {},
    ],
  };
}

// Revenue trending down while total expense trends up — both legs over 14 days.
function squeezeRow(f) {
  const d = f.detail;
  const leg = (label, o) => ({
    width: "*",
    stack: [
      { text: label, fontSize: 6.5, color: MUTED, bold: true },
      { text: `${o.pct >= 0 ? "+" : ""}${Number(o.pct).toFixed(1)}%`, fontSize: 13, bold: true, color: RED, margin: [0, 2, 0, 0] },
      { text: `${fmtValue(o.prior, "inr")} → ${fmtValue(o.recent, "inr")}`, fontSize: 7.5, color: MUTED },
    ],
  });
  return {
    stack: [
      {
        columns: [chip("CRITICAL", CORAL), chip("14-DAY SQUEEZE", PLUM),
          { text: f.displayLabel, bold: true, fontSize: 9.5, color: INK, width: "*", margin: [0, 1, 0, 0] }],
        columnGap: 0,
      },
      {
        columns: [leg("REVENUE (7d median)", d.revenue), leg("TOTAL EXPENSE (7d median)", d.cost)],
        columnGap: 16, margin: [0, 4, 0, 0],
      },
      { text: f.insightText || d.why, fontSize: 8, color: PLUM, italics: true, margin: [0, 4, 0, 0] },
    ],
  };
}

function divergenceRow(f) {
  const d = f.detail;
  const arrow = (v) => (v >= 0 ? "▲" : "▼");
  const col = (v) => (v >= 0 ? GREEN : RED);
  const sev = SEV[f.severity] || SEV.watch;
  return {
    stack: [
      {
        columns: [chip(sev.label, sev.color), chip("DIVERGENCE", PLUM),
          { text: f.displayLabel, bold: true, fontSize: 9.5, color: INK, width: "*", margin: [0, 1, 0, 0] }],
        columnGap: 0,
      },
      {
        text: [
          { text: `${arrow(d.fell.pctDelta)} ${d.fell.label} `, fontSize: 8.5, color: INK },
          { text: `${Number(d.fell.pctDelta).toFixed(1)}%`, fontSize: 8.5, bold: true, color: col(d.fell.pctDelta) },
          { text: `  to ${fmtValue(d.fell.value, d.fell.unit)}`, fontSize: 7.5, color: MUTED },
          { text: "        ", fontSize: 8.5 },
          { text: `${arrow(d.rose.pctDelta)} ${d.rose.label} `, fontSize: 8.5, color: INK },
          { text: `+${Number(d.rose.pctDelta).toFixed(1)}%`, fontSize: 8.5, bold: true, color: col(d.rose.pctDelta) },
          { text: `  to ${fmtValue(d.rose.value, d.rose.unit)}`, fontSize: 7.5, color: MUTED },
        ],
        margin: [0, 3, 0, 0],
      },
      { text: f.insightText || d.why, fontSize: 8, color: PLUM, italics: true, margin: [0, 3, 0, 0] },
    ],
  };
}

function reportHeader(key, meta, flagged, scanned) {
  const color = REPORT_COLOR[key] || INDIGO;
  return {
    table: {
      widths: ["*"],
      body: [[{
        border: [false, false, false, false], fillColor: color, margin: [9, 5, 9, 5],
        columns: [
          { text: meta.label, color: "#FFFFFF", bold: true, fontSize: 9, width: "auto" },
          { text: meta.blurb, color: "#FFFFFF", fontSize: 6.5, width: "*", margin: [8, 2, 0, 0] },
          { text: `${flagged} flagged of ${scanned} scanned`, color: "#FFFFFF", fontSize: 6.5, width: "auto", alignment: "right", margin: [0, 2, 0, 0] },
        ],
      }]],
    },
    layout: "noBorders",
    margin: [0, 0, 0, 8],
  };
}

// --- data ---
async function fetchExceptions(reportDate) {
  const rows = await query(
    "SELECT report, kind, severity, rank, score, sourceReport, section, metricKey, metricLabel, " +
    "displayLabel, unit, value, priorValue, pctDelta, expectedLow, expectedHigh, zScore, " +
    "streakDays, streakMovePct, windowPct, windowPrior, windowRecent, suspectDataGap, " +
    "provisional, insightText, detailJson " +
    "FROM `bwi-cabswalle.reporting.ReportExceptions` " +
    "WHERE reportDate = DATE(@d) AND reportName = 'exception_summary' ORDER BY rank",
    { d: reportDate }
  );
  return rows.map((r) => ({
    ...r,
    value: r.value == null ? null : Number(r.value),
    bandBreach: r.expectedLow != null && r.expectedHigh != null &&
      (Number(r.value) < Number(r.expectedLow) || Number(r.value) > Number(r.expectedHigh)),
    detail: r.detailJson ? JSON.parse(r.detailJson) : {},
  }));
}

function buildDoc(rows, reportDate) {
  const header = rows.find((r) => r.kind === "verdict") || { detail: {} };
  const stats = header.detail.stats || {};
  const perReport = header.detail.perReport || {};
  const order = header.detail.order || ["business", "product", "suvidha", "lead"];
  const findings = rows.filter((r) => r.kind !== "verdict" && r.severity !== "good");
  const positives = rows.filter((r) => r.severity === "good");

  const content = [];

  content.push({
    table: {
      widths: ["*"],
      body: [[{
        border: [false, false, false, false], fillColor: INDIGO, margin: [14, 10, 14, 10],
        stack: [
          {
            columns: [
              { text: "cabswale", color: "#FFC85C", bold: true, fontSize: 11, width: "auto" },
              { text: "EXCEPTION SUMMARY", color: "#FFFFFF", bold: true, fontSize: 11, width: "*", margin: [8, 0, 0, 0] },
              { text: prettyDate(reportDate), color: "#B9A9D6", fontSize: 8.5, width: "auto", alignment: "right", margin: [0, 2, 0, 0] },
            ],
          },
          {
            text: "Business · Product · Suvidha · Lead — what is outside normal today. Everything else is inside its expected range.",
            color: "#B9A9D6", fontSize: 7.5, margin: [0, 4, 0, 0],
          },
        ],
      }]],
    },
    layout: "noBorders",
    margin: [0, 0, 0, 10],
  });

  if (header.displayLabel) {
    content.push({
      table: {
        widths: ["*"],
        body: [[{
          border: [false, false, false, false], fillColor: CARD, margin: [12, 8, 12, 8],
          stack: [
            { text: "TODAY IN ONE LINE", fontSize: 6.5, bold: true, color: MUTED, margin: [0, 0, 0, 3] },
            { text: header.displayLabel, fontSize: 10, color: INK, bold: true, lineHeight: 1.15 },
            header.insightText
              ? { text: [{ text: "CHECK FIRST:  ", fontSize: 7.5, bold: true, color: CORAL }, { text: header.insightText, fontSize: 8, color: PLUM }], margin: [0, 5, 0, 0] }
              : {},
          ],
        }]],
      },
      layout: "noBorders",
      margin: [0, 0, 0, 10],
    });
  }

  const clear = [];
  for (const key of order) {
    const meta = REPORT_META[key];
    const pr = perReport[key] || { scanned: 0, flagged: 0 };
    if (!pr.scanned) continue;
    const mine = findings.filter((f) => f.report === key);
    const myGood = positives.filter((f) => f.report === key);
    if (!mine.length && !myGood.length) { clear.push({ key, meta, scanned: pr.scanned }); continue; }

    content.push(reportHeader(key, meta, mine.length, pr.scanned));
    const shown = mine.slice(0, MAX_PER_REPORT);
    shown.forEach((f, i) => {
      if (i > 0) content.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.6, lineColor: RULE }], margin: [0, 7, 0, 7] });
      content.push(
        f.kind === "stall" ? stallRow(f)
          : f.kind === "squeeze" ? squeezeRow(f)
            : f.kind === "divergence" ? divergenceRow(f)
              : metricRow(f)
      );
    });
    if (mine.length > shown.length) {
      content.push({
        text: `+ ${mine.length - shown.length} more ${meta.label.toLowerCase()} item(s) below the top ${MAX_PER_REPORT} — see the full report.`,
        fontSize: 7, color: MUTED, italics: true, margin: [0, 7, 0, 0],
      });
    }
    // Good news rides at the end of its own block, never competing for the top of the page.
    if (myGood.length) {
      content.push({
        table: {
          widths: ["*"],
          body: [[{
            border: [false, false, false, false], fillColor: "#eef7f0", margin: [10, 6, 10, 6],
            stack: myGood.slice(0, 3).map((p) => ({
              text: [
                { text: "▼ ", fontSize: 9, color: GREEN, bold: true },
                { text: `${p.displayLabel}  `, fontSize: 8.5, bold: true, color: INK },
                { text: `${Number(p.windowPct).toFixed(1)}% over 14 days`, fontSize: 8.5, bold: true, color: GREEN },
                { text: `  (${fmtValue(p.windowPrior, p.unit)} → ${fmtValue(p.windowRecent, p.unit)} median) — moving the right way`, fontSize: 7.5, color: MUTED },
              ],
              margin: [0, 1, 0, 1],
            })),
          }]],
        },
        layout: "noBorders",
        margin: [0, 8, 0, 0],
      });
    }
    content.push({ text: "", margin: [0, 0, 0, 12] });
  }

  if (clear.length) {
    content.push({
      table: {
        widths: ["*"],
        body: [[{
          border: [false, false, false, false], fillColor: "#eef7f0", margin: [12, 8, 12, 8],
          stack: [
            { text: "NOTHING FLAGGED", fontSize: 6.5, bold: true, color: GREEN, margin: [0, 0, 0, 4] },
            ...clear.map((g) => ({
              text: [
                { text: `${g.meta.label}  `, bold: true, fontSize: 8.5, color: INK },
                { text: `all ${g.scanned} tracked metrics inside expected range — ${g.meta.blurb}`, fontSize: 8, color: MUTED },
              ],
              margin: [0, 1, 0, 1],
            })),
          ],
        }]],
      },
      layout: "noBorders",
      margin: [0, 0, 0, 10],
    });
  }

  content.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.6, lineColor: RULE }], margin: [0, 4, 0, 7] });
  content.push({
    text: [
      { text: `${stats.scanned || 0}`, bold: true, color: INK, fontSize: 8 },
      { text: " daily metrics scanned across 4 reports   ·   ", color: MUTED, fontSize: 8 },
      { text: `${stats.critical || 0}`, bold: true, color: CORAL, fontSize: 8 },
      { text: " critical   ·   ", color: MUTED, fontSize: 8 },
      { text: `${stats.watch || 0}`, bold: true, color: GOLD_INK, fontSize: 8 },
      { text: " watch   ·   ", color: MUTED, fontSize: 8 },
      { text: `${Math.max((stats.scanned || 0) - (stats.flagged || 0), 0)}`, bold: true, color: GREEN, fontSize: 8 },
      { text: " inside expected range", color: MUTED, fontSize: 8 },
    ],
  });
  // Expense figures settle late — syncGcpCostToTechExp only fills up to day-before-yesterday,
  // and ad billing lands a day behind. Dates are NOT shifted (that would misalign expense
  // against every other metric on the page), so the lag is stated instead.
  const hasExpense = rows.some((r) =>
    r.kind === "stall" || r.kind === "squeeze" || r.metricKey === "profit_total_expense");
  if (hasExpense) {
    content.push({
      text: "Expense figures settle roughly one day late — an expense value here is typically the " +
        "previous day's spend. Dates are not shifted, so it stays comparable with the full report.",
      fontSize: 6.5, color: MUTED, italics: true, margin: [0, 6, 0, 0],
    });
  }
  content.push({
    text: "Flags are computed from AI.FORECAST 95% prediction intervals, 28-day z-scores, decline streaks, " +
      "14-day window trends and declared divergence rules. Written commentary is AI-generated from those " +
      "flags only — no number on this page comes from the model.",
    fontSize: 6.5, color: MUTED, margin: [0, 6, 0, 0],
  });

  return {
    pageSize: "A4",
    pageMargins: [40, 34, 40, 34],
    defaultStyle: { font: "Ubuntu", fontSize: 9, color: INK },
    footer: (page, count) => ({
      columns: [
        { text: "cabswale — confidential", fontSize: 7, color: MUTED },
        { text: `${page} / ${count}`, fontSize: 7, color: MUTED, alignment: "right" },
      ],
      margin: [40, 0, 40, 0],
    }),
    content,
  };
}

async function renderExceptionPdf(reportDate, outDir) {
  outDir = outDir || path.join(__dirname, "..", "out");
  console.log(`render exception summary — reportDate ${reportDate} (IST)`);
  const rows = await fetchExceptions(reportDate);
  if (!rows.length) {
    throw new Error(`no rows in reporting.ReportExceptions for ${reportDate} — run the exception rollup first`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `summary-${reportDate}.pdf`);
  await pdfmake.createPdf(buildDoc(rows, reportDate)).write(outFile);
  console.log(`wrote ${outFile}`);
  return outFile;
}

async function main() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  await renderExceptionPdf(reportDate);
}

if (require.main === module) {
  main().catch((e) => { console.error("FATAL:", e.stack || e.message || e); process.exit(1); });
}

module.exports = { renderExceptionPdf };
