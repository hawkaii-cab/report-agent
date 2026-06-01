require("dotenv").config({
  path: require("path").join(__dirname, ".env"),
  quiet: true,
});
const functions = require("@google-cloud/functions-framework");
const { yesterdayIST, lastCompleteWeekEnd } = require("./reports/lib");
const { runRollup } = require("./reports/run");
const { runWeeklyRollup } = require("./reports/run-weekly");
const { renderPdf } = require("./service/render");
const { renderWeeklyPdf } = require("./service/render-weekly");
const { notify } = require("./service/notify");

const OUT_DIR = process.env.OUT_DIR || "/tmp";

// One HTTP entry point, dispatched by ?type=daily|weekly (default daily). Each grain
// runs the same shape — rollup → render → notify — over its own tables/templates.
//   POST /                      daily report for yesterday IST
//   POST /?type=weekly          weekly report for the latest complete ISO week
//   POST /?date=2026-05-19      backfill a specific day (daily)
//   POST /?type=weekly&date=…   weekly report for the week ending on/just before date
functions.http("runDailyReport", async (req, res) => {
  const type = req.query.type || req.body?.type || "daily";
  const dateArg = req.query.date || req.body?.date || process.env.REPORT_DATE;
  const t0 = Date.now();
  const durations = {};
  try {
    if (type === "weekly") {
      const weekEnd = lastCompleteWeekEnd(dateArg || yesterdayIST());
      let t = Date.now();
      await runWeeklyRollup(weekEnd);
      durations.rollup = Date.now() - t;
      t = Date.now();
      await renderWeeklyPdf(weekEnd, OUT_DIR);
      durations.render = Date.now() - t;
      t = Date.now();
      const r = await notify(weekEnd, OUT_DIR, "weekly");
      durations.notify = Date.now() - t;
      return res.status(200).json({
        ok: true,
        type,
        reportDate: weekEnd,
        totalMs: Date.now() - t0,
        durations,
        notify: r,
      });
    }

    // daily (default)
    const reportDate = dateArg || yesterdayIST();
    let t = Date.now();
    await runRollup(reportDate);
    durations.rollup = Date.now() - t;
    t = Date.now();
    await renderPdf(reportDate, OUT_DIR);
    durations.render = Date.now() - t;
    t = Date.now();
    const r = await notify(reportDate, OUT_DIR);
    durations.notify = Date.now() - t;
    return res.status(200).json({
      ok: true,
      type,
      reportDate,
      totalMs: Date.now() - t0,
      durations,
      notify: r,
    });
  } catch (e) {
    console.error("FATAL:", e.stack || e.message || e);
    return res.status(500).json({
      ok: false,
      type,
      error: String(e.message || e),
      durations,
    });
  }
});
