const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'value_drivers';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, ' +
    'b2b_drivers_count, unique_suvidha_drivers, b2c_drivers_count, unique_customers, total_unique_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_value_provided_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const findFor = (ds) => rows.find((r) => r.istDate === ds) || {
    b2b_drivers_count: 0,
    unique_suvidha_drivers: 0,
    b2c_drivers_count: 0,
    unique_customers: 0,
    total_unique_drivers: 0
  };

  const cur = findFor(reportDate);
  const prev = findFor(prior);

  const defs = [
    { section: 'headline',  key: 'total_unique_drivers',    label: 'Total Unique Drivers',     valKey: 'total_unique_drivers' },
    { section: 'breakdown', key: 'b2c_drivers_count',       label: 'B2C Unique Count',         valKey: 'b2c_drivers_count' },
    { section: 'breakdown', key: 'b2b_drivers_count',       label: 'B2B Unique Count',         valKey: 'b2b_drivers_count' },
    { section: 'breakdown', key: 'unique_suvidha_drivers',  label: 'Suvidha Unique Count',     valKey: 'unique_suvidha_drivers' },
    { section: 'breakdown', key: 'unique_customers',        label: 'Value Customers (Phone Exchanged)', valKey: 'unique_customers' },
  ];

  const metrics = defs.map((d) => {
    const value = Number(cur[d.valKey] || 0);
    const priorValue = Number(prev[d.valKey] || 0);
    return {
      reportName: REPORT_NAME,
      section: d.section,
      metricKey: d.key,
      metricLabel: d.label,
      value,
      priorValue,
      pctDelta: pctDelta(value, priorValue),
      unit: 'count',
      insightText: null
    };
  });

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    const row = findFor(ds);
    for (const d of defs) {
      series.push({
        reportName: REPORT_NAME,
        seriesKey: d.key,
        pointDate: ds,
        value: Number(row[d.valKey] || 0)
      });
    }
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
