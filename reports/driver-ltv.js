// Driver LTV — cumulative pre-GST revenue per paying driver, as of each IST day.
// Numerator: wallet.suvidhaServiceCharge (cat=suvidha) + wallet.amount (cat=booking,others)
//            + payments.amount (cat=subscription) + payments.suvidhaServiceCharge (cat=suvidha),
//            all /1.18. Denominator: distinct driverIds with revenue > 0 in any stream,
//            cumulative to date. Source: v_driver_ltv_daily.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'driver_ltv';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, ltv, cum_revenue, cum_paying_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_driver_ltv_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d) ' +
    'ORDER BY istDate',
    { start: windowStart, d: reportDate }
  );

  const day = (ds) => rows.find((r) => r.istDate === ds) || {};
  const valLTV = (ds) => Number(day(ds).ltv || 0);
  const valRev = (ds) => Number(day(ds).cum_revenue || 0);
  const valDrv = (ds) => Number(day(ds).cum_paying_drivers || 0);

  const mk = (section, key, label, value, priorValue, unit) => ({
    reportName: REPORT_NAME, section, metricKey: key, metricLabel: label,
    value, priorValue, pctDelta: pctDelta(value, priorValue), unit, insightText: null,
  });

  const metrics = [
    mk('headline',  'driver_ltv',             'Driver LTV (Pre-GST Revenue per Paying Driver)',
       valLTV(reportDate), valLTV(prior), 'inr'),
    mk('breakdown', 'driver_ltv_cum_revenue', 'Cumulative Pre-GST Revenue (all-time)',
       valRev(reportDate), valRev(prior), 'inr'),
    mk('breakdown', 'driver_ltv_cum_drivers', 'Cumulative Paying Drivers (all-time)',
       valDrv(reportDate), valDrv(prior), 'count'),
  ];

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    series.push({ reportName: REPORT_NAME, seriesKey: 'driver_ltv', pointDate: ds, value: valLTV(ds) });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
