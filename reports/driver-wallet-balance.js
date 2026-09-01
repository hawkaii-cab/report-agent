const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'driver_wallet_balance';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  let balanceRows = [];
  try {
    balanceRows = await query(
      'SELECT CAST(syncedAt AS STRING) AS istDate, total_balance AS amount ' +
      'FROM `bwi-cabswalle.reporting.t_current_driver_balance_daily` ' +
      'WHERE syncedAt BETWEEN DATE(@start) AND DATE(@d)',
      { start: windowStart, d: reportDate }
    );
  } catch (err) {
    console.warn("  WARNING: Could not fetch driver wallet balance:", err.message);
  }

  const balanceMap = {};
  for (const r of balanceRows) {
    balanceMap[r.istDate] = Number(r.amount) || 0;
  }

  const defs = [
    { section: 'headline', key: 'driver_wallet_balance', label: 'Driver Wallet Balance' }
  ];

  const metrics = defs.map((d) => {
    const value = balanceMap[reportDate] || 0;
    const priorValue = balanceMap[prior] || 0;
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    // Cut off dates: only add to timeseries series if the date has a record in the database.
    // This prevents ECharts from drawing zeros or empty fields for prior missing dates.
    if (balanceMap[ds] !== undefined) {
      series.push({ reportName: REPORT_NAME, seriesKey: 'driver_wallet_balance', pointDate: ds, value: balanceMap[ds] });
    }
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
