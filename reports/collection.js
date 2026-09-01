// Report 1 — Collection: gross money collected, by Payments category (IST day).
// Model: Collection = gross money in. `suvidha_collected` is GROSS (tax included);
// `suvidha_tax` is shown as its own line. total_collection = all categories.
//
// Module contract: exports { REPORT_NAME, build(reportDate) -> { metrics, series } }.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'collection';

// metricKey -> definition. cat=null means all categories; `field` is the view column summed.
const METRICS = [
  { key: 'total_collection',        label: 'Total Collection',        section: 'headline',  cat: null,           field: 'amount' },
  { key: 'subscription_collection', label: 'Subscription Collection', section: 'breakdown', cat: 'subscription', field: 'amount' },
  { key: 'wallet_collection',       label: 'Wallet Collection',       section: 'breakdown', cat: 'wallet',       field: 'amount' },
  { key: 'suvidha_collected',       label: 'Suvidha Collection (Direct)', section: 'breakdown', cat: 'suvidha',      field: 'amount' },
  { key: 'suvidha_tax',             label: 'Suvidha Tax Amount',      section: 'breakdown', cat: 'suvidha',      field: 'suvidhaTax' },
];

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);   // 7-day trend window

  // One query covers the metric days (reportDate, prior) and the 7-day series window.
  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, category, amount, suvidhaTax ' +
    'FROM `bwi-cabswalle.reporting.v_collection_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const taxRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, SUM(tax) AS tax ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d) ' +
    'GROUP BY 1',
    { start: windowStart, d: reportDate }
  );

  const sumFor = (dateStr, m) => {
    if (m.key === 'suvidha_tax') {
      const r = taxRows.find((x) => x.istDate === dateStr);
      return r ? Number(r.tax || 0) : 0;
    }
    return rows
      .filter((r) => r.istDate === dateStr && (m.cat === null || r.category === m.cat))
      .reduce((s, r) => s + Number(r[m.field] || 0), 0);
  };

  const metrics = METRICS.map((m) => {
    const value = sumFor(reportDate, m);
    const priorValue = sumFor(prior, m);
    return {
      reportName: REPORT_NAME, section: m.section,
      metricKey: m.key, metricLabel: m.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue),
      unit: 'inr', insightText: null,
    };
  });

  // 7-day trend series: the total + each stacked category (subscription / wallet /
  // suvidha). suvidha_tax is a sub-line of suvidha, not a stack component — excluded.
  const SERIES = [
    { key: 'total_collection',        cat: null,           field: 'amount' },
    { key: 'subscription_collection', cat: 'subscription', field: 'amount' },
    { key: 'wallet_collection',       cat: 'wallet',       field: 'amount' },
    { key: 'suvidha_collected',       cat: 'suvidha',      field: 'amount' },
  ];
  const series = [];
  for (let i = 6; i >= 0; i--) {
    const pointDate = addDays(reportDate, -i);
    for (const s of SERIES) {
      series.push({ reportName: REPORT_NAME, seriesKey: s.key, pointDate, value: sumFor(pointDate, s) });
    }
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
