// Report 7 — Wallet: daily wallet movement (IST day). wallet_consumption = total
// debits (booking + suvidha + others); wallet_topup = credit-only inflow.  Source: Wallet.
// Two named sub-parts of the `others` slice come from OUTSIDE Wallet, because a lead debit and
// a membership debit are indistinguishable inside it: lead spend from v_lead_model_daily, and
// membership spend from v_membership_wallet_daily. Neither is added to wallet_consumption —
// both are already inside `others`.
const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'consumption';

// Membership paid from the driver wallet — the two Wallet-group KPI cards. Both come from the
// same view row: `amount` is the money, `purchases` is how many memberships it bought.
const MEMBERSHIP_DEFS = [
  { key: 'membership_wallet_consumption', label: 'Membership (part of Other)', col: 'amount',    unit: 'inr' },
  { key: 'membership_wallet_purchases',   label: 'Membership Purchases (Wallet)', col: 'purchases', unit: 'count' },
];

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
  // Suvidha wallet spend split by subcategory (same net logic as wallet_consumption).
  const suvWalletRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, subcategory, amount ' +
    'FROM `bwi-cabswalle.reporting.v_suvidha_wallet_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  // Lead-panel spend funded from the wallet — reports/sql/v_lead_model_daily.sql
  // (`lead_wallet_spend`, filtered to paymentDetails_source='wallet'). Read from the lead
  // view rather than from Wallet because a lead debit is indistinguishable inside Wallet:
  // category='others' with a NULL subcategory, and no join key back to LeadPayments. So this
  // is a NAMED SUB-PART OF `others_consumption`, not a fourth sibling of booking/suvidha —
  // `others` also carries non-lead spend and stays the larger number.
  const leadWalletRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, lead_wallet_spend ' +
    'FROM `bwi-cabswalle.reporting.v_lead_model_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const leadWalletFor = (ds) =>
    Number((leadWalletRows.find((r) => r.istDate === ds) || {}).lead_wallet_spend || 0);

  // Membership bought from the wallet — reports/sql/v_membership_wallet_daily.sql
  // (production.driverWalletTransactions: the flow's fixed message since 2026-09-16 — 'Membership
  // purchase', 'Membership purchase (N days)', bare 'membership' — or a free-text agent note from
  // before it, minus the three that are not a sale). Read from that table
  // rather than from Wallet for the same reason as the lead spend above: inside Wallet a
  // membership debit is category='others' with a NULL subcategory and nothing that names it,
  // and Wallet carries no message column. So this too is a NAMED SUB-PART of
  // `others_consumption`, not a fourth sibling of booking/suvidha/others.
  const membershipRows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, amount, purchases ' +
    'FROM `bwi-cabswalle.reporting.v_membership_wallet_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );
  const membershipFor = (ds, col) =>
    Number((membershipRows.find((r) => r.istDate === ds) || {})[col] || 0);

  const holdRows = await query(
    'SELECT CAST(DATE(createdAt, \'Asia/Kolkata\') AS STRING) AS istDate, ' +
    '  SUM(CASE ' +
    '    WHEN status IN (\'driverAssigned\', \'driverAssigningManually\', \'tripLocked\', \'started\') THEN advanceAmount ' +
    '    ELSE 0 ' +
    '  END) AS amount ' +
    'FROM `bwi-cabswalle.businessDataset.guaranteedTrips` ' +
    'WHERE DATE(createdAt, \'Asia/Kolkata\') BETWEEN DATE(@start) AND DATE(@d) ' +
    'GROUP BY istDate',
    { start: windowStart, d: reportDate }
  );
  const formattedHoldRows = holdRows.map(hr => ({
    istDate: hr.istDate,
    category: 'guaranteed_hold',
    amount: hr.amount
  }));
  const rows = [...consumptionRows, ...topupRows, ...formattedHoldRows];
  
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
    { section: 'breakdown', key: 'guaranteed_hold_amount', label: 'Hold Amount (Guaranteed Trips)', cat: 'guaranteed_hold' },
    { section: 'breakdown', key: 'others_consumption',  label: 'Other',   cat: 'others' },
  ];

  const metrics = defs.map((d) => {
    const value = sumFor(reportDate, d.cat);
    const priorValue = sumFor(prior, d.cat);
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  // Lead-panel wallet spend — a sub-part of `others_consumption` above (see leadWalletRows).
  {
    const value = leadWalletFor(reportDate);
    const priorValue = leadWalletFor(prior);
    metrics.push({ reportName: REPORT_NAME, section: 'breakdown',
      metricKey: 'lead_wallet_consumption', metricLabel: 'Lead Panel (part of Other)',
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null });
  }

  // Membership bought from the wallet — also a sub-part of `others_consumption` (see
  // membershipRows). Amount and purchase count are the two KPI cards in the Wallet group.
  for (const d of MEMBERSHIP_DEFS) {
    const value = membershipFor(reportDate, d.col);
    const priorValue = membershipFor(prior, d.col);
    metrics.push({ reportName: REPORT_NAME, section: 'breakdown', metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: d.unit, insightText: null });
  }

  // Suvidha wallet spend by subcategory — net amount per IST day from v_suvidha_wallet_daily.
  const suvWalletFor = (ds, sub) => suvWalletRows
    .filter((r) => r.istDate === ds && r.subcategory === sub)
    .reduce((s, r) => s + Number(r.amount || 0), 0);
  const SUV_WALLET_DEFS = [
    { key: 'suvidha_border_tax_wallet', label: 'Border Tax Wallet', sub: 'borderTaxRequests' },
    { key: 'suvidha_state_tax_check_wallet', label: 'State Tax Check Wallet', sub: 'stateTaxRequests' },
    { key: 'suvidha_challan_check_wallet', label: 'Challan Check Wallet', sub: 'challanRequests' },
  ];
  for (const d of SUV_WALLET_DEFS) {
    const value = suvWalletFor(reportDate, d.sub);
    const priorValue = suvWalletFor(prior, d.sub);
    metrics.push({ reportName: REPORT_NAME, section: 'breakdown', metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null });
  }

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    for (const d of defs) {
      const val = sumFor(ds, d.cat);
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: val });
    }
    for (const d of SUV_WALLET_DEFS) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: suvWalletFor(ds, d.sub) });
    }
    series.push({ reportName: REPORT_NAME, seriesKey: 'lead_wallet_consumption', pointDate: ds, value: leadWalletFor(ds) });
    for (const d of MEMBERSHIP_DEFS) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: membershipFor(ds, d.col) });
    }
  }
  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
