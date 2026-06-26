const { query } = require('./lib');

const REPORT_NAME = 'suvidha_agents';

// Agent performance is sourced from businessDataset.cwPartners — a partner master table whose
// *CompletedReqCount columns hold each agent's cumulative completed-request totals per service,
// synced nightly by a cron after 00:00 IST. It is a current-state snapshot (no per-day and no
// cancelled dimension), so the report shows all-time COMPLETED counts per agent. The table may be
// empty between syncs; once rows land, they flow straight through with no further changes.
//
// Source column -> displayed service. Order here is the column order in the rendered table.
const SERVICE_COLS = [
  { key: 'agent_aitp_completed',       col: 'aitpCompletedReqCount',      label: 'AITP' },
  { key: 'agent_puc_completed',        col: 'pucCompletedReqCount',       label: 'PUC' },
  { key: 'agent_state_tax_completed',  col: 'stateTaxCompletedReqCount',  label: 'State Tax' },
  { key: 'agent_border_tax_completed', col: 'borderTaxCompletedReqCount', label: 'Border Tax' },
  { key: 'agent_challan_completed',    col: 'challanCompletedReqCount',   label: 'Challan' },
];

async function build(reportDate) {
  const metrics = [];

  let rows = [];
  try {
    rows = await query(
      'SELECT name, ' +
      SERVICE_COLS.map((s) => `IFNULL(${s.col}, 0) AS ${s.col}`).join(', ') + ' ' +
      'FROM `bwi-cabswalle.businessDataset.cwPartners` ' +
      'WHERE deleted IS NOT TRUE'
    );
  } catch (e) {
    console.error(`  suvidha_agents — cwPartners query failed: ${e.message}`);
  }

  // Total completed per agent; keep only agents with at least one completed request, then rank
  // by that total (descending), ties broken by name.
  const agents = rows
    .map((r) => {
      const counts = {};
      let total = 0;
      for (const s of SERVICE_COLS) {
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

    for (const s of SERVICE_COLS) push(s.key, agent.counts[s.key]);
    push('agent_total_completed', agent.total);
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build, SERVICE_COLS };
