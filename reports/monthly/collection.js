// Monthly Collection — calendar-month mirror of reports/collection.js. Same metricKeys/seriesKeys;
// 7 monthly points keyed by each month's first day.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'collection';

const METRICS = [
  { key: 'total_collection',        label: 'Total Collection',            section: 'headline',  cat: null,           field: 'amount' },
  { key: 'subscription_collection', label: 'Subscription Collection',     section: 'breakdown', cat: 'subscription', field: 'amount' },
  { key: 'wallet_collection',       label: 'Wallet Collection',           section: 'breakdown', cat: 'wallet',       field: 'amount' },
  { key: 'suvidha_collected',       label: 'Suvidha Collection (Direct)', section: 'breakdown', cat: 'suvidha',      field: 'amount' },
  { key: 'suvidha_tax',             label: 'Suvidha Tax Amount',          section: 'breakdown', cat: 'suvidha',      field: 'suvidhaTax' },
];

const SERIES = [
  { key: 'total_collection',        cat: null,           field: 'amount' },
  { key: 'subscription_collection', cat: 'subscription', field: 'amount' },
  { key: 'wallet_collection',       cat: 'wallet',       field: 'amount' },
  { key: 'suvidha_collected',       cat: 'suvidha',      field: 'amount' },
];

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const rows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, category, amount, suvidhaTax ' +
    'FROM `bwi-cabswalle.reporting.v_collection_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );

  const taxRows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, SUM(tax) AS tax ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end) ' +
    'GROUP BY 1',
    { start: months[0], end: cur }
  );

  const sumFor = (ms, m) => {
    if (m.key === 'suvidha_tax') {
      const r = taxRows.find((x) => x.monthStart === ms);
      return r ? Number(r.tax || 0) : 0;
    }
    return rows
      .filter((r) => r.monthStart === ms && (m.cat === null || r.category === m.cat))
      .reduce((s, r) => s + Number(r[m.field] || 0), 0);
  };

  const metrics = METRICS.map((m) => {
    const value = sumFor(cur, m);
    const priorValue = sumFor(prior, m);
    return {
      reportName: REPORT_NAME, section: m.section, metricKey: m.key, metricLabel: m.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
    };
  });

  const series = [];
  for (const ms of months) {
    for (const s of SERIES) {
      series.push({ reportName: REPORT_NAME, seriesKey: s.key, pointDate: ms, value: sumFor(ms, s) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
