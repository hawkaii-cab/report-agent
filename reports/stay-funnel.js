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
// The module has TWO different journeys — a driver looking for a room (calls an owner) and an
// owner listing one (submits a listing, then pays). Rank 2 unions them into "did anything at
// all", which keeps the funnel monotonic and honest; ranks 3-4 then follow the listing/supply
// side only, because that is the side with a payment step.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'stay_funnel';

// Funnel steps, in order. `screens` is matched against
// production.driverAppScreenCountEvents.screenName; a driver spanning several names in one
// step counts ONCE.
const APP_STEPS = [
  {
    screens: ['homeStays'],
    label: 'Cabswale Stay opened',
    note: 'entry point — opened the home stays module',
  },
  {
    screens: ['home_stays_owner_called', 'home_stays_listing_submitted', 'home_stays_listing_updated'],
    label: 'Called an owner or listed a room',
    note: 'took any action — both sides of the marketplace, deduplicated',
  },
  {
    screens: ['home_stays_listing_submitted', 'home_stays_listing_updated'],
    label: 'Room listing submitted',
    note: 'supply side — listed a room or updated an existing listing',
  },
  {
    screens: ['home_stays_wallet_payment_tapped', 'home_stays_upi_payment_tapped'],
    label: 'Payment method tapped',
    note: 'chose wallet or UPI for the listing — intent to pay, not payment success',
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
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
