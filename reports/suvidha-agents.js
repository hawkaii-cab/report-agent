const { query } = require('./lib');

const REPORT_NAME = 'suvidha_agents';

// 'AI Agent' is a virtual agent. Every other agent is discovered from the data by
// assignedPartnerName — the report lists every agent who has handled at least one
// request, not a fixed roster.

// Per-agent completed / cancelled counts for one service table — both for the report day
// (daily) and across the table's full history (overall / all-time). The date predicate lives
// inside each COUNTIF so a single scan yields both horizons.
//
// When aiByProcessType is true (border tax), auto-processed requests (processType = 'auto',
// which carry no assignedPartnerName) are attributed to the virtual 'AI Agent'; every human
// agent is matched by its assignedPartnerName. Tables without processType (challan) pass false.
// Either way, only rows with a real agent (auto, or a non-empty assignedPartnerName) are counted,
// so unassigned requests never produce a phantom agent row.
async function agentCounts(table, reportDate, aiByProcessType) {
  const agentExpr = aiByProcessType
    ? "CASE WHEN processType = 'auto' THEN 'AI Agent' ELSE assignedPartnerName END"
    : 'assignedPartnerName';
  const matchClause = aiByProcessType
    ? "(processType = 'auto' OR (assignedPartnerName IS NOT NULL AND assignedPartnerName != ''))"
    : "(assignedPartnerName IS NOT NULL AND assignedPartnerName != '')";
  const sql = `
    SELECT
      ${agentExpr} AS agent_name,
      COUNTIF(DATE(updatedAt, 'Asia/Kolkata') = @reportDate AND status = 'completed') AS completed_requests_daily,
      COUNTIF(DATE(updatedAt, 'Asia/Kolkata') = @reportDate AND status IN ('refunded', 'cancelled')) AS cancelled_requests_daily,
      COUNTIF(status = 'completed') AS completed_requests_overall,
      COUNTIF(status IN ('refunded', 'cancelled')) AS cancelled_requests_overall
    FROM \`bwi-cabswalle.production.${table}\`
    WHERE status IN ('completed', 'refunded', 'cancelled')
      AND ${matchClause}
    GROUP BY agent_name`;
  const rows = await query(sql, { reportDate });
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
      agentCounts('borderTaxRequests', reportDate, true),
      agentCounts('challanRequestsRaw', reportDate, false),
    ]);
  } catch (e) {
    console.error(`  suvidha_agents — query failed: ${e.message}`);
  }

  // Every agent that appears in either service, deduped. 'AI Agent' first if present,
  // then the rest — final display order is decided by the rank we assign below.
  const allNames = Array.from(new Set([...Object.keys(borderMap), ...Object.keys(challanMap)]));

  // Drop agents with no work at all (0 across border tax AND challan). A name only ever
  // lands in a map when it has ≥1 completed/cancelled row, so this is a safety net.
  const totalWork = (name) => {
    const b = borderMap[name] || EMPTY_COUNTS;
    const c = challanMap[name] || EMPTY_COUNTS;
    return b.overall.completed + b.overall.cancelled + c.overall.completed + c.overall.cancelled;
  };

  // Sort descending by border-tax completed (all-time); ties broken by total work, then name.
  const rankedNames = allNames
    .filter((name) => totalWork(name) > 0)
    .sort((a, b) => {
      const bd = (borderMap[b] || EMPTY_COUNTS).overall.completed - (borderMap[a] || EMPTY_COUNTS).overall.completed;
      if (bd !== 0) return bd;
      const tw = totalWork(b) - totalWork(a);
      if (tw !== 0) return tw;
      return a.localeCompare(b);
    });

  rankedNames.forEach((name, index) => {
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
