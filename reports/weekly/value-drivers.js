// Weekly Value Drivers — ISO-week mirror of reports/value-drivers.js. COUNT(DISTINCT)
// metrics deduped over the week in v_value_provided_weekly (NOT summed from daily).
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'value_drivers';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, ' +
    'b2b_drivers_count, unique_suvidha_drivers, b2c_drivers_count, unique_customers, total_unique_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_value_provided_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );

  const findFor = (ws) => rows.find((r) => r.weekStart === ws) || {
    b2b_drivers_count: 0, unique_suvidha_drivers: 0, b2c_drivers_count: 0,
    unique_customers: 0, total_unique_drivers: 0,
  };

  const curRow = findFor(cur);
  const prevRow = findFor(prior);

  const defs = [
    { section: 'headline',  key: 'total_unique_drivers',    label: 'Driver Value',                       valKey: 'total_unique_drivers' },
    { section: 'breakdown', key: 'b2c_drivers_count',       label: 'B2C Value',                          valKey: 'b2c_drivers_count' },
    { section: 'breakdown', key: 'b2b_drivers_count',       label: 'B2B Value',                          valKey: 'b2b_drivers_count' },
    { section: 'breakdown', key: 'unique_suvidha_drivers',  label: 'Suvidha Value',                      valKey: 'unique_suvidha_drivers' },
    { section: 'summary',   key: 'unique_customers',        label: 'Value Customers (Phone Exchanged)',  valKey: 'unique_customers' },
  ];

  const metrics = defs.map((d) => {
    const value = Number(curRow[d.valKey] || 0);
    const priorValue = Number(prevRow[d.valKey] || 0);
    return {
      reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'count', insightText: null,
    };
  });

  const series = [];
  for (const ws of weeks) {
    const row = findFor(ws);
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ws, value: Number(row[d.valKey] || 0) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
