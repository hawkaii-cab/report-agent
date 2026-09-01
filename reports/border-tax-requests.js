const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'border_tax_requests';

// Completed border-tax requests, classified by payment split + membership:
//   credit request      → paymentSplitServiceCharge = 'credit'
//   normal request      → 'payment' AND driver has membership history
//   non member request  → 'payment' AND no membership history
//   other               → anything else (e.g. null paymentSplitServiceCharge)
// Scoped by COMPLETION date (completedAt), the same basis as the manual/auto split below,
// so the classification total reconciles exactly with manual + auto for the day.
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
       WHERE DATE(r.completedAt, 'Asia/Kolkata') = @reportDate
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

  // Manual vs auto requests by completion date, across three horizons (prev day / week / month
  // to date). processType 'auto' = AI-processed; everything else (NULL or 'manual') is manual.
  // Same scope as the classification above (completed requests, by completion date), so the
  // prev-day manual + auto equals the classification total.
  const weekStart = weekStartMonday(reportDate);
  const monthStartDay = monthStart(reportDate);
  const rangeStart = weekStart < monthStartDay ? weekStart : monthStartDay;
  let manualDay = 0, manualWtd = 0, manualMtd = 0;
  let autoDay = 0, autoWtd = 0, autoMtd = 0;
  try {
    const isManual = "(processType IS NULL OR processType = 'manual')";
    const isAuto = "processType = 'auto'";
    const dayP = "DATE(completedAt, 'Asia/Kolkata') = @d";
    const wtdP = "DATE(completedAt, 'Asia/Kolkata') BETWEEN @weekStart AND @d";
    const mtdP = "DATE(completedAt, 'Asia/Kolkata') BETWEEN @monthStart AND @d";
    const [mr] = await query(
      "SELECT " +
      `  COUNTIF(${isManual} AND ${dayP}) AS manual_day, ` +
      `  COUNTIF(${isManual} AND ${wtdP}) AS manual_wtd, ` +
      `  COUNTIF(${isManual} AND ${mtdP}) AS manual_mtd, ` +
      `  COUNTIF(${isAuto} AND ${dayP}) AS auto_day, ` +
      `  COUNTIF(${isAuto} AND ${wtdP}) AS auto_wtd, ` +
      `  COUNTIF(${isAuto} AND ${mtdP}) AS auto_mtd ` +
      "FROM `bwi-cabswalle.production.borderTaxRequests` " +
      "WHERE status = 'completed' AND DATE(completedAt, 'Asia/Kolkata') BETWEEN @rangeStart AND @d",
      { d: reportDate, weekStart, monthStart: monthStartDay, rangeStart }
    );
    manualDay = Number(mr.manual_day || 0);
    manualWtd = Number(mr.manual_wtd || 0);
    manualMtd = Number(mr.manual_mtd || 0);
    autoDay = Number(mr.auto_day || 0);
    autoWtd = Number(mr.auto_wtd || 0);
    autoMtd = Number(mr.auto_mtd || 0);
  } catch (e) {
    console.error(`  border_tax_requests — manual/auto-request query failed: ${e.message}`);
  }

  // External border-tax requests — businessDataset.SuvidhaBorderTax carries the new
  // teamId + externalRequest columns. That table holds ONLY completed requests (which is why
  // it has no `status` column), so every external row is a completed external request — no
  // completion filter is needed. Counts are ALL-TIME cumulative ("so far"), like the
  // agent-performance tables. The per-team breakdown LEFT JOINs businessDataset.SuvidhaTeams
  // for the display name, so every team appears (even at zero), ranked most-completed first.
  // Currently zero — the external-request flow is not yet live.
  let extTotal = 0;
  let extTeams = [];
  try {
    const [tot] = await query(
      `SELECT COUNTIF(externalRequest IS TRUE) AS c
       FROM \`bwi-cabswalle.businessDataset.SuvidhaBorderTax\``
    );
    extTotal = Number(tot.c || 0);

    extTeams = await query(
      `SELECT t.teamName AS team_name,
              COUNTIF(b.externalRequest IS TRUE) AS completed
       FROM \`bwi-cabswalle.businessDataset.SuvidhaTeams\` t
       LEFT JOIN \`bwi-cabswalle.businessDataset.SuvidhaBorderTax\` b
         ON b.teamId = t.teamId
       GROUP BY t.teamName
       ORDER BY completed DESC, t.teamName ASC`
    );
  } catch (e) {
    console.error(`  border_tax_requests — external-request query failed: ${e.message}`);
  }

  const defs = [
    { key: 'bt_total_requests', label: 'Total Requests', value: total, rank: 1 },
    { key: 'bt_credit_requests', label: 'Credit Request', value: credit, rank: 2 },
    { key: 'bt_normal_requests', label: 'Normal Request', value: normal, rank: 3 },
    { key: 'bt_non_member_requests', label: 'Non-Member Request', value: nonMember, rank: 4 },
    { key: 'bt_other_requests', label: 'Other / Unclassified', value: other, rank: 5 },
    { key: 'bt_manual_requests_prev_day', label: 'Manual Requests (Prev Day)', value: manualDay, rank: 6 },
    { key: 'bt_manual_requests_wtd', label: 'Manual Requests (This Week)', value: manualWtd, rank: 7 },
    { key: 'bt_manual_requests_mtd', label: 'Manual Requests (This Month)', value: manualMtd, rank: 8 },
    { key: 'bt_auto_requests_prev_day', label: 'Auto Requests (Prev Day)', value: autoDay, rank: 9 },
    { key: 'bt_auto_requests_wtd', label: 'Auto Requests (This Week)', value: autoWtd, rank: 10 },
    { key: 'bt_auto_requests_mtd', label: 'Auto Requests (This Month)', value: autoMtd, rank: 11 },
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

  // External-request analytics: one headline total + one row per team (metricLabel = team name,
  // priorValue = rank so the renderer can restore the descending order).
  metrics.push({
    reportName: REPORT_NAME,
    section: 'external',
    metricKey: 'bt_ext_completed_total',
    metricLabel: 'Total External Requests Completed',
    value: extTotal,
    priorValue: 0,
    pctDelta: null,
    unit: 'count',
    insightText: null,
  });
  extTeams.forEach((t, i) => {
    metrics.push({
      reportName: REPORT_NAME,
      section: 'external',
      metricKey: `bt_ext_team_${i + 1}`,
      metricLabel: t.team_name || 'Unknown Team',
      value: Number(t.completed || 0),
      priorValue: i + 1,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
