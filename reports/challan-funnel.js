// Challan drop-off funnel — the full journey as ONE continuous funnel, app steps then payment
// stages, all in a single ranked list (section 'funnel') so the renderer draws one chart.
//
// The measurement unit changes partway down, and that is stated per step rather than hidden:
//
//   steps 1-2  unit = distinct drivers  (production.driverAppScreenCountEvents)
//   steps 3-6  unit = sub-challans      (businessDataset.SubChallanRequests)
//
// It has to change. A driver can have one challan completed and another refunded, so per driver
// the payment stages overlap (30 completed + 14 leaked > 41 who paid) and "distinct drivers"
// stops being a funnel. A sub-challan has exactly one subStatus, so it is the honest unit there.
// The `bridge` row (drivers who paid) carries the driver-unit count across the seam, which is
// what makes the drivers -> challans transition legible: it is the number the renderer uses for
// that step's retention, so the funnel never divides a challan count by a driver count.
//
// Cutover note: `challanNew` replaced `challanSuvidhaNew` between 2026-07-13 and 2026-07-15,
// and the first sub-challan row is 2026-07-09. Windows reaching before that under-report the
// funnel, because the traffic was still on the old screen / old request table.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'challan_funnel';

const SC = '`bwi-cabswalle.businessDataset.SubChallanRequests`';

// --- App steps (unit: distinct drivers) ---------------------------------------------------
// `screen` is the screenName in production.driverAppScreenCountEvents.
const APP_STEPS = [
  {
    screen: 'challanNew',
    label: 'Challan feature opened',
    note: 'entry point — tapped the challan icon',
  },
  {
    screen: 'challan_new_check_challan_submitted',
    label: 'Vehicle number checked',
    note: 'tapped "Check Challan" with a valid form',
  },
];

// --- Payment stages (unit: sub-challans) --------------------------------------------------
// The lifecycle is strictly sequential:
//   payment initiated -> pending -> processing -> completed | cancelled | expired | refunded
//
// subStatus stores only where a row is NOW, so each stage is counted as REACHED-state: a row
// sitting at `completed` necessarily passed through processing, pending and paymentInitiated,
// and must be counted at every one of those stages. Concretely, reaching processing is
// "everything except what is still queued ahead of it", which is why the `where` clauses are
// written as NOT-IN of the earlier states rather than as an equality on the current one.
//
// This is also why "Pay Now tapped" is the first payment stage rather than a gap: tapping Pay
// Now is what stamps `paymentInitiated`, and a sub-challan row only exists because that
// happened — so every row counts and the stage total is simply COUNT(*). The status value
// `paymentinitiated` is nonetheless matched explicitly in the later clauses, so a row caught
// still sitting at that state is excluded from the stages it has not yet reached.
//
// Observed values are lowercase: completed, refunded, processing, cancelled, pending.
// `paymentinitiated` and `expired` are handled but have not been seen in the data yet.
const PAYMENT_STAGES = [
  {
    key: 'initiated',
    label: 'Pay Now tapped (payment initiated)',
    note: 'every sub-challan row exists because Pay Now was tapped',
    where: 'TRUE',
  },
  {
    key: 'pending',
    label: 'Payment received (pending)',
    note: 'money in from the driver',
    where: "st != 'paymentinitiated'",
  },
  {
    key: 'processing',
    label: 'Processing',
    note: 'picked up for settlement (Cabswale or Challanwala)',
    where: "st NOT IN ('paymentinitiated', 'pending')",
  },
  {
    key: 'completed',
    label: 'Completed',
    note: 'challan paid and settled',
    where: "st = 'completed'",
  },
  {
    key: 'leak',
    label: 'Cancelled / refunded / expired',
    note: 'money returned or the request dropped',
    where: "st IN ('cancelled', 'refunded', 'expired')",
    unit: 'leak',
  },
];

// Carries the driver-unit count across the drivers -> challans seam. Rendered as a caption on
// the "Pay Now tapped" step rather than as its own bar: as a bar it would rise (41 drivers ->
// 125 challans) and read as growth in what is a strictly shrinking funnel.
const BRIDGE_STEP = {
  label: 'Drivers who paid',
  note: 'reached payment — at least one sub-challan created',
  unit: 'bridge',
};

