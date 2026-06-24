// Per-service Suvidha breakdown — revenue (serviceCharge / 1.18) and gross (serviceCharge)
// for each of the 8 individual Suvidha sub-services per IST day, plus transaction count.
// Source: v_suvidha_per_service_daily.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'suvidha_per_service';

// Human-readable labels for each service tag (matches the view's `service` column).
const SERVICE_LABELS = {
  aitp:             'AITP',
  border_tax:       'Border Tax',
  puc:              'PUC',
  state_tax:        'State Tax',
  state_tax_check:  'State Tax Check',
  challan_requests: 'Challan Requests',
  challan_check:    'Challan Check',
};

const SERVICES = Object.keys(SERVICE_LABELS);

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, service, amount, serviceCharge, net_revenue, walletAmount ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_per_service_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const sumFor = (ds, svc, fn) => rows
    .filter((r) => r.istDate === ds && r.service === svc)
    .reduce((s, r) => s + Number(fn === 'gross' ? r.serviceCharge || 0 : r.net_revenue || 0), 0);

  const collFor = (ds, svc) => rows
    .filter((r) => r.istDate === ds && r.service === svc)
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const walletCollFor = (ds, svc) => rows
    .filter((r) => r.istDate === ds && r.service === svc)
    .reduce((s, r) => s + Number(r.walletAmount || 0), 0);

  const metrics = [];
  for (const svc of SERVICES) {
    const label = SERVICE_LABELS[svc];
    // Revenue (pre-GST)
    const rev = sumFor(reportDate, svc, 'revenue');
    const revPrior = sumFor(prior, svc, 'revenue');
    metrics.push({
      reportName: REPORT_NAME, section: 'headline',
      metricKey: `svc_${svc}_revenue`, metricLabel: `${label} Revenue`,
      value: rev, priorValue: revPrior, pctDelta: pctDelta(rev, revPrior),
      unit: 'inr', insightText: null,
    });
    // Gross (incl. GST)
    const gross = sumFor(reportDate, svc, 'gross');
    const grossPrior = sumFor(prior, svc, 'gross');
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown',
      metricKey: `svc_${svc}_gross`, metricLabel: `${label} (incl. GST)`,
      value: gross, priorValue: grossPrior, pctDelta: pctDelta(gross, grossPrior),
      unit: 'inr', insightText: null,
    });
    // Collection (full amount — govt fees + service charge)
    const coll = collFor(reportDate, svc);
    const collPrior = collFor(prior, svc);
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown',
      metricKey: `svc_${svc}_collection`, metricLabel: `${label} Collection`,
      value: coll, priorValue: collPrior, pctDelta: pctDelta(coll, collPrior),
      unit: 'inr', insightText: null,
    });
    
    if (svc === 'border_tax' || svc === 'challan_check') {
      const walletAmt = walletCollFor(reportDate, svc);
      const walletAmtPrior = walletCollFor(prior, svc);
      metrics.push({
        reportName: REPORT_NAME, section: 'breakdown',
        metricKey: `svc_${svc}_wallet_collection`, metricLabel: `${label} Wallet Paid`,
        value: walletAmt, priorValue: walletAmtPrior, pctDelta: pctDelta(walletAmt, walletAmtPrior),
        unit: 'inr', insightText: null,
      });
    }
  }

  // 7-day series for each service (revenue)
  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const svc of SERVICES) {
      series.push({
        reportName: REPORT_NAME,
        seriesKey: `svc_${svc}_revenue`,
        pointDate: ds,
        value: sumFor(ds, svc, 'revenue'),
      });
    }
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build, SERVICE_LABELS, SERVICES };
