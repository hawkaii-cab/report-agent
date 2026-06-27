const { query } = require('./lib');

const REPORT_NAME = 'suvidha_agents';

// Agent performance is sourced from businessDataset.cwPartners — a partner master table whose
// *CompletedReqCount columns hold each agent's cumulative completed-request totals per service,
// synced nightly by a cron after 00:00 IST. It is a current-state snapshot (no per-day and no
// cancelled dimension), so the report shows all-time COMPLETED counts per agent. The table may be
// empty between syncs; once rows land, they flow straight through with no further changes.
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

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build, KNOWN_SERVICES };
