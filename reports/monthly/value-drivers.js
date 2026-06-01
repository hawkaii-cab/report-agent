// Monthly Value Drivers — calendar-month mirror of reports/value-drivers.js. COUNT(DISTINCT)
// metrics deduped over the month in v_value_provided_monthly (NOT summed from daily).
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'value_drivers';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, ' +
    'b2b_drivers_count, unique_suvidha_drivers, b2c_drivers_count, unique_customers, total_unique_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_value_provided_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );

  const findFor = (ms) => rows.find((r) => r.monthStart === ms) || {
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
  for (const ms of months) {
    const row = findFor(ms);
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ms, value: Number(row[d.valKey] || 0) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
