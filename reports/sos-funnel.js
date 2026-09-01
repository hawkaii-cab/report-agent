// SOS funnel — the full alert, from the driver in distress starting an SOS through to a nearby
// driver actually calling them. Everything comes from production.driverAppScreenCountEvents;
// no other table is read.
//
// TWO POPULATIONS, ONE FUNNEL. Ranks 1-3 are the DRIVER IN DISTRESS. Ranks 4-7 are the NEARBY
// HELPERS one alert notifies — a different, much larger group, which is why the funnel grows at
// rank 4 instead of shrinking. That step is marked as a unit change so no percentage is drawn
// across the seam: 850 helpers over 104 alerts is a fan-out ratio, not a conversion rate.
//
// SIBLING STEPS. Cancelled and continued are two outcomes of the SAME parent (SOS started), not
// a chain — likewise accepted and declined both come off "help request answered". Each such step
// carries a `compare_rank` row naming the step it is a share OF, so the renderer never divides
// one sibling by the other. Without it, "continued" would read as a percentage of "cancelled".
//
// ⚠ RANK 1 IS DERIVED, AND IS A LOWER BOUND. The app fires NO "SOS triggered" event — verified
// against every screenName ever recorded (the SOS module has exactly 8, none of them a trigger).
// A started countdown can only end two ways, so rank 1 is reconstructed as the union of them:
//     sos_countdown_cancelled  (aborted before it fired)
//   ∪ sos_safe_confirmed       (it fired, and the driver later confirmed they were safe)
// It undercounts any alert that fired but where the driver never tapped "I'm safe" — resolved by
// an operator, phone lost, or simply ignored. An explicit sos_triggered event would replace this
// derivation with a real measurement and is the single most useful thing to add to the module.
//
// ⚠ production.sos is NOT used. It stopped syncing after May 2026 (451 rows all-time, none
// since), and screen-count events are the sanctioned source here regardless.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'sos_funnel';

// Funnel steps, in order. `screens` is matched against
// production.driverAppScreenCountEvents.screenName; a driver spanning several names in one step
// counts ONCE. `unit` doubles as the population label — the change from 'drivers' to 'helpers'
// is what makes the renderer suppress the meaningless cross-population percentage.
// `compareTo` names the rank this step is a share of (default: the step above).
const STEPS = [
  {
    screens: ['sos_countdown_cancelled', 'sos_safe_confirmed'],
    label: 'SOS started',
    note: 'derived — began an SOS countdown (cancelled it, or it fired and they confirmed safe)',
    unit: 'drivers',
  },
  {
    screens: ['sos_countdown_cancelled'],
    label: 'Cancelled during countdown',
    note: 'stopped the alert inside the countdown window — it never fired',
    unit: 'drivers',
    compareTo: 1,
  },
  {
    screens: ['sos_safe_confirmed'],
    label: 'SOS continued',
    note: 'let the countdown run out — the alert went live to nearby drivers',
    unit: 'drivers',
    compareTo: 1,
  },
  {
    screens: ['sos_help_request_accepted', 'sos_help_request_dismissed'],
    label: 'Help request answered',
    note: 'a nearby driver received the alert and acted on it either way',
    unit: 'helpers',
  },
  {
    screens: ['sos_help_request_accepted'],
    label: 'Accepted the request',
    note: 'agreed to help the driver in distress',
    unit: 'helpers',
    compareTo: 4,
  },
  {
    screens: ['sos_help_request_dismissed'],
    label: 'Declined the request',
    note: 'dismissed the alert without accepting it',
    unit: 'helpers',
    compareTo: 4,
  },
  {
    screens: ['sos_call_driver_tapped'],
    label: 'Called the driver',
    note: 'tapped call on the accepted-help screen — help actually made contact',
    unit: 'helpers',
    compareTo: 5,
  },
];

// Terminal outcome — red callout, not a bar. The only true downstream loss: a helper who
// accepted and then backed out, so the driver in distress was left expecting help.
const LEAK_STEP = {
  screens: ['sos_unable_to_help_tapped'],
  label: 'Accepted, then unable to help',
  note: 'backed out after accepting — the alert was answered but no contact was made',
  unit: 'leak',
};

// Distinct drivers per step per window. COUNT(DISTINCT driverId) is computed per window, never
// summed from daily counts — a driver appearing on several days counts once.
function stepQuery(steps) {
  const spine = steps.map((s, i) =>
    `SELECT ${i + 1} AS rank_, '${s.screens.join('|')}' AS step_key, ` +
    `[${s.screens.map((n) => `'${n}'`).join(', ')}] AS names`).join(' UNION ALL ');
  return `
    WITH steps AS ( ${spine} ),
    ev AS (
      SELECT screenName, driverId, DATE(createdAt, 'Asia/Kolkata') AS d
      FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
      WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    )
    SELECT
      s.rank_,
      s.step_key,
      COUNT(DISTINCT IF(e.d = @reportDate, e.driverId, NULL))                   AS drivers_prev,
      COUNT(DISTINCT IF(e.d BETWEEN @wStart AND @reportDate, e.driverId, NULL)) AS drivers_week,
      COUNT(DISTINCT e.driverId)                                                AS drivers_month
    FROM steps s
    LEFT JOIN ev e ON e.screenName IN UNNEST(s.names)
    GROUP BY s.rank_, s.step_key
    ORDER BY s.rank_;
  `;
}

async function build(reportDate) {
  const params = {
    reportDate,
    wStart: weekStartMonday(reportDate),
    mStart: monthStart(reportDate),
  };

  const allSteps = [...STEPS, LEAK_STEP];
  let rows = [];
  try {
    rows = await query(stepQuery(allSteps), params);
  } catch (e) {
    console.error(`  ${REPORT_NAME} — funnel query failed: ${e.message}`);
  }
  const byKey = {};
  rows.forEach((r) => { byKey[r.step_key] = r; });

  // One continuous ranked list. Every step is emitted even at zero, so the funnel keeps its
  // shape on a quiet day.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word: 'drivers' / 'helpers' (a bar), 'leak' (red callout)
  //   insightText — the caption printed under the step label
  // A `compare_rank` row is emitted only for steps whose denominator is not the step above.
  const metrics = [];
  let rank = 0;
  const push = (step) => {
    rank += 1;
    const r = rank;
    const v = byKey[step.screens.join('|')] || {};
    const row = (metricKey, value) => metrics.push({
      reportName: REPORT_NAME,
      section: 'funnel',
      metricKey,
      metricLabel: step.label,
      value: Number(value || 0),
      priorValue: r,
      pctDelta: null,
      unit: step.unit,
      insightText: step.note,
    });
    row('prev_day_drivers', v.drivers_prev);
    row('this_week_drivers', v.drivers_week);
    row('this_month_drivers', v.drivers_month);
    if (step.compareTo) row('compare_rank', step.compareTo);
  };

  STEPS.forEach(push);
  push(LEAK_STEP);

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
