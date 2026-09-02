require("dotenv").config({
  path: require("path").join(__dirname, ".env"),
  quiet: true,
});
const functions = require("@google-cloud/functions-framework");
const { yesterdayIST, lastCompleteWeekEnd, lastCompleteMonthEnd, monthStart, addDays, query } = require("./reports/lib");
const { runRollup } = require("./reports/run");
const { runExceptionRollup } = require("./reports/run-exception");
const { runWeeklyRollup } = require("./reports/run-weekly");
const { runMonthlyRollup } = require("./reports/run-monthly");
const { runSuvidhaRollup } = require("./reports/run-suvidha");
const { runSuvidhaWeeklyRollup } = require("./reports/run-suvidha-weekly");
const { runSuvidhaMonthlyRollup } = require("./reports/run-suvidha-monthly");
const { renderPdf, MERGED_CFG, PRODUCT_CFG, LEAD_CFG } = require("./service/render");
const { renderSuvidhaPdf } = require("./service/render-suvidha");
const { renderExceptionPdf } = require("./service/render-exception");
const { notify } = require("./service/notify");
const {
  uploadSuvidhaReport, cleanupOldSuvidhaReports,
  uploadProductReport, cleanupOldProductReports,
  uploadLeadReport, cleanupOldLeadReports, LEAD_FOLDER_ID,
} = require("./service/drive");
const { syncGcpCostToSheet } = require("./service/gcp-sheet");
const { syncB2cSheet } = require("./service/b2c-sheet");
const { refreshFinanceDailyRolling } = require("./service/finance-daily");
const { refreshSuvidhaDrive } = require("./service/suvidha-drive-export");
const { syncCampaignSheet } = require("./service/campaign-sheet");
const { runWeeklySheets } = require("./service/weekly-sheets");

const OUT_DIR = process.env.OUT_DIR || "/tmp";

// Exception-summary WhatsApp gate — DEFAULT OFF, deliberately opt-in.
// The summary rollup and its PDF run regardless (ReportExceptions stays populated and the
// file is rendered); only the SEND is gated. Flip it on by adding SUMMARY_WHATSAPP=true to
// the deploy env once the `daily_exception_summary` Interakt template is approved and the
// exec audience has been told to expect it. Until then a deploy can ship other fixes without
// silently starting a new daily blast to the exec list.
const SUMMARY_WHATSAPP = process.env.SUMMARY_WHATSAPP === "true";

