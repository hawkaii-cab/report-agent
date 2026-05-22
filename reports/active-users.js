// Report 6 — Active Users: drivers with a recent lastAccess, over the trailing
// 7-day and 30-day windows. Source: businessDataset.DriverDailySnapshot — one
// row per IST day, written by syncTableDaily right after syncBusinessDrivers()
// refreshes businessDataset.drivers.
//
// Why a snapshot table and not businessDataset.drivers directly: lastAccess is
// a moving max per driver, so any past window queried live is eroded by drivers
// who accessed again later. Freezing the windowed counts once per day at
// midnight IST gives a real per-day fact that doesn't drift.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'active_users';

async function build(reportDate) {
  const priorDay = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  // Headline 7d / 30d — current and prior come from two single-row lookups.
  // Missing rows (early days post-deploy) return undefined → null deltas via pctDelta.
  const headRows = await query(
    'SELECT CAST(snapshotDate AS STRING) AS snapshotDate, activeUsers7d, activeUsers30d ' +
    'FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot` ' +
    'WHERE snapshotDate IN (DATE(@d), DATE(@pd))',
    { d: reportDate, pd: priorDay }
  );
  const head = (ds) => headRows.find((r) => r.snapshotDate === ds) || {};
  const cur7  = Number(head(reportDate).activeUsers7d  || 0);
  const cur30 = Number(head(reportDate).activeUsers30d || 0);
  const prev7  = Number(head(priorDay).activeUsers7d  || 0);
  const prev30 = Number(head(priorDay).activeUsers30d || 0);

  const metrics = [
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'active_users_7d',
      metricLabel: 'Active Users (7 days)', value: cur7, priorValue: prev7,
      pctDelta: pctDelta(cur7, prev7), unit: 'count', insightText: null },
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'active_users_30d',
      metricLabel: 'Active Users (30 days)', value: cur30, priorValue: prev30,
      pctDelta: pctDelta(cur30, prev30), unit: 'count', insightText: null },
  ];

  // Daily active-driver trend — one point per IST day from the snapshot rows.
  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, active_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_active_users_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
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
