// Border Tax drop-off funnel — the journey from opening the module to a completed request,
// as ONE continuous funnel (section 'funnel') so the renderer draws a single chart.
//
// Unlike the challan funnel, EVERY row here is counted in the same unit — distinct drivers —
// so there is no unit seam and every retention percentage is a real percentage.
//
// The funnel is a single ordered list of STEPS. Each step declares where it comes from
// (`screens` = production.driverAppScreenCountEvents, or `where` = businessDataset.SuvidhaBorderTax)
// and what kind of row it is:
//
//   kind omitted   a funnel bar — a stage on the happy path
//   kind 'leak'    a FAILURE the driver hit — red callout, no bar, no retention %
//   kind 'exit'    a DIVERSION out of the flow that is not a failure (support, auto request)
//
//   1  bar   Border tax opened            borderTaxNew
//   2  leak  Screen not available         border_tax_screen_not_available
//   3  bar   Membership needed            border_tax_membership_needed        (conditional)
//   4  bar   Add amount in wallet         border_tax_add_amount_in_wallet     (conditional)
//   5  bar   Payment screen reached       parentPaymentStatus
//   6  bar   Pay with Rahi app            border_tax_pay_with_rahi_app
//   7  bar   Waiting for amount           border_tax_waiting_for_amount
//   8  leak  Payment failed               border_tax_payment_failed
//   9  leak  Payment not received         border_tax_payment_not_received
//  10  leak  Payment expired              border_tax_payment_expired
//  11  bar   Screenshots submitted        border_tax_screenshots_submitted
//  12  bar   Request created              SuvidhaBorderTax
//  13  bar   Request completed            ... completedAt IS NOT NULL
//  14  leak  Receipt not available        border_tax_receipt_not_available
//  15  exit  Contacted support            border_tax_contact_support
//  16  exit  Auto request raised          border_tax_auto_request
//
// CONDITIONAL STEPS (ranks 3, 4). The membership gate and the wallet top-up prompt are shown
// only to the drivers who need them — a member with a funded wallet never sees either. They are
// therefore NOT links in the chain: each carries `compareTo: 1` so it reads as a share of module
// opens, and `noDropoff` so the renderer does not invent a drop-off below it. Rank 5 also
// compares back to rank 1 for the same reason — the payment screen is not a share of the wallet
// prompt.
//
// ⚠ THE 12 NEW SCREEN NAMES WENT LIVE 2026-08-11 and had fired ZERO events before that date.
// Every window reaching back past the app rollout under-reports them, and they will read 0 or
// near-0 until the new build is on drivers' phones. Read the shape, not the rate, until then;
// the steps are wired now so the funnel fills in on its own as the events land.
//
// Scope: `borderTaxNew` ONLY. A legacy `borderTax` screen also exists (~1.6k drivers/month) and
// is deliberately excluded — it is a different module with a different flow, so merging the two
// would produce a drop-off percentage nobody can act on. The older `border_tax_*` custom events
// (border_tax_pay_tapped and the UPI/wallet split) are excluded for the same reason: they fire
// from BOTH modules in equal measure, so they are not a clean subset of either. The screens
// added on 2026-08-11 are new-module only, so they do not have that problem.
//
// SuvidhaBorderTax has no status column — only completedAt — and runs ~99% completed, so there
// is no request lifecycle to funnel. The whole drop-off story is in the app steps.
//
// Not a strict subset chain: ~10% of requesters have no 'borderTaxNew' event in the window
// (deep link, or the legacy module). Counts still fall monotonically, so the funnel holds.
//
// SECOND BLOCK — REQUEST LIFECYCLE. Everything above counts DISTINCT DRIVERS moving through app
// screens. Below it the section also carries a request-lifecycle block (section 'lifecycle',
// reports/request-lifecycle.js) counted in REQUESTS from `production.borderTaxRequests` — the
// only place the cancelled / refunded / expired side of the story exists. The two blocks are
// kept separate precisely because their units differ; merging them would turn every retention
// percentage above into a ratio of requests to drivers.
const { query, weekStartMonday, monthStart } = require('./lib');
const { buildLifecycle } = require('./request-lifecycle');

const REPORT_NAME = 'border_tax_funnel';

// The full-lifecycle table. `businessDataset.SuvidhaBorderTax` (REQ_TABLE below) holds only the
// completed requests, so it cannot see a cancellation — see SUVIDHA_LOGIC.md.
const PROD_TABLE = 'borderTaxRequests';

const REQ_TABLE = '`bwi-cabswalle.businessDataset.SuvidhaBorderTax`';

