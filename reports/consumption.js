// Report 7 — Wallet: daily wallet movement (IST day). wallet_consumption = total
// debits (booking + suvidha + others); wallet_topup = credit-only inflow.  Source: Wallet.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'consumption';

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const consumptionRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, category, amount ' +
    'FROM `bwi-cabswalle.reporting.v_consumption_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const topupRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, category, amount ' +
    'FROM `bwi-cabswalle.reporting.v_wallet_topup_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const rows = [...consumptionRows, ...topupRows];
  // cat=null sums the three debit categories — total wallet debits (outflow).
  // walletTopUp lives in the same view but is excluded from that total.
  const DEBIT_CATS = ['booking', 'suvidha', 'others'];
  const sumFor = (ds, cat) => rows
    .filter((r) => r.istDate === ds && (cat === null ? DEBIT_CATS.includes(r.category) : r.category === cat))
    .reduce((s, r) => s + Number(r.amount || 0), 0);


  const defs = [
    { section: 'headline',  key: 'wallet_consumption',  label: 'Wallet Consumption',  cat: null },
    { section: 'headline',  key: 'wallet_topup',        label: 'Wallet Recharge',     cat: 'walletTopUp' },
    { section: 'breakdown', key: 'booking_consumption', label: 'Booking', cat: 'booking' },
    { section: 'breakdown', key: 'suvidha_consumption', label: 'Suvidha', cat: 'suvidha' },
    { section: 'breakdown', key: 'others_consumption',  label: 'Other',   cat: 'others' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(reportDate, d.cat);
    const priorValue = sumFor(prior, d.cat);
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: sumFor(ds, d.cat) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
