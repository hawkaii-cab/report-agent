// Report 4 — Suvidha Revenue: cabswale's NET suvidha revenue (amount minus the
// government tax pass-through), split into challan vs taxes/permit/PUC.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'suvidha';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, line, net_revenue ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  // line=null sums all lines (total); otherwise only the matching line.
  const sumFor = (ds, line) => rows
    .filter((r) => r.istDate === ds && (line === null || r.line === line))
    .reduce((s, r) => s + Number(r.net_revenue || 0), 0);

  const defs = [
    { section: 'headline',  key: 'suvidha_revenue',          label: 'Suvidha Revenue',     line: null },
    { section: 'breakdown', key: 'taxes_permit_puc_revenue', label: 'Taxes/Permit/PUC Revenue', line: 'taxes_permit_puc' },
    { section: 'breakdown', key: 'challan_revenue',          label: 'Challan Revenue',     line: 'challan' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(reportDate, d.line);
    const priorValue = sumFor(prior, d.line);
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: sumFor(ds, d.line) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
