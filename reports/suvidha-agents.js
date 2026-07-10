const { query } = require('./lib');

const REPORT_NAME = 'suvidha_agents';

// Agent performance has two parts, both all-time / current-state (no per-day dimension):
//
//   COMPLETED — sourced from businessDataset.cwPartners, a partner master table whose
//     *CompletedReqCount columns hold each agent's cumulative completed-request totals per service,
//     synced nightly by a cron after 00:00 IST. The table may be empty between syncs; once rows
//     land they flow straight through. Emits metricKeys ending in '_completed'.
//
//   CANCELLED — cwPartners has no cancelled dimension, so per-agent cancellations come from the
//     raw request tables instead. Border Tax (production.borderTaxRequests, all refunded/cancelled)
//     + Challan (production.challanRequestsRaw, refunded/cancelled challan *payments* only —
//     amountTotalAmount != 121 and > 99 to drop challan-check fees and sub-₹100 rows), each grouped
//     by assignedPartnerName. The two sources are merged per agent and ranked once by the combined
//     total. Independent ranking and agent list from the completed table. Emits metricKeys ending in
//     '_cancelled'. More services (state tax, …) can be added as their sources are wired in.
//
// Known service columns -> stable metricKey + display label. The synced schema has changed before
// (services added/dropped), so we only query the columns that actually exist at run time — the
// section keeps working and the rendered table widens/narrows to match whatever cwPartners exposes.
const KNOWN_SERVICES = [
  { col: 'aitpCompletedReqCount',      key: 'agent_aitp_completed',       label: 'AITP' },
  { col: 'pucCompletedReqCount',       key: 'agent_puc_completed',        label: 'PUC' },
  { col: 'stateTaxCompletedReqCount',  key: 'agent_state_tax_completed',  label: 'State Tax' },
  { col: 'borderTaxCompletedReqCount', key: 'agent_border_tax_completed', label: 'Border Tax' },
  { col: 'challanCompletedReqCount',   key: 'agent_challan_completed',    label: 'Challan' },
];

async function build(reportDate) {
  const metrics = [];

  let services = [];
  let rows = [];
  try {
    const cols = await query(
      "SELECT column_name FROM `bwi-cabswalle.businessDataset`.INFORMATION_SCHEMA.COLUMNS " +
      "WHERE table_name = 'cwPartners'"
    );
    const present = new Set(cols.map((c) => c.column_name));
    services = KNOWN_SERVICES.filter((s) => present.has(s.col));
    if (services.length) {
      rows = await query(
        'SELECT name, ' +
        services.map((s) => `IFNULL(${s.col}, 0) AS ${s.col}`).join(', ') + ' ' +
        'FROM `bwi-cabswalle.businessDataset.cwPartners` ' +
        'WHERE deleted IS NOT TRUE'
      );
    } else {
      console.error('  suvidha_agents — no known *CompletedReqCount columns in cwPartners');
    }
  } catch (e) {
    console.error(`  suvidha_agents — cwPartners query failed: ${e.message}`);
  }

  // Total completed per agent; keep only agents with at least one completed request, then rank
  // by that total (descending), ties broken by name.
  const agents = rows
    .map((r) => {
      const counts = {};
      let total = 0;
      for (const s of services) {
        const v = Number(r[s.col] || 0);
        counts[s.key] = v;
        total += v;
      }
      return { name: r.name || '(unnamed)', counts, total };
    })
    .filter((a) => a.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  agents.forEach((agent, index) => {
    const rank = index + 1;
    const push = (metricKey, value) => {
      metrics.push({
        reportName: REPORT_NAME,
        section: 'breakdown',
        metricKey,
        metricLabel: agent.name,
        value,
        priorValue: rank,
        pctDelta: null,
        unit: 'count',
        insightText: null,
      });
    };

    for (const s of services) push(s.key, agent.counts[s.key]);
    push('agent_total_completed', agent.total);
  });

  // --- Cancellations (all-time) — Border Tax + Challan ---
  // Refunded or cancelled requests per assigned agent, from the raw request tables (cwPartners has
  // no cancelled dimension). Each source uses a well-formed predicate (the status OR is
  // parenthesised, so it isn't subject to AND/OR precedence). Sources are merged per agent and
  // ranked once by the combined total; 'agent_total_cancelled' sums every service column so more
  // sources can be added later without a render change.
  // Each source carries its own WHERE fragment (`assignedPartnerName IS NOT NULL` is added below).
  // Border Tax counts every refunded/cancelled row. Challan uses production.challanRequestsRaw and
  // excludes the ₹121 challan-check fee and sub-₹100 rows so only actual challan *payment*
  // cancellations are counted (not challan checks).
  const CANCEL_SOURCES = [
    {
      table: 'production.borderTaxRequests',
      key: 'agent_border_tax_cancelled',
      where: "status IN ('refunded', 'cancelled')",
    },
    {
      table: 'production.challanRequestsRaw',
      key: 'agent_challan_cancelled',
      where: "amountTotalAmount != 121 AND amountTotalAmount > 99 AND status IN ('refunded', 'cancelled')",
    },
  ];
  const cancelAgents = {}; // name -> { name, counts: { <metricKey>: n }, total }
  for (const src of CANCEL_SOURCES) {
    let rows = [];
    try {
      rows = await query(
        'SELECT assignedPartnerName AS name, COUNT(*) AS cnt ' +
        `FROM \`bwi-cabswalle.${src.table}\` ` +
        `WHERE ${src.where} AND assignedPartnerName IS NOT NULL ` +
        'GROUP BY assignedPartnerName'
      );
    } catch (e) {
      console.error(`  suvidha_agents — ${src.table} cancellation query failed: ${e.message}`);
    }
    for (const r of rows) {
      const v = Number(r.cnt || 0);
      if (v <= 0) continue;
      const name = r.name || '(unnamed)';
      if (!cancelAgents[name]) cancelAgents[name] = { name, counts: {}, total: 0 };
      cancelAgents[name].counts[src.key] = v;
      cancelAgents[name].total += v;
    }
  }

  Object.values(cancelAgents)
    .filter((a) => a.total > 0)
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
    .forEach((agent, index) => {
      const rank = index + 1;
      const push = (metricKey, value) => {
        metrics.push({
          reportName: REPORT_NAME,
          section: 'breakdown',
          metricKey,
          metricLabel: agent.name,
          value,
          priorValue: rank,
          pctDelta: null,
          unit: 'count',
          insightText: null,
        });
      };
      for (const src of CANCEL_SOURCES) push(src.key, agent.counts[src.key] || 0);
      push('agent_total_cancelled', agent.total);
    });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build, KNOWN_SERVICES };
