// Challanwala report — how well each settlement party actually executes a challan.
//
// The question this answers: of the challans drivers hand us, how many do WE settle and how
// many do we route to the Challanwala partner, and which side finishes the job? Both sides are
// reported on identical stages so they can be compared directly, and the partner's own approval
// pipeline is broken out so a rejection can be attributed rather than just counted.
//
// Source: reporting.v_challanwala_daily ← businessDataset.SubChallanRequests, TESTING DRIVERS
// EXCLUDED. That exclusion is not cosmetic here: of 213 raw rows 31 are test traffic, and every
// `cancelled` and every `pending` row in the table is test-only. Reporting the raw table invents
// a cancellation problem that does not exist.
//
// Emits (reportName 'challanwala'), each × prev day / week-to-date / month-to-date:
//   headline   — handled, completed, refunded, still processing, completion rate
//   party      — the same five stages for cabswale and for challanwala, side by side
//   pipeline   — Challanwala's internal approval states, incl. the two rejection reasons
//   ai_agent   — the AI agent's outcomes (cabswale side only — it never runs on partner rows)
//   routing    — challan type × party, which is what actually decides the routing
//   money      — challan value settled, cabswale's take, the partner's take, refund exposure
//   series     — 7-day daily trends
const { query, weekStartMonday, monthStart, addDays } = require('./lib');

const REPORT_NAME = 'challanwala';
const VIEW = '`bwi-cabswalle.reporting.v_challanwala_daily`';

// The two parties, in report order. `unknown` rows (blank settlementBy) are counted in the
// totals but never get a column of their own — there are 2 of them and both are junk rows.
const PARTIES = [
  { key: 'cabswale', label: 'Cabswale (settled in-house)' },
  { key: 'challanwala', label: 'Challanwala (routed to partner)' },
];

// Outcome stages, shared by the headline and by both party blocks so the two are comparable.
const STAGES = [
  { col: 'handled', label: 'Sub-challans handled', note: 'every sub-challan raised on this side' },
  { col: 'completed', label: 'Completed', note: 'the challan was paid and settled' },
  { col: 'refunded', label: 'Refunded (could not execute)', note: 'came back to the driver — the money was returned' },
  { col: 'processing', label: 'Still processing', note: 'accepted and mid-flight, no outcome yet' },
  { col: 'pending', label: 'Pending', note: 'raised but not yet picked up' },
  { col: 'cancelled', label: 'Cancelled', note: 'cancelled outright — zero in live data, all six were test rows' },
];

// Challanwala's internal approval pipeline. The two rejection states are what turn into refunds
// (verified: cw_admin_rejected + cw_team_rejected equals the refunded count exactly).
const PIPELINE = [
  { col: 'cw_approved', label: 'Approval approved', note: 'cleared the partner’s approval step' },
  { col: 'cw_completed', label: 'Marked completed', note: 'partner closed the challan' },
  { col: 'cw_assigned', label: 'Assigned to challan team', note: 'queued with their team' },
  { col: 'cw_working', label: 'Team working on it', note: 'actively being worked' },
  { col: 'cw_pending', label: 'Pending with partner', note: 'received, not yet started' },
  { col: 'cw_admin_rejected', label: 'Rejected by admin', note: 'partner admin refused it → refund' },
  { col: 'cw_team_rejected', label: 'Rejected by challan team', note: 'partner team refused it → refund' },
];

const AI = [
  { col: 'ai_completed', label: 'AI agent completed', note: 'the agent settled it end to end' },
  { col: 'ai_failed', label: 'AI agent failed', note: 'the agent could not finish — a human picks it up' },
  { col: 'ai_cancelled', label: 'AI agent cancelled', note: 'the agent run was cancelled' },
];

const TYPES = [
  { col: 'type_virtual', label: 'Virtual court' },
  { col: 'type_physical', label: 'Physical court' },
  { col: 'type_online', label: 'Online' },
];

