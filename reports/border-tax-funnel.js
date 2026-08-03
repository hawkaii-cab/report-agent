// Border Tax drop-off funnel — the journey from opening the module to a completed request,
// as ONE continuous funnel (section 'funnel') so the renderer draws a single chart.
//
// Unlike the challan funnel, EVERY step here is counted in the same unit — distinct drivers —
// so there is no unit seam and every retention percentage is a real percentage:
//
//   1 Border tax opened        production.driverAppScreenCountEvents, screenName 'borderTaxNew'
//   2 Payment screen reached   ... screenName 'parentPaymentStatus'
//   3 Request created          businessDataset.SuvidhaBorderTax, COUNT(DISTINCT driverId)
//   4 Request completed        ... AND completedAt IS NOT NULL
//
// Scope: `borderTaxNew` ONLY. A legacy `borderTax` screen also exists (~1.6k drivers/month) and
// is deliberately excluded — it is a different module with a different flow, so merging the two
// would produce a drop-off percentage nobody can act on. The `border_tax_*` custom events
// (border_tax_pay_tapped and the UPI/wallet split) are excluded for the same reason: they fire
// from BOTH modules in equal measure, so they are not a clean subset of either.
//
// SuvidhaBorderTax has no status column — only completedAt — and runs ~99% completed, so there
// is no payment lifecycle to funnel. The whole drop-off story is in the app steps.
//
// Not a strict subset chain: ~10% of requesters have no 'borderTaxNew' event in the window
// (deep link, or the legacy module). Counts still fall monotonically, so the funnel holds.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'border_tax_funnel';

// Screen-view steps, in funnel order. `screens` is matched against
// production.driverAppScreenCountEvents.screenName.
const APP_STEPS = [
  {
    screens: ['borderTaxNew'],
    label: 'Border tax opened',
    note: 'entry point — opened the border tax module',
  },
  {
    screens: ['parentPaymentStatus'],
    label: 'Payment screen reached',
    note: 'reached the payment flow (QR / waiting / receipt all render here)',
  },
];

// Request-table steps, in funnel order. `where` is applied on top of the window filter.
const REQUEST_STEPS = [
  {
    label: 'Request created',
    note: 'a border tax request exists for this driver',
    where: 'TRUE',
  },
  {
    label: 'Request completed',
    note: 'request fulfilled and settled',
    where: 'completedAt IS NOT NULL',
  },
];

const REQ_TABLE = '`bwi-cabswalle.businessDataset.SuvidhaBorderTax`';

// Distinct drivers per screen step per window. COUNT(DISTINCT driverId) is computed per window,
// never summed from daily counts — a driver active on several days must count once.
function appQuery() {
  const steps = APP_STEPS.map((s, i) =>
    `SELECT ${i + 1} AS rank_, '${s.screens.join('|')}' AS step_key, ` +
    `[${s.screens.map((n) => `'${n}'`).join(', ')}] AS names`).join(' UNION ALL ');
  return `
    WITH steps AS ( ${steps} ),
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
  // shape on a quiet day.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word; 'drivers' throughout (no unit seam here)
  //   insightText — the caption printed under the step label
  const metrics = [];
  let rank = 0;
  const push = (step, vals) => {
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
      unit: 'drivers',
      insightText: step.note,
    });
    row('prev_day_drivers', vals.prev);
    row('this_week_drivers', vals.week);
    row('this_month_drivers', vals.month);
  };

  APP_STEPS.forEach((step) => {
    const r = byKey[step.screens.join('|')] || {};
    push(step, { prev: r.drivers_prev, week: r.drivers_week, month: r.drivers_month });
  });

  REQUEST_STEPS.forEach((step, i) => {
    push(step, {
      prev: req[`s${i}_prev`], week: req[`s${i}_week`], month: req[`s${i}_month`],
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
