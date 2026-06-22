const REPORT_NAME = 'suvidha_agents';

const DUMMY_AGENTS = [
  { name: 'Ramesh Kumar', borderTax: { completed: 45, expired: 3, cancelled: 8 }, challan: { completed: 30, expired: 1, cancelled: 4 } },
  { name: 'Suresh Singh', borderTax: { completed: 38, expired: 5, cancelled: 12 }, challan: { completed: 25, expired: 2, cancelled: 6 } },
  { name: 'Amit Sharma', borderTax: { completed: 52, expired: 2, cancelled: 5 }, challan: { completed: 42, expired: 0, cancelled: 3 } },
  { name: 'Vikram Patel', borderTax: { completed: 29, expired: 6, cancelled: 15 }, challan: { completed: 18, expired: 4, cancelled: 9 } },
  { name: 'Neha Gupta', borderTax: { completed: 41, expired: 1, cancelled: 7 }, challan: { completed: 35, expired: 1, cancelled: 5 } },
];

async function build(reportDate) {
  const metrics = [];

  DUMMY_AGENTS.forEach((agent, index) => {
    const rank = index + 1;
    
    // Border Tax Completed
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'agent_border_tax_completed',
      metricLabel: agent.name,
      value: agent.borderTax.completed,
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    // Border Tax Expired
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'agent_border_tax_expired',
      metricLabel: agent.name,
      value: agent.borderTax.expired,
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    // Border Tax Cancelled
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'agent_border_tax_cancelled',
      metricLabel: agent.name,
      value: agent.borderTax.cancelled,
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    // Challan Completed
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'agent_challan_completed',
      metricLabel: agent.name,
      value: agent.challan.completed,
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    // Challan Expired
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'agent_challan_expired',
      metricLabel: agent.name,
      value: agent.challan.expired,
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });

    // Challan Cancelled
    metrics.push({
      reportName: REPORT_NAME,
      section: 'breakdown',
      metricKey: 'agent_challan_cancelled',
      metricLabel: agent.name,
      value: agent.challan.cancelled,
      priorValue: rank,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build, DUMMY_AGENTS };
