// Monthly Wallet — calendar-month mirror of reports/consumption.js. Debits (booking/suvidha/others)
// from v_consumption_monthly; walletTopUp from v_wallet_topup_monthly. All flow -> monthly sums.
const { query, monthBuckets, pctDelta } = require('../lib');

const REPORT_NAME = 'consumption';

async function build(reportMonthEnd) {
  const months = monthBuckets(reportMonthEnd, 7).map((b) => b.monthStart);
  const cur = months[months.length - 1];
  const prior = months[months.length - 2];

  const consumptionRows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, category, amount ' +
    'FROM `bwi-cabswalle.reporting.v_consumption_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const topupRows = await query(
    'SELECT CAST(monthStart AS STRING) AS monthStart, category, amount ' +
    'FROM `bwi-cabswalle.reporting.v_wallet_topup_monthly` ' +
    'WHERE monthStart BETWEEN DATE(@start) AND DATE(@end)',
    { start: months[0], end: cur }
  );
  const holdRows = await query(
    'SELECT CAST(DATE_TRUNC(DATE(createdAt, \'Asia/Kolkata\'), MONTH) AS STRING) AS monthStart, ' +
    '  SUM(CASE ' +
    '    WHEN status IN (\'driverAssigned\', \'driverAssigningManually\', \'tripLocked\', \'started\') THEN advanceAmount ' +
    '    ELSE 0 ' +
    '  END) AS amount ' +
    'FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    'WHERE DATE(createdAt, \'Asia/Kolkata\') BETWEEN DATE(@start) AND DATE(@end) ' +
    'GROUP BY monthStart',
    { start: months[0], end: reportMonthEnd }
  );
  const formattedHoldRows = holdRows.map(hr => ({
    monthStart: hr.monthStart,
    category: 'guaranteed_hold',
    amount: hr.amount
  }));
  const rows = [...consumptionRows, ...topupRows, ...formattedHoldRows];
  const DEBIT_CATS = ['booking', 'suvidha', 'others'];
  const sumFor = (ms, cat) => rows
    .filter((r) => r.monthStart === ms && (cat === null ? DEBIT_CATS.includes(r.category) : r.category === cat))
    .reduce((s, r) => s + Number(r.amount || 0), 0);

  const defs = [
    { section: 'headline',  key: 'wallet_consumption',  label: 'Wallet Consumption', cat: null },
    { section: 'headline',  key: 'wallet_topup',        label: 'Wallet Recharge',    cat: 'walletTopUp' },
    { section: 'breakdown', key: 'booking_consumption', label: 'Booking',            cat: 'booking' },
    { section: 'breakdown', key: 'suvidha_consumption', label: 'Suvidha',            cat: 'suvidha' },
    { section: 'breakdown', key: 'guaranteed_hold_amount', label: 'Hold Amount (Guaranteed Trips)', cat: 'guaranteed_hold' },
    { section: 'breakdown', key: 'others_consumption',  label: 'Other',              cat: 'others' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(cur, d.cat);
    const priorValue = sumFor(prior, d.cat);
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  const series = [];
  for (const ms of months) {
    for (const d of defs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ms, value: sumFor(ms, d.cat) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
