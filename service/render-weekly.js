// Render the weekly executive PDF from reporting.ReportMetricsWeekly / ReportTimeseriesWeekly.
// Reuses service/render.js's layout engine via its grain-neutral cfg.
//   REPORT_DATE=YYYY-MM-DD   any date; renders the latest complete ISO week <= it
// Output: ./out/report-weekly-<weekEndSun>.pdf
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const { yesterdayIST, lastCompleteWeekEnd, weekStartMonday, formatWeekLabel, formatWeekRange } = require("../reports/lib");
const { renderPdf } = require("./render");

function weeklyCfg(reportWeekEnd) {
  const weekStart = weekStartMonday(reportWeekEnd);
  return {
    heroTitle: "WEEKLY REPORT",
    deltaSuffix: "vs prev week",
    xLabelFormatter: formatWeekLabel, // Monday key -> '18 May'
    includeMonthPage: false,
    includeForecastCaption: false,
    metricsTable: "ReportMetricsWeekly",
    seriesTable: "ReportTimeseriesWeekly",
    subtitle: formatWeekRange(weekStart, reportWeekEnd),
    sectionTitle: {
      daily_arpu: { title: "Weekly ARPU", caption: "Revenue per Weekly Paying Driver" },
    },
    chartCaption: "Each point = the week ending that Sunday (Mon–Sun ISO week).",
    filePrefix: "report-weekly",
  };
}

async function renderWeeklyPdf(reportWeekEnd, outDir) {
  return renderPdf(reportWeekEnd, outDir, weeklyCfg(reportWeekEnd));
}

async function cliMain() {
  const reportWeekEnd = lastCompleteWeekEnd(process.env.REPORT_DATE || yesterdayIST());
  try {
    await renderWeeklyPdf(reportWeekEnd);
  } catch (e) {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  }
}

if (require.main === module) cliMain();
module.exports = { renderWeeklyPdf };
