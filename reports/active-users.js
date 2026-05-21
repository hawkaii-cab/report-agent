// Report 6 — Active Users: distinct drivers who opened the app, over the trailing 7-day
// and 30-day windows. Source: production.driverDailyStats (appAccess).
//
// Why not businessDataset.drivers.lastAccess: lastAccess is a moving max per driver,
// not a per-day fact, so any past window is silently eroded by drivers who accessed
// again later — the prior-period count drops ~30% vs truth, producing spurious deltas.
// Per-day history requires the daily-stats fact table.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'active_users';

async function build(reportDate) {
  const d7 = addDays(reportDate, -6);     // current 7-day window: [reportDate-6, reportDate]
  const d30 = addDays(reportDate, -29);   // current 30-day window
  const priorDay = addDays(reportDate, -1);
  const p7 = addDays(reportDate, -7);     // prior 7-day window: [reportDate-7, reportDate-1]
  const p30 = addDays(reportDate, -30);   // prior 30-day window

  // Trailing-window distinct driver counts — current vs prior window, one scan.
  const [w] = await query(
    'SELECT ' +
    '  COUNT(DISTINCT IF(date BETWEEN DATE(@d7)  AND DATE(@d),  driverId, NULL)) AS cur7, ' +
    '  COUNT(DISTINCT IF(date BETWEEN DATE(@p7)  AND DATE(@pd), driverId, NULL)) AS prev7, ' +
    '  COUNT(DISTINCT IF(date BETWEEN DATE(@d30) AND DATE(@d),  driverId, NULL)) AS cur30, ' +
    '  COUNT(DISTINCT IF(date BETWEEN DATE(@p30) AND DATE(@pd), driverId, NULL)) AS prev30 ' +
    'FROM `bwi-cabswalle.production.driverDailyStats` ' +
    'WHERE appAccess = TRUE AND date BETWEEN DATE(@p30) AND DATE(@d)',
    { d: reportDate, d7, d30, pd: priorDay, p7, p30 }
  );
  const cur7 = Number(w.cur7 || 0), prev7 = Number(w.prev7 || 0);
  const cur30 = Number(w.cur30 || 0), prev30 = Number(w.prev30 || 0);

  const metrics = [
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'active_users_7d',
      metricLabel: 'Active Users (7 days)', value: cur7, priorValue: prev7,
      pctDelta: pctDelta(cur7, prev7), unit: 'count', insightText: null },
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'active_users_30d',
      metricLabel: 'Active Users (30 days)', value: cur30, priorValue: prev30,
      pctDelta: pctDelta(cur30, prev30), unit: 'count', insightText: null },
  ];

  // Daily distinct-active-driver count — the trend line.
  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, active_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_active_users_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: d7, d: reportDate }
  );
  const activeOn = (ds) => Number((rows.find((r) => r.istDate === ds) || {}).active_drivers || 0);
  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'active_users_daily', pointDate: ds, value: activeOn(ds) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
