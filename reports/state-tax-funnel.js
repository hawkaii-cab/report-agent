// State Tax drop-off funnel — the journey from opening the module to a completed request,
// as ONE continuous funnel (section 'funnel') so the renderer draws a single chart.
//
// The app steps are counted in distinct DRIVERS; the request tail appended after them is counted
// in REQUESTS. That one unit seam is stated where it happens by the renderer.
//
//   1 State tax opened          production.driverAppScreenCountEvents, screenName 'stateTax'
//   2 Payment method tapped     ... 'state_tax_upi_payment_tapped' OR 'state_tax_wallet_payment_tapped'
//   + Cancelled / refunded      leak row: 'state_tax_cancel_confirmed' OR 'state_tax_refund_confirmed'
//   + Tapped Rahi Support       exit row: 'state_tax_rahi_support'
//   + Support request generated exit row: 'state_tax_support_request_generated'
//   then REQUEST LIFECYCLE, in requests — see reports/request-lifecycle.js
//
// Step 2 merges the UPI and wallet taps because they are the same decision point — the app
// fires one or the other at the same call site. The split is reported in the caption.
//
// SCOPE — the pay flow only. `SuvidhaStateTaxCheck` (the State Tax Check service, ~800
// drivers/month) is deliberately EXCLUDED: it is a separate paid service, not a stage of this
// one. Check and pay share only ~40 drivers a month, so slotting it in as a step would imply a
// progression that does not exist.
//
// GAP — the funnel has no "intent to pay" step. The app is documented as firing
// `state_tax_request_submitted` when the submit bottom sheet is confirmed (the step immediately
// before payment method), but that event produces ZERO rows in
// production.driverAppScreenCountEvents, so it cannot be charted. Steps 2 and 3 therefore sit
// either side of an unmeasured gap. If that event starts landing, add it between them.
//
// ⚠ `businessDataset.SuvidhaStateTax` IS NO LONGER READ. It holds only the COMPLETED requests —
// it has no status column at all — so its old "Request created" / "Request completed" steps were
// two views of the same completed set and ran 100% by construction. For state tax the omission
// was almost the whole service: businessDataset saw 148 requests over the 30 days to 2026-08-13
// against 2,622 in production, i.e. 5.6%. The funnel now continues into
// `production.stateTaxRequests` instead (reports/request-lifecycle.js).
const { query, weekStartMonday, monthStart } = require('./lib');
const { buildLifecycle } = require('./request-lifecycle');

const REPORT_NAME = 'state_tax_funnel';

// The full-lifecycle table; `businessDataset.SuvidhaStateTax` holds only completed requests.
const PROD_TABLE = 'stateTaxRequests';

// Screen/event steps, in funnel order. `screens` is matched against
// production.driverAppScreenCountEvents.screenName (custom events land in the same table).
const APP_STEPS = [
  {
    screens: ['stateTax'],
    label: 'State tax opened',
    note: 'entry point — opened the state tax module',
  },
  {
    screens: ['state_tax_upi_payment_tapped', 'state_tax_wallet_payment_tapped'],
    label: 'Payment method tapped',
    note: 'chose UPI or wallet — intent to pay, not payment success',
  },
];

// The two businessDataset request steps that used to sit here were removed on 2026-08-13 — see
// the ⚠ note at the top. Their replacement is the production request tail appended in build().

// Rows that are NOT stages of the journey, drawn as callouts under the funnel rather than bars.
//   'leak' — a red failure row
//   'exit' — an amber diversion out of the flow
// Support can be reached from anywhere in the flow, so the two support rows are not slotted
// between stages; they hang at the bottom with the cancel/refund leak.
//
// ⚠ state_tax_rahi_support and state_tax_support_request_generated went live 2026-08-11 and had
// fired ZERO events before that date — they read 0 until the new build reaches drivers.
const TAIL_STEPS = [
  {
    screens: ['state_tax_cancel_confirmed', 'state_tax_refund_confirmed'],
    label: 'Cancelled / refunded',
    note: 'confirmed a cancel or refund dialog in the app',
    kind: 'leak',
  },
  {
    screens: ['state_tax_rahi_support'],
    label: 'Tapped Rahi Support',
    note: 'left the flow to reach Rahi support',
    kind: 'exit',
  },
  {
    screens: ['state_tax_support_request_generated'],
    label: 'Support request generated',
    note: 'a support ticket was raised out of the state tax flow',
    kind: 'exit',
  },
];



// Distinct drivers per screen step per window. COUNT(DISTINCT driverId) is computed per window,
// never summed from daily counts — a driver active on several days must count once. A step
// spanning several event names counts a driver ONCE across all of them.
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

  // App steps and the tail callouts come from the same table, so they are fetched together.
  const allScreenSteps = [...APP_STEPS, ...TAIL_STEPS];
  let appRows = [];
  try {
    appRows = await query(appQuery(allScreenSteps), params);
  } catch (e) {
    console.error(`  ${REPORT_NAME} — app-step query failed: ${e.message}`);
  }

  const byKey = {};
  appRows.forEach((r) => { byKey[r.step_key] = r; });

  // One continuous ranked list. Every step is emitted even at zero, so the funnel keeps its
  // shape on a quiet day.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word: 'drivers' (a bar), 'leak' (red failure callout) or
  //                 'exit' (amber diversion callout)
  //   insightText — the caption printed under the step label
  const metrics = [];
  let rank = 0;
  const push = (step, unit, vals) => {
    rank += 1;
    const r = rank;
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
    row('prev_day_drivers', vals.prev);
    row('this_week_drivers', vals.week);
    row('this_month_drivers', vals.month);
  };

  const screenVals = (step) => {
    const r = byKey[step.screens.join('|')] || {};
    return { prev: r.drivers_prev, week: r.drivers_week, month: r.drivers_month };
  };

  APP_STEPS.forEach((step) => push(step, 'drivers', screenVals(step)));
  TAIL_STEPS.forEach((step) => push(step, step.kind, screenVals(step)));

  // The request tail, continuing the same funnel's rank order in REQUESTS. `rank` has already
  // advanced past every screen step, so it is the offset the lifecycle stages continue from.
  metrics.push(...await buildLifecycle(REPORT_NAME, PROD_TABLE, params, rank, 'stateTax'));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
