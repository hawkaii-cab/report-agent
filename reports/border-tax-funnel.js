// Border Tax drop-off funnel — the journey from opening the module to a completed request,
// as ONE continuous funnel (section 'funnel') so the renderer draws a single chart.
//
// The app steps are all counted in distinct DRIVERS; the request tail appended after them is
// counted in REQUESTS. That one unit seam is stated where it happens (the renderer prints
// "unit changes to requests" and suppresses drop-off callouts across it) — the same crossing the
// challan funnel has always made from drivers to challans.
//
// The funnel is a single ordered list of STEPS, all sourced from
// production.driverAppScreenCountEvents. Each declares what kind of row it is:
//
//   kind omitted   a funnel bar — a stage on the happy path
//   kind 'leak'    a FAILURE the driver hit — red callout, no bar, no retention %
//   kind 'exit'    a DIVERSION out of the flow that is not a failure (support, auto request)
//
// Stage order corrected 2026-08-13 to the flow the app actually runs: the Rahi instructions are
// shown immediately after the module opens; the membership gate and the wallet top-up prompt are
// MODALS raised when the driver taps pay; the payment screen is reached once every formality is
// done; and the screenshot request is a VERIFICATION step after "waiting for the amount", used
// when the payment cannot be confirmed — not the last thing the driver does.
//
//   1  bar   Border tax opened            borderTaxNew
//   2  leak  Screen not available         border_tax_screen_not_available
//   3  bar   Pay with Rahi app            border_tax_pay_with_rahi_app
//   4  bar   Membership needed            border_tax_membership_needed        (conditional modal)
//   5  bar   Add amount in wallet         border_tax_add_amount_in_wallet     (conditional modal)
//   6  bar   Payment screen reached       parentPaymentStatus
//   7  bar   Waiting for amount           border_tax_waiting_for_amount
//   8  bar   Screenshots submitted        border_tax_screenshots_submitted
//   9  leak  Payment failed               border_tax_payment_failed
//  10  leak  Payment not received         border_tax_payment_not_received
//  11  leak  Payment expired              border_tax_payment_expired
//  12  leak  Receipt not available        border_tax_receipt_not_available
//  13  exit  Contacted support            border_tax_contact_support
//  14  exit  Auto request raised          border_tax_auto_request
//  15+ REQUEST LIFECYCLE, in requests — see reports/request-lifecycle.js
//
// CONDITIONAL STEPS (ranks 4, 5). The membership gate and the wallet top-up prompt are modals
// raised only for the drivers who need them — a member with a funded wallet never sees either.
// They are therefore NOT links in the chain: each carries `compareTo: 1` so it reads as a share
// of module opens, and `noDropoff` so the renderer does not invent a drop-off below it. Rank 6
// carries it for the same reason — the payment screen is not a share of the wallet prompt.
//
// ⚠ THEY COMPARE TO RANK 1, NOT RANK 3, DELIBERATELY. In the real flow the modals are raised from
// the pay tap on the Rahi screen, so rank 3 is the honest parent — but that screen only went live
// 2026-08-11 and read 25 drivers MTD on 2026-08-12 against 2,466 who reached the payment screen.
// Dividing by it prints 304% for the membership gate and 9,864% for the payment screen. Module
// opens is the stable denominator until the new build has actually rolled out; revisit once rank
// 3 is in the same order of magnitude as rank 6.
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
// Not a strict subset chain: ~10% of requesters have no 'borderTaxNew' event in the window
// (deep link, or the legacy module). Counts still fall monotonically, so the funnel holds.
//
// REQUEST TAIL. The steps above count DISTINCT DRIVERS through app screens; the funnel then
// continues in REQUESTS from `production.borderTaxRequests` (reports/request-lifecycle.js) as one
// continuous journey, so the whole end-to-end process — opened, paid, raised, completed, expired,
// pending — reads on a single page.
//
// ⚠ `businessDataset.SuvidhaBorderTax` IS NO LONGER READ. It holds only the COMPLETED requests,
// so its old "Request created" step (1,699) was really "distinct drivers who already had a
// completed request" — reconciled 2026-08-13: its 2,614 rows / 1,699 drivers MTD are EXACTLY
// production's completed count and completing drivers. It could never show a cancellation.
const { query, weekStartMonday, monthStart } = require('./lib');
const { buildLifecycle } = require('./request-lifecycle');

const REPORT_NAME = 'border_tax_funnel';

const PROD_TABLE = 'borderTaxRequests';

// The app half of the funnel, in rank order, counted from production.driverAppScreenCountEvents.
// `compareTo` names the rank a step is a share OF (default: the bar above it); `noDropoff`
// suppresses the red drop-off callout for a modal only some drivers are ever shown.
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
    screens: ['border_tax_pay_with_rahi_app'],
    label: 'Pay-with-Rahi instructions shown',
    note: 'told how to pay the border tax through the Rahi app — shown right after opening',
  },
  {
    screens: ['border_tax_membership_needed'],
    label: 'Membership gate shown',
    note: 'modal on tapping pay — file border tax free daily with a membership, or pay a charge',
    compareTo: 1,
    noDropoff: true,
  },
  {
    screens: ['border_tax_add_amount_in_wallet'],
    label: 'Asked to add wallet money',
    note: 'shown only when the wallet cannot cover the tax — insufficient-balance top-up prompt',
    compareTo: 1,
    noDropoff: true,
  },
  {
    screens: ['parentPaymentStatus'],
    label: 'Payment screen reached',
    note: 'every formality done and about to pay (QR / waiting / receipt all render here)',
    compareTo: 1,
  },
  {
    screens: ['border_tax_waiting_for_amount'],
    label: 'Waiting for the amount',
    note: 'holding while the tax amount comes back',
  },
  {
    screens: ['border_tax_screenshots_submitted'],
    label: 'Payment screenshots submitted',
    note: 'asked for proof when the payment cannot be confirmed — a verification step',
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

// Every step is a screen step now — the two businessDataset request steps were replaced on
// 2026-08-13 by the production request tail appended in build().
const SCREEN_STEPS = STEPS;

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
  const rows = STEPS.map((step, idx) => {
    const r = byKey[step.screens.join('|')] || {};
    return {
      step,
      rank: idx + 1,
      vals: { prev: r.drivers_prev, week: r.drivers_week, month: r.drivers_month },
    };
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

  // The request tail, continuing the same funnel's rank order in REQUESTS.
  metrics.push(...await buildLifecycle(REPORT_NAME, PROD_TABLE, params, STEPS.length, 'borderTax'));

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
