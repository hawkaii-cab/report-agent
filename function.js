require("dotenv").config({
  path: require("path").join(__dirname, ".env"),
  quiet: true,
});
const functions = require("@google-cloud/functions-framework");
const { yesterdayIST } = require("./reports/lib");
const { runRollup } = require("./reports/run");
const { renderPdf } = require("./service/render");
const { notify } = require("./service/notify");

const OUT_DIR = process.env.OUT_DIR || "/tmp";

functions.http("runDailyReport", async (req, res) => {
  const reportDate =
    req.query.date ||
    req.body?.date ||
    process.env.REPORT_DATE ||
    yesterdayIST();
  const t0 = Date.now();
  const durations = {};
  try {
    let t = Date.now();
    await runRollup(reportDate);
    durations.rollup = Date.now() - t;
    t = Date.now();
    await renderPdf(reportDate, OUT_DIR);
    durations.render = Date.now() - t;
    t = Date.now();
    const r = await notify(reportDate, OUT_DIR);
    durations.notify = Date.now() - t;
    res
      .status(200)
      .json({
        ok: true,
        reportDate,
        totalMs: Date.now() - t0,
        durations,
        notify: r,
      });
  } catch (e) {
    console.error("FATAL:", e.stack || e.message || e);
    res
      .status(500)
      .json({
        ok: false,
        reportDate,
        error: String(e.message || e),
        durations,
      });
  }
});
