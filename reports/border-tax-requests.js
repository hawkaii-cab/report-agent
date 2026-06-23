const { query } = require('./lib');

const REPORT_NAME = 'border_tax_requests';

// Completed border-tax requests, classified by payment split + membership:
//   credit request      → paymentSplitServiceCharge = 'credit'
//   normal request      → 'payment' AND driver has membership history
//   non member request  → 'payment' AND no membership history
//   other               → anything else (e.g. null paymentSplitServiceCharge)
async function build(reportDate) {
  let rows = [];
  try {
    rows = await query(
      `SELECT
         CASE
           WHEN r.paymentSplitServiceCharge = 'credit' THEN 'credit request'
           WHEN r.paymentSplitServiceCharge = 'payment' AND m.driverId IS NOT NULL THEN 'normal request'
           WHEN r.paymentSplitServiceCharge = 'payment' AND m.driverId IS NULL THEN 'non member request'
           ELSE 'other'
         END AS request_classification,
         COUNT(*) AS total_requests
       FROM \`bwi-cabswalle.production.borderTaxRequests\` r
       LEFT JOIN (
         SELECT DISTINCT driverId
         FROM \`bwi-cabswalle.businessDataset.DriversMembershipHistory\`
       ) m ON r.partnerDetailsId = m.driverId
       WHERE DATE(r.createdAt, 'Asia/Kolkata') = @reportDate
         AND r.status = 'completed'
       GROUP BY 1`,
      { reportDate }
    );
  } catch (e) {
    console.error(`  border_tax_requests — query failed: ${e.message}`);
  }

  const byClass = {};
  rows.forEach((r) => { byClass[r.request_classification] = Number(r.total_requests || 0); });

  const credit = byClass['credit request'] || 0;
  const normal = byClass['normal request'] || 0;
  const nonMember = byClass['non member request'] || 0;
  const other = byClass['other'] || 0;
  const total = credit + normal + nonMember + other;

  const defs = [
    { key: 'bt_total_requests', label: 'Total Requests', value: total, rank: 1 },
    { key: 'bt_credit_requests', label: 'Credit Request', value: credit, rank: 2 },
    { key: 'bt_normal_requests', label: 'Normal Request', value: normal, rank: 3 },
    { key: 'bt_non_member_requests', label: 'Non-Member Request', value: nonMember, rank: 4 },
    { key: 'bt_other_requests', label: 'Other / Unclassified', value: other, rank: 5 },
  ];

  const metrics = defs.map((d) => ({
    reportName: REPORT_NAME,
    section: 'breakdown',
    metricKey: d.key,
    metricLabel: d.label,
    value: d.value,
    priorValue: d.rank,
    pctDelta: null,
    unit: 'count',
    insightText: null,
  }));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
