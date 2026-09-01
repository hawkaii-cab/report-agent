// Report 4 — Suvidha Revenue: pre-GST service-charge revenue per IST day, split into
// challan (SuvidhaChallanRequests + SuvidhaChallanCheck) and non-challan (the remaining
// 6 Suvidha* tables). Revenue = serviceCharge / 1.18 (18% GST removed). Source: v_suvidha_daily.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'suvidha';

// Completed-request count buckets, keyed off the per-service `service` tag. `services: null`
// means "all services" (grand total). Emitted as breakdown metrics (unit 'count') so the
// merged report — which only renders suvidha *headline* cards — ignores them, while the
// Suvidha-only PDF reads them by key for its "Request Count" subsection.
const REQ_DEFS = [
  { key: 'suvidha_total_requests', label: 'Total Requests', services: null },
  { key: 'suvidha_taxes_requests', label: 'Taxes Requests', services: ['border_tax', 'puc'] },
  { key: 'suvidha_challan_check_requests', label: 'Challan Check Requests', services: ['challan_check'] },
  { key: 'suvidha_state_tax_check_requests', label: 'State Tax Check Requests', services: ['state_tax_check'] },
  { key: 'suvidha_challan_payment_requests', label: 'Challan Payment Requests', services: ['challan_requests'] },
  { key: 'suvidha_state_tax_payment_requests', label: 'State Tax Payment Requests', services: ['state_tax'] },
];

// Direct-payment collection buckets, read straight off businessDataset.Payments (category
// 'suvidha'). These are GST-inclusive amounts actually paid (no /1.18). `col` is the SUM
// column the query below emits. Challan vs Challan-Check split on the check fee (₹121 or ₹24).
const DIRECT_DEFS = [
  { key: 'suvidha_direct_collection', label: 'Suvidha Direct Collection', col: 'direct_collection' },
  { key: 'suvidha_direct_taxes', label: 'Direct Taxes', col: 'direct_taxes' },
  { key: 'suvidha_direct_challan', label: 'Direct Challan', col: 'direct_challan' },
  { key: 'suvidha_direct_challan_check', label: 'Direct Challan Check', col: 'direct_challan_check' },
];

// One SELECT clause shared by daily/weekly/monthly/progress rollups — keep the bucket
// definitions in a single place so the four direct metrics stay consistent everywhere.
const DIRECT_SELECT =
  'SUM(amount) AS direct_collection, ' +
  "SUM(IF(subcategory IN ('borderTaxRequests','stateTaxRequests','pucRequests','rcMobileUpdateRequests'), amount, 0)) AS direct_taxes, " +
  "SUM(IF(subcategory = 'challanRequests' AND amount NOT IN (121, 24), amount, 0)) AS direct_challan, " +
  "SUM(IF(subcategory = 'challanRequests' AND amount IN (121, 24), amount, 0)) AS direct_challan_check";