const MONEY = [
  { col: 'completed_challan_amount', label: 'Challan face value settled', unit: 'inr',
    note: 'the challans’ own stated value, on the ones actually paid' },
  { col: 'completed_charged_amount', label: 'Challan amount charged', unit: 'inr',
    note: 'what drivers were actually billed for those challans' },
  { col: 'completed_reduction', label: 'Charged below face value', unit: 'inr',
    note: '⚠ unconfirmed — court reduction or a data problem; do not book as revenue or saving' },
  { col: 'completed_reduced_n', label: 'Sub-challans charged below face', unit: 'count',
    note: '12 of 131 live completions, all cabswale-settled; every partner row matched exactly' },
  { col: 'completed_collected', label: 'Total collected from drivers', unit: 'inr',
    note: 'charged amount + service charges + GST + gateway' },
  { col: 'cabswale_sc', label: 'Cabswale service charge earned', unit: 'inr',
    note: 'our take — earned on BOTH sides, including partner-settled challans' },
  { col: 'challanwala_sc', label: 'Challanwala service charge paid', unit: 'inr',
    note: 'what the partner earns; zero by construction on in-house settlements' },
  { col: 'gst', label: 'GST', unit: 'inr', note: 'collected on the service charges' },
  { col: 'gateway', label: 'Gateway charge', unit: 'inr', note: 'payment gateway cost' },
  { col: 'refunded_challan_amount', label: 'Refund exposure', unit: 'inr',
    note: 'challan value on sub-challans that came back' },
];

// SUM(IF(<window>, col, 0)) for the three windows, optionally scoped to one settlement party.
function windows(cols, partyKey) {
  const scope = partyKey ? ` AND settlement_by = '${partyKey}'` : '';
  const parts = [];
  cols.forEach((c) => {
    parts.push(
      `SUM(IF(created_at = @reportDate${scope}, ${c}, 0))                   AS ${c}_prev`,
      `SUM(IF(created_at BETWEEN @wStart AND @reportDate${scope}, ${c}, 0)) AS ${c}_week`,
      `SUM(IF(created_at BETWEEN @mStart AND @reportDate${scope}, ${c}, 0)) AS ${c}_month`
    );
  });
  return parts;
}

const ALL_COLS = [
  ...STAGES.map((s) => s.col), ...PIPELINE.map((p) => p.col), ...AI.map((a) => a.col),
  ...TYPES.map((t) => t.col), ...MONEY.map((m) => m.col),
  'completed_hours_sum', 'completed_hours_n',
];

