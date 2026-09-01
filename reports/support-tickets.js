// Support Tickets — rollup metrics for all-time support tickets.
// Computes overall totals + category-wise breakdown of ticket counts and statuses.
const { query } = require('./lib');

const REPORT_NAME = 'support_tickets';

const q = `
  WITH categorized AS (
    SELECT
      CASE 
        WHEN LOWER(category) IN ('border tax', 'state tax', 'aitp', 'puc', 'rc change') THEN 'Tax'
        WHEN LOWER(category) IN ('profile', 'photos/videos', 'photos & videos', 'intro video') THEN 'Profile'
        WHEN LOWER(category) IN ('language', 'language selection') THEN 'Language'
        WHEN LOWER(category) IN ('challan', 'suvidha') THEN 'Challan'
        WHEN LOWER(category) IN ('aadhaar', 'dl') THEN 'KYC / Verification'
        WHEN LOWER(category) IN ('social links', 'social wall') THEN 'Social'
        ELSE category
      END AS merged_category,
      ticketId,
      status
    FROM \`bwi-cabswalle.production.supportTickets\`
  )
  SELECT
    merged_category AS category,
    COUNT(DISTINCT ticketId) AS total_tickets,
    COUNT(DISTINCT IF(status = 'open', ticketId, NULL)) AS open_count,
    COUNT(DISTINCT IF(status = 'inProgress', ticketId, NULL)) AS in_progress_count,
    COUNT(DISTINCT IF(status = 'hold', ticketId, NULL)) AS hold_count,
    COUNT(DISTINCT IF(status = 'resolved', ticketId, NULL)) AS resolved_count
  FROM categorized
  GROUP BY category
  ORDER BY total_tickets DESC
`;

// Per-agent stats (all-time), grouped by the agent a ticket is ASSIGNED to
// (assignedTo_name), ordered by most resolved. Same distinct-per-status counting as the
// category query above (so status columns can slightly exceed Assigned when a ticket moved
// through more than one status). Unassigned tickets (blank assignee) are excluded.
const agentQ = `
  SELECT
    assignedTo_name AS agent,
    COUNT(DISTINCT ticketId) AS assigned,
    COUNT(DISTINCT IF(status = 'open', ticketId, NULL)) AS open_count,
    COUNT(DISTINCT IF(status = 'inProgress', ticketId, NULL)) AS in_progress_count,
    COUNT(DISTINCT IF(status = 'hold', ticketId, NULL)) AS hold_count,
    COUNT(DISTINCT IF(status = 'resolved', ticketId, NULL)) AS resolved_count
  FROM \`bwi-cabswalle.production.supportTickets\`
  WHERE assignedTo_name IS NOT NULL AND TRIM(assignedTo_name) != ''
  GROUP BY agent
  ORDER BY resolved_count DESC
`;

async function build(reportDate) {
  let rows = [];
  try {
    rows = await query(q);
  } catch (e) {
    console.error(`  support_tickets — query failed: ${e.message}`);
  }

  const metrics = [];

  // 1. Calculate totals across all categories
  let totalTickets = 0;
  let totalOpen = 0;
  let totalInProgress = 0;
  let totalHold = 0;
  let totalResolved = 0;

  rows.forEach((r) => {
    totalTickets += Number(r.total_tickets || 0);
    totalOpen += Number(r.open_count || 0);
    totalInProgress += Number(r.in_progress_count || 0);
    totalHold += Number(r.hold_count || 0);
    totalResolved += Number(r.resolved_count || 0);
  });

  // 2. Add totals as headline metrics
  metrics.push({
    reportName: REPORT_NAME,
    section: 'headline',
    metricKey: 'total_tickets',
    metricLabel: 'Total Tickets',
    value: totalTickets,
    priorValue: null,
    pctDelta: null,
    unit: 'count',
    insightText: null,
  });
  metrics.push({
    reportName: REPORT_NAME,
    section: 'headline',
    metricKey: 'total_open',
    metricLabel: 'Total Open',
    value: totalOpen,
    priorValue: null,
    pctDelta: null,
    unit: 'count',
    insightText: null,
  });
  metrics.push({
    reportName: REPORT_NAME,
    section: 'headline',
    metricKey: 'total_in_progress',
    metricLabel: 'Total In Progress',
    value: totalInProgress,
    priorValue: null,
    pctDelta: null,
    unit: 'count',
    insightText: null,
  });
  metrics.push({
    reportName: REPORT_NAME,
    section: 'headline',
    metricKey: 'total_hold',
    metricLabel: 'Total Hold',
    value: totalHold,
    priorValue: null,
    pctDelta: null,
    unit: 'count',
    insightText: null,
  });
  metrics.push({
    reportName: REPORT_NAME,
    section: 'headline',
    metricKey: 'total_resolved',
    metricLabel: 'Total Resolved',
    value: totalResolved,
    priorValue: null,
    pctDelta: null,
    unit: 'count',
    insightText: null,
  });

  // 3. Add category-wise metrics as breakdown rows
  rows.forEach((r, i) => {
    const category = r.category || '(unknown)';
    const rank = i + 1; // PriorValue stores category sorting rank

    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'category_total_tickets',
      metricLabel: category,
      value: Number(r.total_tickets || 0),
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'category_open_count',
      metricLabel: category,
      value: Number(r.open_count || 0),
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'category_in_progress_count',
      metricLabel: category,
      value: Number(r.in_progress_count || 0),
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'category_hold_count',
      metricLabel: category,
      value: Number(r.hold_count || 0),
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'category_resolved_count',
      metricLabel: category,
      value: Number(r.resolved_count || 0),
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
  });

  // 4. Per-agent stats (all-time), ordered by most resolved. Section 'agent_data';
  // metricLabel = agent name; priorValue = display rank (resolved DESC).
  let agentRows = [];
  try {
    agentRows = await query(agentQ);
  } catch (e) {
    console.error(`  support_tickets (agents) — query failed: ${e.message}`);
  }

  agentRows.forEach((r, i) => {
    const agent = r.agent || '(unassigned)';
    const rank = i + 1;
    const pushAgent = (metricKey, value) => metrics.push({
      reportName: REPORT_NAME, section: 'agent_data', metricKey,
      metricLabel: agent, value: Number(value || 0), priorValue: rank,
      pctDelta: null, unit: 'count', insightText: null,
    });
    pushAgent('agent_assigned', r.assigned);
    pushAgent('agent_resolved', r.resolved_count);
    pushAgent('agent_open', r.open_count);
    pushAgent('agent_in_progress', r.in_progress_count);
    pushAgent('agent_hold', r.hold_count);
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
