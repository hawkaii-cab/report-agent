// SOS Helper Response funnel — what a NEARBY DRIVER does when an SOS help request reaches
// them: respond → accept → actually call the driver in distress.
//
// SCOPE — the helper side ONLY, and app events only. Two deliberate exclusions:
//
//  1. The VICTIM side is not here. The SOS module's other events (sosAddContacts,
//     sos_emergency_contacts_saved, sos_countdown_cancelled, sos_safe_confirmed) belong to
//     the driver raising the alarm, a different person from the helper. Mixing the two into
//     one funnel would chart a journey nobody takes.
//  2. There is NO "SOS triggered" event anywhere in the app, so the victim side has no
//     denominator even on its own — "countdown cancelled" and "safe confirmed" cannot be
//     expressed as a share of anything.
//
// ⚠ production.sos is NOT used, because it stopped syncing: the table holds 451 rows all-time
// and its last row is May 2026 — nothing for June onward. If that sync is repaired, the real
// end-to-end funnel becomes possible (sos raised → notifiedDriverIdsCount → acceptedDriversCount
// → resolved), and this app-event funnel should be revisited against it.
//
// Every step counts DISTINCT DRIVERS from production.driverAppScreenCountEvents, so there is no
// unit seam and each retention percentage is a true share of the step above.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'sos_funnel';

// Funnel steps, in order. `screens` is matched against
// production.driverAppScreenCountEvents.screenName; a driver spanning several names in one
// step counts ONCE.
const APP_STEPS = [
  {
    screens: ['sos_help_request_accepted', 'sos_help_request_dismissed'],
    label: 'Help request answered',
    note: 'an SOS request reached this driver and they acted on it either way',
  },
  {
    screens: ['sos_help_request_accepted'],
    label: 'Accepted the request',
    note: 'agreed to help the driver in distress',
  },
  {
    screens: ['sos_call_driver_tapped'],
    label: 'Called the driver',
    note: 'tapped call on the accepted-help screen — help actually made contact',
  },
];

// Terminal outcome — red callout, not a bar. Covers both ways a helper drops out: refusing up
// front, and backing out after accepting.
const LEAK_STEP = {
  screens: ['sos_help_request_dismissed', 'sos_unable_to_help_tapped'],
  label: 'Dismissed or unable to help',
  note: 'declined the request, or backed out after accepting it',
};

// Distinct drivers per step per window. COUNT(DISTINCT driverId) is computed per window, never
// summed from daily counts — a driver who answered requests on several days counts once.
function appQuery(steps) {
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

  const allSteps = [...APP_STEPS, LEAK_STEP];
  let rows = [];
  try {
    rows = await query(appQuery(allSteps), params);
  } catch (e) {
    console.error(`  ${REPORT_NAME} — funnel query failed: ${e.message}`);
  }
  const byKey = {};
  rows.forEach((r) => { byKey[r.step_key] = r; });

  // One continuous ranked list. Every step is emitted even at zero, so the funnel keeps its
  // shape on a quiet day.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word: 'drivers' (a bar) or 'leak' (red callout, no bar)
  //   insightText — the caption printed under the step label
  const metrics = [];
  let rank = 0;
  const push = (step, unit) => {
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
      unit,
      insightText: step.note,
    });
    row('prev_day_drivers', v.drivers_prev);
    row('this_week_drivers', v.drivers_week);
    row('this_month_drivers', v.drivers_month);
  };

  APP_STEPS.forEach((step) => push(step, 'drivers'));
  push(LEAK_STEP, 'leak');

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
