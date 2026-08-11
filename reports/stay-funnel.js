// Cabswale Stay drop-off funnel — opening the home-stays module through to paying for a room
// listing. Every step is COUNT(DISTINCT driverId) from production.driverAppScreenCountEvents;
// no other source is used (there is no home-stays table in BigQuery).
//
// ⚠⚠ THE CONVERSION EVENTS BARELY FIRE. This section is currently a measurement report, not a
// behaviour report. All-time (since 2026-03-17):
//
//     homeStays                          12,016 drivers
//     home_stays_listing_submitted           14
//     home_stays_owner_called                12
//     home_stays_wallet_payment_tapped        1   (a single driver, on 2026-04-29)
//     home_stays_listing_updated              0   ← never fired, not in the table at all
//     home_stays_upi_payment_tapped           0   ← never fired, not in the table at all
//
// A ~12k-driver module producing 25 lifetime action events is not a 0.2% conversion rate — it
// is missing instrumentation. Read the shape, not the rate, until the app fires these reliably.
// The two never-seen names are still listed in the steps below, so the funnel starts working on
// its own the day they begin landing.
//
// The module has TWO different journeys — a driver looking for a room (DEMAND: browses, books)
// and an owner listing one (SUPPLY: submits a listing, then pays). The funnel walks the demand
// side first (ranks 2-5, the new `cabswale_stay_*` events) and then the supply side (ranks 6-10,
// the old `home_stays_*` events). Rank 6 unions both sides into "did anything at all", which is
// what keeps the funnel monotonic; ranks 7-10 then follow the listing/supply side only, because
// that is the side with a payment step.
//
// ⚠ THE FIVE `cabswale_stay_*` SCREENS WENT LIVE 2026-08-11 and had fired ZERO events before
// that date. They are the module's real booking funnel — entry, details, map, book, confirm —
// and they read 0 until the new build reaches drivers. Entry (rank 1) is the UNION of the old
// `homeStays` screen and the new `cabswale_stay_home`, so the top of the funnel stays continuous
// across the instrumentation change instead of collapsing to zero and then jumping back.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'stay_funnel';

// Funnel steps, in order. `screens` is matched against
// production.driverAppScreenCountEvents.screenName; a driver spanning several names in one
// step counts ONCE.
// `compareTo` names the rank a step is a share OF (default: the step above). Wallet and UPI are
// two SIBLING outcomes of "payment method tapped", not stages after it, so both are measured
// against that total instead of one being divided by the other. Viewing on a map is likewise a
// sibling of tapping Book Now — both come off the details screen — and it is optional, so it
// also carries `noDropoff`: skipping the map is not a loss.
const APP_STEPS = [
  {
    screens: ['homeStays', 'cabswale_stay_home'],
    label: 'Cabswale Stay opened',
    note: 'entry point — opened the stays module from home',
  },
  {
    screens: ['cabswale_stay_view_details'],
    label: 'Stay details viewed',
    note: 'demand side — tapped View to see where the stay actually is',
  },
  {
    screens: ['cabswale_stay_view_on_map'],
    label: 'Viewed the stay on a map',
    note: 'optional side action off the details screen — not a stage everyone passes',
    compareTo: 2,
    noDropoff: true,
  },
  {
    screens: ['cabswale_stay_book_now'],
    label: 'Book Now tapped',
    note: 'intent to book — a share of the drivers who opened the details',
    compareTo: 2,
  },
  {
    screens: ['cabswale_stay_confirm_window'],
    label: 'Booking confirmed',
    note: 'reached the booking confirmation window',
  },
  {
    screens: ['home_stays_owner_called', 'home_stays_listing_submitted', 'home_stays_listing_updated'],
    label: 'Called an owner or listed a room',
    note: 'took any action — both sides of the marketplace, deduplicated',
    compareTo: 1,
  },
  {
    screens: ['home_stays_listing_submitted', 'home_stays_listing_updated'],
    label: 'Room listing submitted',
    note: 'supply side — listed a room or updated an existing listing',
  },
  {
    screens: ['home_stays_wallet_payment_tapped', 'home_stays_upi_payment_tapped'],
    label: 'Payment method tapped (total)',
    note: 'chose either method — intent to pay, not payment success',
  },
  {
    screens: ['home_stays_wallet_payment_tapped'],
    label: 'Paid via wallet',
    note: 'chose wallet as the payment method for the listing',
    compareTo: 8,
  },
  {
    screens: ['home_stays_upi_payment_tapped'],
    label: 'Paid via UPI',
    note: 'chose UPI as the payment method for the listing',
    compareTo: 8,
  },
];

// Distinct drivers per step per window. COUNT(DISTINCT driverId) is computed per window, never
// summed from daily counts — a driver active on several days counts once.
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

  let rows = [];
  try {
    rows = await query(appQuery(APP_STEPS), params);
  } catch (e) {
    console.error(`  ${REPORT_NAME} — funnel query failed: ${e.message}`);
  }
  const byKey = {};
  rows.forEach((r) => { byKey[r.step_key] = r; });

  // One continuous ranked list. Every step is emitted even at zero, so the funnel keeps its
  // shape on a quiet day — which here is the point: a zero step is the finding.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word; 'drivers' throughout (no unit seam here)
  //   insightText — the caption printed under the step label
  // A `compare_rank` row is emitted only for steps whose denominator is not the step above, and
  // a `no_dropoff` row only where calling the gap below a step a drop-off would be wrong.
  const metrics = [];
  let rank = 0;
  APP_STEPS.forEach((step) => {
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
      unit: 'drivers',
      insightText: step.note,
    });
    row('prev_day_drivers', v.drivers_prev);
    row('this_week_drivers', v.drivers_week);
    row('this_month_drivers', v.drivers_month);
    if (step.compareTo) row('compare_rank', step.compareTo);
    if (step.noDropoff) row('no_dropoff', 1);
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
