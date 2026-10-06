// Support Tickets — month-to-date rollup: tickets RAISED from the 1st of the report month
// (IST) through the report day, each counted once at its LATEST status.
// Computes overall totals + category-wise breakdown + a fixed three-agent performance table.
const { query } = require('./lib');

const REPORT_NAME = 'support_tickets';

// The agents shown in the performance table, in display order. Exact assignedTo_name values:
// the older accounts 'Himani Sharma' (Apr–Jun 2026) and 'Tanisha' (Apr–May 2026) are separate
// logins and deliberately not merged in. 'Raahi' (3 tickets, 25 Aug 2026) is not 'Raahi Auto'.
const AGENTS = ['Raahi Auto', 'himani (A)', 'tanisha (B)'];

// production.supportTickets holds one row per ticket UPDATE, so a ticket that moved
// open → resolved has two rows. Reduce each ticket to its most recent row, so every ticket
// counts exactly once and the status columns sum to the total. The status is the ticket's
// CURRENT one (as of the last sync), not its status at the end of the report day — the table
// does not keep every version, so an as-of cut would drop tickets whose only row is newer.
const LATEST = `
  latest AS (
    SELECT *
    FROM \`bwi-cabswalle.production.supportTickets\`
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @monthStart AND @reportDate
    QUALIFY ROW_NUMBER() OVER (PARTITION BY ticketId ORDER BY updatedAt DESC, remarksCount DESC) = 1
  )`;

const q = `
  WITH ${LATEST},
  categorized AS (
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
      status
    FROM latest
  )
  SELECT
    merged_category AS category,
    COUNT(*) AS total_tickets,
    COUNTIF(status = 'open') AS open_count,
    COUNTIF(status = 'inProgress') AS in_progress_count,
    COUNTIF(status = 'hold') AS hold_count,
    COUNTIF(status = 'resolved') AS resolved_count
  FROM categorized
  GROUP BY category
  ORDER BY total_tickets DESC
`;

// Per-agent stats over the same month-to-date ticket set, grouped by the agent the ticket is
// ASSIGNED to (latest row). Only the AGENTS above; unassigned tickets are not in this table
// (they still count in the headline totals).
const agentQ = `
  WITH ${LATEST}
  SELECT
    assignedTo_name AS agent,
    COUNT(*) AS assigned,
    COUNTIF(status = 'open') AS open_count,
    COUNTIF(status = 'inProgress') AS in_progress_count,
    COUNTIF(status = 'hold') AS hold_count,
    COUNTIF(status = 'resolved') AS resolved_count
  FROM latest
  WHERE assignedTo_name IN UNNEST(@agents)
  GROUP BY agent
`;

async function build(reportDate) {
  const params = { monthStart: `${reportDate.slice(0, 7)}-01`, reportDate };

  let rows = [];
  try {
    rows = await query(q, params);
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
    metricLabel: 'Tickets Raised (MTD)',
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
    metricLabel: 'Total Open (MTD)',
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
    metricLabel: 'Total In Progress (MTD)',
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
    metricLabel: 'Total Hold (MTD)',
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
    metricLabel: 'Total Resolved (MTD)',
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

  // 4. Per-agent stats (month-to-date) for the fixed AGENTS list. Section 'agent_data';
  // metricLabel = agent name; priorValue = display rank (AGENTS order). Every agent gets a
  // row, zeros included, so a quiet month shows 0 rather than a missing agent.
  let agentRows = [];
  try {
    agentRows = await query(agentQ, { ...params, agents: AGENTS });
  } catch (e) {
    console.error(`  support_tickets (agents) — query failed: ${e.message}`);
  }
  const byAgent = new Map(agentRows.map((r) => [r.agent, r]));

  AGENTS.forEach((agent, i) => {
    const r = byAgent.get(agent) || {};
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
