// Weekly Collection — ISO-week mirror of reports/collection.js. Same metricKeys/seriesKeys;
// 7 weekly points keyed by each week's Monday.
const { query, weekBuckets, pctDelta } = require('../lib');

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

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const rows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, category, amount, suvidhaTax ' +
    'FROM `bwi-cabswalle.reporting.v_collection_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );

  const taxRows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, SUM(tax) AS tax ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end) ' +
    'GROUP BY 1',
    { start: weeks[0], end: cur }
  );

  const sumFor = (ws, m) => {
    if (m.key === 'suvidha_tax') {
      const r = taxRows.find((x) => x.weekStart === ws);
      return r ? Number(r.tax || 0) : 0;
    }
    return rows
      .filter((r) => r.weekStart === ws && (m.cat === null || r.category === m.cat))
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
  for (const ws of weeks) {
    for (const s of SERIES) {
      series.push({ reportName: REPORT_NAME, seriesKey: s.key, pointDate: ws, value: sumFor(ws, s) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
