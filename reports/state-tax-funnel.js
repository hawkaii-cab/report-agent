// State Tax drop-off funnel — the journey from opening the module to a completed request,
// as ONE continuous funnel (section 'funnel') so the renderer draws a single chart.
//
// Every step is counted in the same unit — distinct drivers — so there is no unit seam and
// every retention percentage is a real percentage:
//
//   1 State tax opened          production.driverAppScreenCountEvents, screenName 'stateTax'
//   2 Payment method tapped     ... 'state_tax_upi_payment_tapped' OR 'state_tax_wallet_payment_tapped'
//   3 Request created           businessDataset.SuvidhaStateTax, COUNT(DISTINCT driverId)
//   4 Request completed         ... AND completedAt IS NOT NULL
//   + Cancelled / refunded      leak row: 'state_tax_cancel_confirmed' OR 'state_tax_refund_confirmed'
//   + Tapped Rahi Support       exit row: 'state_tax_rahi_support'
//   + Support request generated exit row: 'state_tax_support_request_generated'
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
// SuvidhaStateTax has no status column — only completedAt — and runs 100% completed, so there
// is no payment lifecycle to funnel. The whole drop-off story is in the app steps.
//
// SECOND BLOCK — REQUEST LIFECYCLE. Everything above counts DISTINCT DRIVERS moving through app
// screens. Below it the section also carries a request-lifecycle block (section 'lifecycle',
// reports/request-lifecycle.js) counted in REQUESTS from `production.stateTaxRequests` — the
// only place the cancelled / refunded / expired side of the story exists, and for state tax it
// is most of the story: businessDataset saw 148 requests over the 30 days to 2026-08-13 against
// 2,622 in production. The two blocks are kept separate because their units differ.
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

// Request-table steps, in funnel order. `where` is applied on top of the window filter.
const REQUEST_STEPS = [
  {
    label: 'Request created',
    note: 'a state tax request exists for this driver',
    where: 'TRUE',
  },
  {
    label: 'Request completed',
    note: 'request fulfilled and settled',
    where: 'completedAt IS NOT NULL',
  },
];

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

const REQ_TABLE = '`bwi-cabswalle.businessDataset.SuvidhaStateTax`';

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

// One scalar row carrying every request step × window, all as distinct drivers.
function requestQuery() {
  const parts = [];
  REQUEST_STEPS.forEach(({ where }, i) => {
    parts.push(
      `COUNT(DISTINCT IF(d = @reportDate AND (${where}), driverId, NULL))                   AS s${i}_prev`,
      `COUNT(DISTINCT IF(d BETWEEN @wStart AND @reportDate AND (${where}), driverId, NULL)) AS s${i}_week`,
      `COUNT(DISTINCT IF(d BETWEEN @mStart AND @reportDate AND (${where}), driverId, NULL)) AS s${i}_month`
    );
  });
  return `
    WITH x AS (
      SELECT DATE(createdAt, 'Asia/Kolkata') AS d, driverId, completedAt
      FROM ${REQ_TABLE}
      WHERE driverId IS NOT NULL
    )
    SELECT ${parts.join(',\n           ')} FROM x;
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

  let req = {};
  try {
    const rows = await query(requestQuery(), params);
    if (rows && rows.length) req = rows[0];
  } catch (e) {
    console.error(`  ${REPORT_NAME} — request-step query failed: ${e.message}`);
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

  REQUEST_STEPS.forEach((step, i) => {
    push(step, 'drivers', {
      prev: req[`s${i}_prev`], week: req[`s${i}_week`], month: req[`s${i}_month`],
    });
  });

  TAIL_STEPS.forEach((step) => push(step, step.kind, screenVals(step)));

  metrics.push(...await buildLifecycle(REPORT_NAME, PROD_TABLE, params));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