// Split the Suvidha collection over [start, d] (IST) into its government-tax portion and its
// service-charge (revenue) portion, drawn from the SAME two sources as Suvidha Total Collection:
//   - direct payments  → businessDataset.Payments (suvidhaTax / suvidhaServiceCharge columns)
//   - wallet spend      → businessDataset.Wallet, netted (debit − refunded credit, testing
//                         drivers excluded) exactly as v_consumption_daily defines consumption.
// Payments.amount = suvidhaTax + suvidhaServiceCharge per row, so govt + revenue reconciles to
// Total Collection. NOTE: some legacy Wallet rows carry an amount but no tax/serviceCharge split,
// so until that data is backfilled the two parts fall slightly short of Total Collection over
// long ranges — shown as-is by design. A few Payments rows also carry a bad split that runs the
// other way (e.g. 2026-07-05 has one stateTaxRequests row with amount 215 but suvidhaTax 858),
// which pushes govt + revenue ABOVE Total Collection for that day — also source data, shown as-is.
async function collectionSplit(start, d) {
  const p = { start, d };
  const [pay] = await query(
    'SELECT IFNULL(SUM(IFNULL(suvidhaTax, 0)), 0) AS govt, ' +
    'IFNULL(SUM(IFNULL(suvidhaServiceCharge, 0)), 0) AS revenue ' +
    'FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "WHERE category = 'suvidha' AND DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@d)",
    p);
  // The Wallet side MUST apply the same refund rule as v_consumption_daily (a refunded charge is
  // dropped at source: a debit counts only while no refund credit points at it via
  // referenceId -> walletTxId; legacy refunds with no referenceId fall back to same-day netting).
  // Suvidha Total Collection reads that view, so any divergence here would stop govt + revenue
  // from reconciling with it.
  const net = (c) => `SUM(CASE WHEN w.type = 'debit' THEN IFNULL(${c}, 0) ` +
    `WHEN w.type = 'credit' AND w.refund = true THEN -IFNULL(${c}, 0) ELSE 0 END)`;
  const [wal] = await query(
    `SELECT IFNULL(${net('w.suvidhaTax')}, 0) AS govt, IFNULL(${net('w.suvidhaServiceCharge')}, 0) AS revenue ` +
    'FROM `bwi-cabswalle.businessDataset.Wallet` w ' +
    "WHERE w.category = 'suvidha' " +
    'AND w.driverId NOT IN (SELECT driverId FROM `bwi-cabswalle.businessDataset.TestingDriverId`) ' +
    'AND ( (w.type = \'debit\' AND NOT EXISTS (' +
    '        SELECT 1 FROM `bwi-cabswalle.businessDataset.Wallet` r ' +
    "        WHERE r.referenceId = w.walletTxId AND r.type = 'credit' AND r.refund = TRUE)) " +
    "      OR (w.type = 'credit' AND w.refund = TRUE AND w.referenceId IS NULL) ) " +
    "AND DATE(w.createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@d)",
    p);
  return {
    govt: Number(pay.govt || 0) + Number(wal.govt || 0),
    revenue: Number(pay.revenue || 0) + Number(wal.revenue || 0),
  };
}

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, grp, amount, serviceCharge, net_revenue, tax ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const collRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, SUM(amount) AS amount ' +
    'FROM ( ' +
    "  SELECT istDate, amount FROM `bwi-cabswalle.reporting.v_collection_daily` WHERE category = 'suvidha' " +
    '  UNION ALL ' +
    "  SELECT istDate, amount FROM `bwi-cabswalle.reporting.v_consumption_daily` WHERE category = 'suvidha' " +
    ') ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d) ' +
    'GROUP BY 1',
    { start: windowStart, d: reportDate }
  );

  // Direct collection buckets straight off Payments (category 'suvidha'), one row per IST day.
  const payRows = await query(
    "SELECT CAST(DATE(createdAt, 'Asia/Kolkata') AS STRING) AS istDate, " + DIRECT_SELECT + ' ' +
    'FROM `bwi-cabswalle.businessDataset.Payments` ' +
    "WHERE category = 'suvidha' AND DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE(@start) AND DATE(@d) " +
    'GROUP BY 1',
    { start: windowStart, d: reportDate }
  );

  // Per-service completed-request counts (one row per service per day) — grouped into the
  // report's count buckets for the "Suvidha Request Count" subsection.
  const reqRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, service, request_count ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_per_service_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const sumFor = (ds, grp, fn) => rows
    .filter((r) => r.istDate === ds && (grp === null || r.grp === grp))
    .reduce((s, r) => s + Number(fn === 'gross' ? r.serviceCharge || 0 : r.net_revenue || 0), 0);

  // Total Collection = direct collection + wallet suvidha consumption
  const totalCollFor = (ds) => collRows
    .filter((r) => r.istDate === ds)
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const reqFor = (ds, services) => reqRows
    .filter((r) => r.istDate === ds && (services === null || services.includes(r.service)))
    .reduce((s, r) => s + Number(r.request_count || 0), 0);

  const payFor = (ds, col) => {
    const r = payRows.find((x) => x.istDate === ds);
    return r ? Number(r[col] || 0) : 0;
  };

  // Suvidha Govt Amount = SUM(tax) across both groups for the day (matches the MTD/YTD metric).
  const taxFor = (ds) => rows
    .filter((r) => r.istDate === ds)
    .reduce((s, r) => s + Number(r.tax || 0), 0);

  const defs = [
    { section: 'headline', key: 'suvidha_total_revenue', label: 'Total Suvidha Revenue', grp: null, fn: 'revenue' },
    { section: 'headline', key: 'suvidha_taxes_revenue', label: 'Taxes Revenue', grp: 'non_challan', fn: 'revenue' },
    { section: 'headline', key: 'suvidha_challan_revenue', label: 'Challan Revenue', grp: 'challan', fn: 'revenue' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(reportDate, d.grp, d.fn);
    const priorValue = sumFor(prior, d.grp, d.fn);
    return {
      reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null
    };
  });

  const totalCollValue = totalCollFor(reportDate);
  const totalCollPrior = totalCollFor(prior);
  metrics.push({
    reportName: REPORT_NAME, section: 'headline', metricKey: 'suvidha_total_collection',
    metricLabel: 'Suvidha Total Collection',
    value: totalCollValue, priorValue: totalCollPrior,
    pctDelta: pctDelta(totalCollValue, totalCollPrior), unit: 'inr', insightText: null,
  });

  // Direct collection metrics (breakdown / unit 'inr') — read by the Suvidha-only PDF; the
  // merged report skips suvidha breakdowns, so they stay out of it.
  for (const d of DIRECT_DEFS) {
    const value = payFor(reportDate, d.col);
    const priorValue = payFor(prior, d.col);
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
    });
  }

  // Suvidha Govt Amount Paid (breakdown / unit 'inr') — the day's govt tax/fees collected and
  // passed through to government. Rendered under Revenue (it is a pass-through, not cabswale's take).
  {
    const value = taxFor(reportDate);
    const priorValue = taxFor(prior);
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: 'suvidha_tax', metricLabel: 'Suvidha Govt Amount Paid',
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null,
    });
  }

  // Collection split (breakdown / unit 'inr') — Total Collection broken into its government-tax
  // portion and its service-charge (revenue) portion; together they are part of Total Collection.
  {
    const now = await collectionSplit(reportDate, reportDate);
    const before = await collectionSplit(prior, prior);
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: 'suvidha_govt_amount_collection',
      metricLabel: 'Suvidha Govt Amount Collection',
      value: now.govt, priorValue: before.govt, pctDelta: pctDelta(now.govt, before.govt), unit: 'inr', insightText: null,
    });
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: 'suvidha_revenue_collection',
      metricLabel: 'Suvidha Revenue Collection',
      value: now.revenue, priorValue: before.revenue, pctDelta: pctDelta(now.revenue, before.revenue), unit: 'inr', insightText: null,
    });
  }

  // Request-count metrics (breakdown / unit 'count') — not charted, not in the merged report.
  for (const r of REQ_DEFS) {
    const value = reqFor(reportDate, r.services);
    const priorValue = reqFor(prior, r.services);
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: r.key, metricLabel: r.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'count', insightText: null,
    });
  }

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: sumFor(ds, d.grp, d.fn) });
    }
    for (const d of DIRECT_DEFS) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: payFor(ds, d.col) });
    }
    series.push({ reportName: REPORT_NAME, seriesKey: 'suvidha_total_collection', pointDate: ds, value: totalCollFor(ds) });
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build, DIRECT_DEFS, DIRECT_SELECT, collectionSplit };
