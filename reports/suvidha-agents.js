const { query } = require('./lib');

const REPORT_NAME = 'suvidha_agents';

// Only these agents are reported, in this display order.
const AGENTS = ['Nirali Shingadiya CWP', 'Aakash CWP', 'Jyoti CWP', 'AI Agent'];

// Per-agent completed / cancelled counts for one service table — both for the report day
// (daily) and across the table's full history (overall / all-time). The date predicate lives
// inside each COUNTIF so a single scan yields both horizons.
async function agentCounts(table, reportDate) {
  const sql = `
    SELECT
      assignedPartnerName AS agent_name,
      COUNTIF(DATE(updatedAt, 'Asia/Kolkata') = @reportDate AND status = 'completed') AS completed_requests_daily,
      COUNTIF(DATE(updatedAt, 'Asia/Kolkata') = @reportDate AND status IN ('refunded', 'cancelled')) AS cancelled_requests_daily,
      COUNTIF(status = 'completed') AS completed_requests_overall,
      COUNTIF(status IN ('refunded', 'cancelled')) AS cancelled_requests_overall
    FROM \`bwi-cabswalle.production.${table}\`
    WHERE status IN ('completed', 'refunded', 'cancelled')
      AND assignedPartnerName IN UNNEST(@agents)
    GROUP BY agent_name`;
  const rows = await query(sql, { reportDate, agents: AGENTS });
  const map = {};
  rows.forEach((r) => {
    map[r.agent_name] = {
      daily: {
        completed: Number(r.completed_requests_daily || 0),
        cancelled: Number(r.cancelled_requests_daily || 0),
      },
      overall: {
        completed: Number(r.completed_requests_overall || 0),
        cancelled: Number(r.cancelled_requests_overall || 0),
      },
    };
  });
  return map;
}

const EMPTY_COUNTS = { daily: { completed: 0, cancelled: 0 }, overall: { completed: 0, cancelled: 0 } };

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
    const border = borderMap[name] || EMPTY_COUNTS;
    const challan = challanMap[name] || EMPTY_COUNTS;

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

    push('agent_border_tax_completed_daily', border.daily.completed);
    push('agent_border_tax_cancelled_daily', border.daily.cancelled);
    push('agent_border_tax_completed_overall', border.overall.completed);
    push('agent_border_tax_cancelled_overall', border.overall.cancelled);
    push('agent_challan_completed_daily', challan.daily.completed);
    push('agent_challan_cancelled_daily', challan.daily.cancelled);
    push('agent_challan_completed_overall', challan.overall.completed);
    push('agent_challan_cancelled_overall', challan.overall.cancelled);
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