// App steps: distinct drivers AND raw events, over prev day / week-to-date / month-to-date.
// COUNT(DISTINCT driverId) is computed per window, never summed from daily counts — a driver
// active on several days must count once.
const appQuery = `
  WITH steps AS (
    ${APP_STEPS.map((s, i) => `SELECT ${i + 1} AS rank_, '${s.screen}' AS screen_name`).join(' UNION ALL ')}
  ),
  ev AS (
    SELECT screenName, driverId, DATE(createdAt, 'Asia/Kolkata') AS d
    FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
      AND screenName IN (${APP_STEPS.map((s) => `'${s.screen}'`).join(', ')})
  )
  SELECT
    s.rank_,
    s.screen_name,
    COUNTIF(e.d = @reportDate)                                                AS events_prev,
    COUNT(DISTINCT IF(e.d = @reportDate, e.driverId, NULL))                   AS drivers_prev,
    COUNTIF(e.d BETWEEN @wStart AND @reportDate)                              AS events_week,
    COUNT(DISTINCT IF(e.d BETWEEN @wStart AND @reportDate, e.driverId, NULL)) AS drivers_week,
    COUNT(e.d)                                                                AS events_month,
    COUNT(DISTINCT e.driverId)                                                AS drivers_month
  FROM steps s
  LEFT JOIN ev e ON e.screenName = s.screen_name
  GROUP BY s.rank_, s.screen_name
  ORDER BY s.rank_;
`;

// One scalar row carrying every payment stage × window in sub-challans, plus the bridge step's
// distinct-driver count. partnerDetails_id is the driverId (it joins production.drivers.driverId).
function paymentQuery() {
  const parts = [];
  PAYMENT_STAGES.forEach(({ key, where }) => {
    parts.push(
      `COUNTIF(d = @reportDate AND (${where}))                   AS ${key}_prev`,
      `COUNTIF(d BETWEEN @wStart AND @reportDate AND (${where})) AS ${key}_week`,
      `COUNTIF(d BETWEEN @mStart AND @reportDate AND (${where})) AS ${key}_month`
    );
  });
  parts.push(
    'COUNT(DISTINCT IF(d = @reportDate, driverId, NULL))                   AS payers_prev',
    'COUNT(DISTINCT IF(d BETWEEN @wStart AND @reportDate, driverId, NULL)) AS payers_week',
    'COUNT(DISTINCT IF(d BETWEEN @mStart AND @reportDate, driverId, NULL)) AS payers_month'
  );
  return `
    WITH x AS (
      SELECT DATE(createdAt, 'Asia/Kolkata') AS d,
             LOWER(subStatus)                AS st,
             partnerDetails_id               AS driverId
      FROM ${SC}
    )
    SELECT ${parts.join(',\n           ')} FROM x;
  `;
}

async function build(reportDate) {
  const wStart = weekStartMonday(reportDate);
  const mStart = monthStart(reportDate);
  const params = { reportDate, wStart, mStart };

  let appRows = [];
  try {
    appRows = await query(appQuery, params);
  } catch (e) {
    console.error(`  challan_funnel — app-step query failed: ${e.message}`);
  }

  let pay = {};
  try {
    const rows = await query(paymentQuery(), params);
    if (rows && rows.length) pay = rows[0];
  } catch (e) {
    console.error(`  challan_funnel — payment-stage query failed: ${e.message}`);
  }

  const byScreen = {};
  appRows.forEach((r) => { byScreen[r.screen_name] = r; });

  const metrics = [];

  // One continuous ranked list. Every step is emitted even at zero, so the funnel keeps its
  // shape on a quiet day.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word: 'drivers' / 'challans' (bar), 'bridge' (caption
  //                 only, no bar), 'leak' (terminal outcome, red callout)
  //   insightText — the caption printed under the step label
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
    row('prev_day_events', vals.evPrev);
    row('this_week_events', vals.evWeek);
    row('this_month_events', vals.evMonth);
  };

  APP_STEPS.forEach((step) => {
    const r = byScreen[step.screen] || {};
    push(step, 'drivers', {
      prev: r.drivers_prev, week: r.drivers_week, month: r.drivers_month,
      evPrev: r.events_prev, evWeek: r.events_week, evMonth: r.events_month,
    });
  });

  // The seam: drivers who reached payment. Ranked between the app steps and the payment
  // stages so the renderer can find it, but drawn as a caption, not a bar.
  push(BRIDGE_STEP, 'bridge', {
    prev: pay.payers_prev, week: pay.payers_week, month: pay.payers_month,
  });

  PAYMENT_STAGES.forEach((stage) => {
    push(stage, stage.unit || 'challans', {
      prev: pay[`${stage.key}_prev`],
      week: pay[`${stage.key}_week`],
      month: pay[`${stage.key}_month`],
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