async function build(reportDate) {
  const params = {
    reportDate,
    wStart: weekStartMonday(reportDate),
    mStart: monthStart(reportDate),
  };

  const scalar = async (partyKey) => {
    const rows = await query(
      `SELECT ${windows(ALL_COLS, partyKey).join(',\n           ')} FROM ${VIEW}`, params);
    return (rows && rows[0]) || {};
  };

  let all = {}, byParty = {};
  try {
    all = await scalar(null);
    for (const p of PARTIES) byParty[p.key] = await scalar(p.key);
  } catch (e) {
    console.error(`  ${REPORT_NAME} — scalar query failed: ${e.message}`);
  }

  const metrics = [];
  // rank travels in priorValue (display order); the caption in insightText. No pctDelta — these
  // are window counts, not day-over-day comparisons, exactly like the funnel sections.
  const push = (section, metricKey, metricLabel, value, rank, unit, note) => metrics.push({
    reportName: REPORT_NAME, section, metricKey, metricLabel,
    value: Number(value || 0), priorValue: rank, pctDelta: null, unit, insightText: note,
  });
  // One metric emitted three times, once per window, keyed like the other window reports.
  const triple = (section, base, label, row, col, rank, unit, note) => {
    push(section, `${base}_prev`, label, row[`${col}_prev`], rank, unit, note);
    push(section, `${base}_week`, label, row[`${col}_week`], rank, unit, note);
    push(section, `${base}_month`, label, row[`${col}_month`], rank, unit, note);
  };

  // ── Headline: both parties combined ──
  STAGES.forEach((s, i) =>
    triple('headline', s.col, s.label, all, s.col, i + 1, 'count', s.note));

  const rate = (row, w) => {
    const h = Number(row[`handled_${w}`] || 0);
    return h ? (Number(row[`completed_${w}`] || 0) / h) * 100 : 0;
  };
  ['prev', 'week', 'month'].forEach((w) =>
    push('headline', `completion_rate_${w}`, 'Completion rate', rate(all, w),
      STAGES.length + 1, 'pct', 'completed ÷ handled, on the same created-day cohort'));

  // Average turnaround, derived from the stored SUM + N so it averages correctly over a range.
  ['prev', 'week', 'month'].forEach((w) => {
    const n = Number(all[`completed_hours_n_${w}`] || 0);
    push('headline', `turnaround_${w}`, 'Avg hours to settle',
      n ? Number(all[`completed_hours_sum_${w}`] || 0) / n : 0,
      STAGES.length + 2, 'count', 'created → settled, completed sub-challans only');
  });

  // ── Party comparison: identical stages for each side ──
  PARTIES.forEach((p, pi) => {
    const row = byParty[p.key] || {};
    STAGES.forEach((s, i) =>
      triple('party', `${p.key}_${s.col}`, `${p.label} — ${s.label}`, row, s.col,
        pi * 100 + i + 1, 'count', s.note));
    ['prev', 'week', 'month'].forEach((w) =>
      push('party', `${p.key}_completion_rate_${w}`, `${p.label} — Completion rate`,
        rate(row, w), pi * 100 + STAGES.length + 1, 'pct',
        'completed ÷ handled on this side'));
    ['prev', 'week', 'month'].forEach((w) => {
      const n = Number(row[`completed_hours_n_${w}`] || 0);
      push('party', `${p.key}_turnaround_${w}`, `${p.label} — Avg hours to settle`,
        n ? Number(row[`completed_hours_sum_${w}`] || 0) / n : 0,
        pi * 100 + STAGES.length + 2, 'count', 'created → settled');
    });
  });

  // ── Challanwala's internal pipeline (partner rows only) ──
  const cw = byParty.challanwala || {};
  PIPELINE.forEach((p, i) =>
    triple('pipeline', p.col, p.label, cw, p.col, i + 1, 'count', p.note));

  // ── AI agent (cabswale side only) ──
  const cb = byParty.cabswale || {};
  AI.forEach((a, i) => triple('ai_agent', a.col, a.label, cb, a.col, i + 1, 'count', a.note));

  // ── Routing: challan type per party ──
  PARTIES.forEach((p, pi) => {
    const row = byParty[p.key] || {};
    TYPES.forEach((t, i) =>
      triple('routing', `${p.key}_${t.col}`, `${p.label} — ${t.label}`, row, t.col,
        pi * 100 + i + 1, 'count', null));
  });

  // ── Money, split by party ──
  PARTIES.forEach((p, pi) => {
    const row = byParty[p.key] || {};
    MONEY.forEach((m, i) =>
      triple('money', `${p.key}_${m.col}`, `${p.label} — ${m.label}`, row, m.col,
        pi * 100 + i + 1, m.unit, m.note));
  });

  // ── 7-day series ──
  const series = [];
  try {
    const days = await query(
      `SELECT CAST(created_at AS STRING) d, settlement_by, handled, completed, refunded, ` +
      `cabswale_sc FROM ${VIEW} WHERE created_at BETWEEN DATE(@start) AND DATE(@d)`,
      { start: addDays(reportDate, -6), d: reportDate });
    const add = (seriesKey, pointDate, value) =>
      series.push({ reportName: REPORT_NAME, seriesKey, pointDate, value: Number(value || 0) });
    for (let i = 6; i >= 0; i--) {
      const ds = addDays(reportDate, -i);
      const rows = days.filter((r) => r.d === ds);
      const sum = (col, party) => rows
        .filter((r) => (party ? r.settlement_by === party : true))
        .reduce((a, r) => a + Number(r[col] || 0), 0);
      add('challanwala_handled', ds, sum('handled'));
      add('challanwala_completed', ds, sum('completed'));
      add('challanwala_refunded', ds, sum('refunded'));
      add('challanwala_partner_handled', ds, sum('handled', 'challanwala'));
      add('challanwala_inhouse_handled', ds, sum('handled', 'cabswale'));
      add('challanwala_cabswale_sc', ds, sum('cabswale_sc'));
    }
  } catch (e) {
    console.error(`  ${REPORT_NAME} — series query failed: ${e.message}`);
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build, PARTIES, STAGES, PIPELINE, AI, TYPES, MONEY };