// One HTTP entry point, dispatched by ?type. The DAILY run produces and sends the merged
// report (every metric at 3 horizons); the weekly/monthly runs only refresh their rollup
// tables (no PDF, no WhatsApp) so the next daily render reads fresh complete-period data.
// Decoupled by design so no single invocation runs more than one heavy rollup (540s budget).
//   POST /                  → daily rollup, THEN the exception summary (rollup + 1-page PDF;
//                             its WhatsApp send is gated by SUMMARY_WHATSAPP, default OFF —
//                             when enabled it goes FIRST so it lands ahead of the full report),
//                             THEN the merged PDF + WhatsApp, THEN render the Suvidha
//                             and Product PDFs and upload each to its rolling Google Drive
//                             folder (the business report's closing-page buttons link to
//                             them; neither is WhatsApp'd)
//   POST /?date=2026-05-19  → backfill both reports for a specific day
//   POST /?type=weekly      → weekly rollup only (cron: Mon 05:30 IST, before the daily run)
//   POST /?type=monthly     → monthly rollup only (cron: 1st 05:00 IST, before the daily run)
//   POST /?type=suvidha          → Suvidha-only daily rollup (no PDF, no WhatsApp)
//   POST /?type=suvidha-weekly   → Suvidha-only weekly rollup
//   POST /?type=suvidha-monthly  → Suvidha-only monthly rollup
//   POST /?type=sheets-weekly    → the weekly bulk Google Sheet refresh: lead purchases +
//                             vendors, B2C trips, B2C calls, B2B calls by route, driver
//                             routes (cron: `weekly-sheets-trigger`, Mon 05:30 IST). No
//                             rollup, no PDF, no WhatsApp — it only rewrites Drive sheets.
//                             Kept OFF the daily path on purpose: it takes minutes and shares
//                             nothing with the report, so neither can delay the other.
//                             ?months=2026-07,2026-08 scopes the per-month exports;
//                             ?only=leads,b2b_routes reruns a subset after a failure.
//   POST /?test=true        → post-deploy smoke test: render the latest rolled-up day (NO
//                             rollup), WhatsApp the business report ONLY to
//                             WHATSAPP_TEST_RECIPIENTS (never the exec list), and exercise
//                             the Suvidha render + Drive upload (no cleanup/deletes).
//                             Fired automatically by deploy.sh / deploy.ps1 after deploy.
functions.http("runDailyReport", async (req, res) => {
  const type = req.query.type || req.body?.type || "daily";
  const dateArg = req.query.date || req.body?.date || process.env.REPORT_DATE;
  const isTest = (req.query.test || req.body?.test) === "true";
  const t0 = Date.now();
  const durations = {};
  try {
    // Test-mode: render-only + send to the test numbers. Render reads reporting.* tables only,
    // so this never touches the rollup data the exec morning report depends on.
    if (isTest) {
      const testList = (process.env.WHATSAPP_TEST_RECIPIENTS || "")
        .split(",").map((s) => s.trim()).filter(Boolean);
      if (!testList.length) {
        return res.status(400).json({ ok: false, test: true, error: "WHATSAPP_TEST_RECIPIENTS empty — refusing test send" });
      }
      // Render the latest day that actually has rolled-up data so the smoke test always
      // produces a real report regardless of when the deploy lands relative to the daily cron.
      // Filter out partial backfills (like a single metric inserted for the next day) by ensuring count > 10.
      const rows = await query(
        "SELECT reportDate AS d FROM `bwi-cabswalle.reporting.ReportMetrics` " +
        "GROUP BY reportDate HAVING COUNT(*) > 10 ORDER BY reportDate DESC LIMIT 1"
      );
      const reportDate = dateArg || rows?.[0]?.d?.value || yesterdayIST();
      let t = Date.now();
      await renderPdf(reportDate, OUT_DIR, MERGED_CFG);
      durations.render = Date.now() - t;
      t = Date.now();
      const r = await notify(reportDate, OUT_DIR, "daily", testList);
      durations.notify = Date.now() - t;
      // Also smoke-test the Suvidha → Drive path: render the latest day and upload it to
      // the rolling folder. For an already-published day this overwrites the same file in
      // place with identical content — harmless. No cleanup here: deletes stay exclusive
      // to the 04:00 production run. Isolated so a Suvidha/Drive failure surfaces in the
      // response but never fails the business smoke test.
      let suvidhaDrive = null;
      try {
        t = Date.now();
        await renderSuvidhaPdf(reportDate, OUT_DIR);
        durations.suvidhaRender = Date.now() - t;
        t = Date.now();
        suvidhaDrive = await uploadSuvidhaReport(reportDate, OUT_DIR);
        durations.suvidhaDrive = Date.now() - t;
      } catch (e) {
        console.error("test suvidha drive upload failed (non-fatal):", e.stack || e.message || e);
        suvidhaDrive = { error: String(e.message || e) };
      }
      // Same smoke test for the Product → Drive path (no cleanup here either).
      let productDrive = null;
      try {
        t = Date.now();
        await renderPdf(reportDate, OUT_DIR, PRODUCT_CFG);
        durations.productRender = Date.now() - t;
        t = Date.now();
        productDrive = await uploadProductReport(reportDate, OUT_DIR);
        durations.productDrive = Date.now() - t;
      } catch (e) {
        console.error("test product drive upload failed (non-fatal):", e.stack || e.message || e);
        productDrive = { error: String(e.message || e) };
      }
      // Same smoke test for the Lead Model → Drive path, skipped while unconfigured.
      let leadDrive = null;
      if (!LEAD_FOLDER_ID) {
        leadDrive = { skipped: "DRIVE_LEAD_FOLDER_ID not set" };
      } else {
        try {
          t = Date.now();
          await renderPdf(reportDate, OUT_DIR, LEAD_CFG);
          durations.leadRender = Date.now() - t;
          t = Date.now();
          leadDrive = await uploadLeadReport(reportDate, OUT_DIR);
          durations.leadDrive = Date.now() - t;
        } catch (e) {
          console.error("test lead drive upload failed (non-fatal):", e.stack || e.message || e);
          leadDrive = { error: String(e.message || e) };
        }
      }
      return res.status(200).json({ ok: true, type: "daily", test: true, reportDate, totalMs: Date.now() - t0, durations, notify: r, suvidhaDrive, productDrive, leadDrive });
    }

    if (type === "weekly") {
      const weekEnd = lastCompleteWeekEnd(dateArg || yesterdayIST());
      await runWeeklyRollup(weekEnd);
      return res.status(200).json({ ok: true, type, reportDate: weekEnd, rollupOnly: true, totalMs: Date.now() - t0 });
    }
    if (type === "monthly") {
      const monthEnd = lastCompleteMonthEnd(dateArg || yesterdayIST());
      await runMonthlyRollup(monthEnd);
      return res.status(200).json({ ok: true, type, reportDate: monthEnd, rollupOnly: true, totalMs: Date.now() - t0 });
    }
    if (type === "suvidha") {
      const reportDate = dateArg || yesterdayIST();
      await runSuvidhaRollup(reportDate);
      return res.status(200).json({ ok: true, type, reportDate, rollupOnly: true, totalMs: Date.now() - t0 });
    }
    if (type === "suvidha-weekly") {
      const weekEnd = lastCompleteWeekEnd(dateArg || yesterdayIST());
      await runSuvidhaWeeklyRollup(weekEnd);
      return res.status(200).json({ ok: true, type, reportDate: weekEnd, rollupOnly: true, totalMs: Date.now() - t0 });
    }
    if (type === "suvidha-monthly") {
      const monthEnd = lastCompleteMonthEnd(dateArg || yesterdayIST());
      await runSuvidhaMonthlyRollup(monthEnd);
      return res.status(200).json({ ok: true, type, reportDate: monthEnd, rollupOnly: true, totalMs: Date.now() - t0 });
    }

    // Weekly bulk Google Sheet refresh — its own Cloud Scheduler job, nothing to do with the
    // report. Every export inside is individually isolated, so a partial failure still returns
    // 200 with the failed keys listed; only a total blow-up reaches the outer catch. A 200 with a
    // non-empty `failed` is the thing to alert on, not the status code.
    if (type === "sheets-weekly") {
      const monthsArg = req.query.months || req.body?.months;
      const onlyArg = req.query.only || req.body?.only;
      const out = await runWeeklySheets({
        months: monthsArg ? String(monthsArg).split(",") : null,
        only: onlyArg ? String(onlyArg).split(",") : null,
      });
      return res.status(200).json({ ok: true, type, ...out });
    }

    // ⚠ FALL-THROUGH GUARD. Every branch above matches an exact `type`; without this, ANY
    // unrecognised value — a typo, or a scheduler job pointing at a ?type= this revision does not
    // yet know because it was created before the deploy — would drop into the daily path below and
    // WhatsApp the full report to the exec list. Fail loudly instead.
    if (type !== "daily")
      return res.status(400).json({
        ok: false,
        type,
        error: `unknown type "${type}" — expected one of: daily, weekly, monthly, suvidha, suvidha-weekly, suvidha-monthly, sheets-weekly`,
      });

    // daily (default) — the merged report, delivered
    const reportDate = dateArg || yesterdayIST();
    let t = Date.now();
    await runRollup(reportDate);
    durations.rollup = Date.now() - t;

    // The merged report's 7-week / 7-month charts read the *Weekly / *Monthly rollup tables,
    // which the daily rollup doesn't touch. With no separate weekly/monthly trigger, refresh
    // them here on period boundaries (and only then), so a single daily trigger keeps all three
    // horizons fresh. reportDate IS the week-ending Sunday / month-end the rollups expect.
    const isWeekEnd = new Date(reportDate + "T00:00:00Z").getUTCDay() === 0; // Sunday
    const isMonthEnd = monthStart(addDays(reportDate, 1)) !== monthStart(reportDate);
    if (isWeekEnd) {
      t = Date.now();
      await runWeeklyRollup(reportDate);
      durations.weeklyRollup = Date.now() - t;
    }
    if (isMonthEnd) {
      t = Date.now();
      await runMonthlyRollup(reportDate);
      durations.monthlyRollup = Date.now() - t;
    }

    // Exception summary — the one-page "what needs attention" brief across all four reports.
    // Runs AFTER runRollup (it reads the ReportMetrics rows and forecast bands just written).
    // The rollup and PDF happen every day; the send is held unless SUMMARY_WHATSAPP=true, and
    // when enabled it goes BEFORE the full report so it lands first in the WhatsApp thread.
    // Fully isolated: a detector, AI or missing-template failure must never delay or block
    // the business report that executives already depend on.
    let exception = null;
    try {
      t = Date.now();
      await runExceptionRollup(reportDate);
      durations.exceptionRollup = Date.now() - t;
      t = Date.now();
      await renderExceptionPdf(reportDate, OUT_DIR);
      durations.exceptionRender = Date.now() - t;
      if (SUMMARY_WHATSAPP) {
        t = Date.now();
        exception = await notify(reportDate, OUT_DIR, "summary");
        durations.exceptionNotify = Date.now() - t;
      } else {
        // Held: rollup + PDF are done above, only the send is skipped (see SUMMARY_WHATSAPP).
        console.log("exception summary WhatsApp held — set SUMMARY_WHATSAPP=true to send.");
        exception = { held: true, sent: 0, reason: "SUMMARY_WHATSAPP not enabled" };
      }
    } catch (e) {
      console.error("EXCEPTION SUMMARY failed (non-fatal):", e.stack || e.message || e);
      exception = { error: String(e.message || e) };
    }

    t = Date.now();
    await renderPdf(reportDate, OUT_DIR, MERGED_CFG);
    durations.render = Date.now() - t;
    t = Date.now();
    const r = await notify(reportDate, OUT_DIR);
    durations.notify = Date.now() - t;

    // Suvidha report — produced in the SAME daily run (same 04:00 schedule) but NO LONGER
    // WhatsApp'd. It uploads to the rolling Google Drive folder the business report's
    // closing page links to, then prunes the folder down to the newest 7 reports
    // (service/drive.js). runRollup above already emitted every Suvidha metric into
    // reporting.*, so we only render + upload here. Isolated in try/catch so a
    // Suvidha/Drive failure never blocks or fails the delivered business report.
    let suvidhaDrive = null;
    try {
      t = Date.now();
      await renderSuvidhaPdf(reportDate, OUT_DIR);
      durations.suvidhaRender = Date.now() - t;
      t = Date.now();
      const up = await uploadSuvidhaReport(reportDate, OUT_DIR);
      const cleanup = await cleanupOldSuvidhaReports();
      durations.suvidhaDrive = Date.now() - t;
      suvidhaDrive = { ...up, ...cleanup };
    } catch (e) {
      console.error("SUVIDHA drive upload failed (non-fatal):", e.stack || e.message || e);
      suvidhaDrive = { error: String(e.message || e) };
    }

    // Product report — same pattern as Suvidha: rendered from the SAME rolled-up
    // reporting.* data (product sections only), uploaded to its own rolling Drive
    // folder, linked from the business report's closing-page button. Isolated so a
    // Product/Drive failure never blocks or fails the delivered business report.
    let productDrive = null;
    try {
      t = Date.now();
      await renderPdf(reportDate, OUT_DIR, PRODUCT_CFG);
      durations.productRender = Date.now() - t;
      t = Date.now();
      const up = await uploadProductReport(reportDate, OUT_DIR);
      const cleanup = await cleanupOldProductReports();
      durations.productDrive = Date.now() - t;
      productDrive = { ...up, ...cleanup };
    } catch (e) {
      console.error("PRODUCT drive upload failed (non-fatal):", e.stack || e.message || e);
      productDrive = { error: String(e.message || e) };
    }

    // Lead Model report — split out of the business report on 2026-08-11, which now carries
    // only a one-page summary and links here. Same pattern as Suvidha and Product: rendered
    // from the SAME rolled-up reporting.* data (lead_model section only), uploaded to its own
    // rolling Drive folder, linked from the business report's closing-page button. Isolated
    // so a Lead/Drive failure never blocks or fails the delivered business report.
    let leadDrive = null;
    if (!LEAD_FOLDER_ID) {
      leadDrive = { skipped: "DRIVE_LEAD_FOLDER_ID not set" };
    } else {
      try {
        t = Date.now();
        await renderPdf(reportDate, OUT_DIR, LEAD_CFG);
        durations.leadRender = Date.now() - t;
        t = Date.now();
        const up = await uploadLeadReport(reportDate, OUT_DIR);
        const cleanup = await cleanupOldLeadReports();
        durations.leadDrive = Date.now() - t;
        leadDrive = { ...up, ...cleanup };
      } catch (e) {
        console.error("LEAD drive upload failed (non-fatal):", e.stack || e.message || e);
        leadDrive = { error: String(e.message || e) };
      }
    }

    // GCP cloud cost -> Expenses sheet ("Tech exp" / "Google cloud"). Writes up to day-before-yesterday
    // (yesterday's billing isn't settled). Skipped on dated backfills (dateArg) — it always syncs the
    // latest real days, not the backfilled one. Isolated so a Sheets/billing failure never fails the report.
    let gcpSheet = null;
    if (!dateArg) {
      try {
        t = Date.now();
        gcpSheet = await syncGcpCostToSheet();
        durations.gcpSheet = Date.now() - t;
      } catch (e) {
        console.error("GCP sheet sync failed (non-fatal):", e.stack || e.message || e);
        gcpSheet = { error: String(e.message || e) };
      }
    }

    // B2C sheet — inserts today's row at the TOP of the "B2C Report" tab and fills every column
    // it owns (trips, phone-exchange, lead sales, deposits + the Total Earned / Profit formulas).
    // Runs for `reportDate`, so a dated backfill fills that day rather than yesterday. Never
    // overwrites a filled cell and never touches the Cost column (the ads side owns that).
    // Isolated so a Sheets failure never fails the report.
    let b2cSheet = null;
    try {
      t = Date.now();
      b2cSheet = await syncB2cSheet(reportDate);
      durations.b2cSheet = Date.now() - t;
    } catch (e) {
      console.error("B2C sheet sync failed (non-fatal):", e.stack || e.message || e);
      b2cSheet = { error: String(e.message || e) };
    }

    // Finance daily refresh — rewrites the current month's 36 metric CSVs in Drive
    // (Finance/FY <year>/<Month>/) and the matching column of the "Cabswale Financials Monthly"
    // sheet, using data through YESTERDAY IST. Both outputs come from one query so they cannot
    // drift apart. It derives its own month from today's IST date rather than from `reportDate`,
    // because a dated backfill of an old report must not rewrite the current month's column.
    // For the first CARRY_DAYS days of a month it also closes out the PREVIOUS month: data is read
    // through yesterday, so without that pass a month would keep whatever the last-of-month run
    // wrote and never receive its final day. See the comment on monthsInScope(). A new month's
    // sheet column, month folder and (each 1 April) FY folder are created by the same run, on the
    // 1st, so starting a month never needs a human.
    // The six hand-maintained sheet rows (Vendor Advanced Collection + the five Rahul rows) are
    // never written. Isolated so a Sheets/Drive failure never fails the report — and note a
    // per-month failure comes back in financeDaily.failed rather than throwing.
    let financeDaily = null;
    try {
      t = Date.now();
      financeDaily = await refreshFinanceDailyRolling();
      durations.financeDaily = Date.now() - t;
    } catch (e) {
      console.error("Finance daily refresh failed (non-fatal):", e.stack || e.message || e);
      financeDaily = { error: String(e.message || e) };
    }

    // Suvidha per-service CSVs in Drive — Suvidha/FY <y> - <y+1>/<Month>/<Service>.csv, six files
    // per month (Border Tax, Challan Requests, State Tax, PUC, State Tax Check, Challan Check).
    // Same rolling scope as the finance refresh: the current IST month, plus the previous one for
    // its first 3 days, so a month's late-settling tail is still picked up. The month folder is
    // created on the 1st and the FY folder each 1 April, so a new month needs no human.
    //
    // Deliberately NOT tied to `reportDate` — like the finance refresh it rebuilds whole calendar
    // months from source, so a dated backfill of an old report must not narrow it to one day.
    // Isolated so a Drive failure never fails the delivered business report.
    let suvidhaMetricsDrive = null;
    try {
      t = Date.now();
      suvidhaMetricsDrive = await refreshSuvidhaDrive();
      durations.suvidhaMetricsDrive = Date.now() - t;
    } catch (e) {
      console.error("Suvidha Drive export failed (non-fatal):", e.stack || e.message || e);
      suvidhaMetricsDrive = { error: String(e.message || e) };
    }

    // Wallet-reactivation campaign sheet — refreshes driverName / membership_bought /
    // app_active on every tab of the campaign spreadsheet. Each tab is measured from ITS OWN
    // campaign date (cumulative, not per-day), so this is a pure overwrite of three owned
    // columns and re-running it is free of side effects. Deliberately NOT tied to
    // `reportDate`: a dated backfill of an old report must not rewind a live campaign's status.
    // Isolated so a Sheets failure never fails the report.
    let campaignSheet = null;
    try {
      t = Date.now();
      campaignSheet = await syncCampaignSheet();
      durations.campaignSheet = Date.now() - t;
    } catch (e) {
      console.error("Campaign sheet sync failed (non-fatal):", e.stack || e.message || e);
      campaignSheet = { error: String(e.message || e) };
    }

    return res.status(200).json({
      ok: true,
      type,
      reportDate,
      totalMs: Date.now() - t0,
      durations,
      notify: r,
      exception,
      suvidhaDrive,
      productDrive,
      leadDrive,
      gcpSheet,
      b2cSheet,
      campaignSheet,
      financeDaily,
      suvidhaMetricsDrive,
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
