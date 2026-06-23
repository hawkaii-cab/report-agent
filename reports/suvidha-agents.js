const { query } = require('./lib');

const REPORT_NAME = 'suvidha_agents';

// Only these agents are reported, in this display order.
const AGENTS = ['Nirali Shingadiya CWP', 'Aakash CWP', 'Jyoti CWP', 'AI Agent'];

// Per-agent completed / cancelled counts for one service table.
async function agentCounts(table, reportDate) {
  const sql = `
    SELECT
      assignedPartnerName AS agent_name,
      COUNTIF(status = 'completed') AS completed_requests,
      COUNTIF(status IN ('refunded', 'cancelled')) AS cancelled_requests
    FROM \`bwi-cabswalle.production.${table}\`
    WHERE DATE(updatedAt, 'Asia/Kolkata') = @reportDate
      AND status IN ('completed', 'refunded', 'cancelled')
      AND assignedPartnerName IN UNNEST(@agents)
    GROUP BY agent_name`;
  const rows = await query(sql, { reportDate, agents: AGENTS });
  const map = {};
  rows.forEach((r) => {
    map[r.agent_name] = {
      completed: Number(r.completed_requests || 0),
      cancelled: Number(r.cancelled_requests || 0),
    };
  });
  return map;
}

async function build(reportDate) {
  const metrics = [];

  let borderMap = {};
  let challanMap = {};
  try {
    [borderMap, challanMap] = await Promise.all([
      agentCounts('borderTaxRequests', reportDate),
      agentCounts('challanRequestsRaw', reportDate),
    ]);
  } catch (e) {
    console.error(`  suvidha_agents — query failed: ${e.message}`);
  }

  AGENTS.forEach((name, index) => {
    const rank = index + 1;
    const border = borderMap[name] || { completed: 0, cancelled: 0 };
    const challan = challanMap[name] || { completed: 0, cancelled: 0 };

    const push = (metricKey, value) => {
      metrics.push({
        reportName: REPORT_NAME,
        section: 'breakdown',
        metricKey,
        metricLabel: name,
        value,
        priorValue: rank,
        pctDelta: null,
        unit: 'count',
        insightText: null,
      });
    };

    push('agent_border_tax_completed', border.completed);
    push('agent_border_tax_cancelled', border.cancelled);
    push('agent_challan_completed', challan.completed);
    push('agent_challan_cancelled', challan.cancelled);
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
