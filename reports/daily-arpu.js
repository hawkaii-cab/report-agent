// Daily ARPU — single-day pre-GST revenue per paying driver, attributable streams only.
// Numerator: Payments(subscription) + Payments(suvidha, amount-suvidhaTax) + TripsConfirmed,
//            all /1.18, on that IST day only. Denominator: distinct driverIds with revenue
//            > 0 in any stream on that day. Source: v_driver_ltv_daily (same view as the
//            cumulative driver_ltv — daily_arpu and ltv share source-of-truth).
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'daily_arpu';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, daily_arpu, daily_revenue, daily_paying_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_driver_ltv_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d) ORDER BY istDate',
    { start: windowStart, d: reportDate }
  );

  const day = (ds) => rows.find((r) => r.istDate === ds) || {};
  const valArpu = (ds) => Number(day(ds).daily_arpu || 0);
  const valRev  = (ds) => Number(day(ds).daily_revenue || 0);
  const valDrv  = (ds) => Number(day(ds).daily_paying_drivers || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline',  'daily_arpu',         'Daily ARPU (Pre-GST Revenue per Daily Paying Driver)',
       valArpu(reportDate), valArpu(prior), 'inr'),
    mk('breakdown', 'daily_arpu_revenue', 'Daily Pre-GST Revenue',
       valRev(reportDate), valRev(prior), 'inr'),
    mk('breakdown', 'daily_arpu_drivers', 'Daily Paying Drivers',
       valDrv(reportDate), valDrv(prior), 'count'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'daily_arpu', pointDate: ds, value: valArpu(ds) });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
