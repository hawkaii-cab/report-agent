// Report 4 — Suvidha Consumption: GROSS amount drivers paid for suvidha services per
// IST day, split into challan (SuvidhaChallanRequests + SuvidhaChallanCheck) and
// non-challan (the remaining 6 Suvidha* tables). Source: v_suvidha_daily.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'suvidha';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, grp, amount ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  // grp=null sums both groups (total); otherwise only the matching group.
  const sumFor = (ds, grp) => rows
    .filter((r) => r.istDate === ds && (grp === null || r.grp === grp))
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  // Keys are namespaced away from consumption.suvidha_consumption (wallet-side) to
  // avoid the forecast pipeline conflating the two — different metric, same name.
  const defs = [
    { section: 'headline', key: 'suvidha_total',        label: 'Suvidha Consumption',                grp: null },
    { section: 'series',   key: 'suvidha_non_challan',  label: 'Non-Challan Consumption',            grp: 'non_challan' },
    { section: 'series',   key: 'suvidha_challan',      label: 'Challan & Challan-Check Consumption', grp: 'challan' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(reportDate, d.grp);
    const priorValue = sumFor(prior, d.grp);
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: sumFor(ds, d.grp) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
