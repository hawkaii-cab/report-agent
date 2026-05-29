// Weekly Wallet — ISO-week mirror of reports/consumption.js. Debits (booking/suvidha/others)
// from v_consumption_weekly; walletTopUp from v_wallet_topup_weekly. All flow -> weekly sums.
const { query, weekBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'consumption';

async function build(reportWeekEnd) {
  const weeks = weekBuckets(reportWeekEnd, 7).map((b) => b.weekStart);
  const cur = weeks[weeks.length - 1];
  const prior = weeks[weeks.length - 2];

  const consumptionRows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, category, amount ' +
    'FROM `bwi-cabswalle.reporting.v_consumption_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const topupRows = await query(
    'SELECT CAST(weekStart AS STRING) AS weekStart, category, amount ' +
    'FROM `bwi-cabswalle.reporting.v_wallet_topup_weekly` ' +
    'WHERE weekStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: weeks[0], end: cur }
  );
  const rows = [...consumptionRows, ...topupRows];
  const DEBIT_CATS = ['booking', 'suvidha', 'others'];
  const sumFor = (ws, cat) => rows
    .filter((r) => r.weekStart === ws && (cat === null ? DEBIT_CATS.includes(r.category) : r.category === cat))
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const defs = [
    { section: 'headline',  key: 'wallet_consumption',  label: 'Wallet Consumption', cat: null },
    { section: 'headline',  key: 'wallet_topup',        label: 'Wallet Recharge',    cat: 'walletTopUp' },
    { section: 'breakdown', key: 'booking_consumption', label: 'Booking',            cat: 'booking' },
    { section: 'breakdown', key: 'suvidha_consumption', label: 'Suvidha',            cat: 'suvidha' },
    { section: 'breakdown', key: 'others_consumption',  label: 'Other',              cat: 'others' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(cur, d.cat);
    const priorValue = sumFor(prior, d.cat);
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  const series = [];
  for (const ws of weeks) {
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ws, value: sumFor(ws, d.cat) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