// The whole funnel, in rank order. `screens` steps are counted from the screen-event table;
// `where` steps from the request table. `compareTo` names the rank a step is a share OF
// (default: the bar above it); `noDropoff` suppresses the red drop-off callout for a screen
// only some drivers are ever shown.
const STEPS = [
  {
    screens: ['borderTaxNew'],
    label: 'Border tax opened',
    note: 'entry point — opened the border tax module',
  },
  {
    screens: ['border_tax_screen_not_available'],
    label: 'Border tax screen not available',
    note: 'the module could not open — blocked before the journey started',
    kind: 'leak',
  },
  {
    screens: ['border_tax_membership_needed'],
    label: 'Membership gate shown',
    note: 'shown only to drivers without membership — buy membership or pay a service charge',
    compareTo: 1,
    noDropoff: true,
  },
  {
    screens: ['border_tax_add_amount_in_wallet'],
    label: 'Asked to add wallet money',
    note: 'shown only when the wallet cannot cover the tax — top-up prompt',
    compareTo: 1,
    noDropoff: true,
  },
  {
    screens: ['parentPaymentStatus'],
    label: 'Payment screen reached',
    note: 'reached the payment flow (QR / waiting / receipt all render here)',
    compareTo: 1,
  },
  {
    screens: ['border_tax_pay_with_rahi_app'],
    label: 'Pay-with-Rahi instructions shown',
    note: 'told how to pay the border tax through the Rahi app',
  },
  {
    screens: ['border_tax_waiting_for_amount'],
    label: 'Waiting for the amount',
    note: 'holding while the tax amount comes back',
  },
  {
    screens: ['border_tax_payment_failed'],
    label: 'Payment failed',
    note: 'the border tax payment did not go through',
    kind: 'leak',
  },
  {
    screens: ['border_tax_payment_not_received'],
    label: 'Payment not received',
    note: 'the driver paid but the money never landed',
    kind: 'leak',
  },
  {
    screens: ['border_tax_payment_expired'],
    label: 'Payment window expired',
    note: 'the payment window ran out before it completed',
    kind: 'leak',
  },
  {
    screens: ['border_tax_screenshots_submitted'],
    label: 'Payment screenshots submitted',
    note: 'sent proof of payment — the last thing the driver does',
  },
  {
    where: 'TRUE',
    label: 'Request created',
    note: 'a border tax request exists for this driver',
  },
  {
    where: 'completedAt IS NOT NULL',
    label: 'Request completed',
    note: 'request fulfilled and settled',
  },
  {
    screens: ['border_tax_receipt_not_available'],
    label: 'Receipt not available',
    note: 'the request finished but the driver could not get the receipt',
    kind: 'leak',
  },
  {
    screens: ['border_tax_contact_support'],
    label: 'Contacted support from border tax',
    note: 'left the flow to reach support',
    kind: 'exit',
  },
  {
    screens: ['border_tax_auto_request'],
    label: 'Auto request raised',
    note: 'the flow raised a request automatically on the driver\'s behalf',
    kind: 'exit',
  },
];

const SCREEN_STEPS = STEPS.filter((s) => s.screens);
const REQUEST_STEPS = STEPS.filter((s) => s.where);

// Distinct drivers per screen step per window. COUNT(DISTINCT driverId) is computed per window,
// never summed from daily counts — a driver active on several days must count once. A step
// spanning several event names counts a driver ONCE across all of them.
function appQuery() {
  const spine = SCREEN_STEPS.map((s, i) =>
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

  let appRows = [];
  try {
    appRows = await query(appQuery(), params);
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
  // shape on a quiet day — and, while the new screens roll out, a zero row is itself the finding.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word: 'drivers' (a bar), 'leak' (red failure callout),
  //                 'exit' (amber diversion callout)
  //   insightText — the caption printed under the step label
  // `compare_rank` / `no_dropoff` rows are emitted only where the default (compare with the bar
  // above, and call the gap a drop-off) would be wrong.
  const metrics = [];
  let reqIdx = -1;
  const rows = [];

  STEPS.forEach((step, idx) => {
    const rank = idx + 1;
    let vals;
    if (step.screens) {
      const r = byKey[step.screens.join('|')] || {};
      vals = { prev: r.drivers_prev, week: r.drivers_week, month: r.drivers_month };
    } else {
      const i = (reqIdx += 1);
      vals = {
        prev: req[`s${i}_prev`], week: req[`s${i}_week`], month: req[`s${i}_month`],
      };
    }
    rows.push({ step, rank, vals });
  });

  rows.forEach(({ step, rank, vals }) => {
    const row = (metricKey, value) => metrics.push({
      reportName: REPORT_NAME,
      section: 'funnel',
      metricKey,
      metricLabel: step.label,
      value: Number(value || 0),
      priorValue: rank,
      pctDelta: null,
      unit: step.kind || 'drivers',
      insightText: step.note,
    });
    row('prev_day_drivers', vals.prev);
    row('this_week_drivers', vals.week);
    row('this_month_drivers', vals.month);
    if (step.compareTo) row('compare_rank', step.compareTo);
    if (step.noDropoff) row('no_dropoff', 1);
  });

  metrics.push(...await buildLifecycle(REPORT_NAME, PROD_TABLE, params));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
