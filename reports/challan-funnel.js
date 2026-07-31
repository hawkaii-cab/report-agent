// Challan drop-off funnel — the in-app journey of the NEW challan screen, measured purely
// from screen-count events. One row per (step × window × unit).
//
// Only the app-side steps are covered here. The payment steps (payment initiated -> pending
// -> processing -> completed/cancelled) live in businessDataset.SubChallanRequests and are a
// separate, later addition: that table's earliest state is `pending`, and the new flow's
// parent request collection — the one carrying `paymentInitiated` — is not in BigQuery yet.
// The old flow's parent (production.challanRequests, status='paymentInitiated') stopped
// receiving rows on 2026-07-17 when the app cut over to this screen, so it cannot fill the gap.
//
// Cutover note: `challanNew` replaced `challanSuvidhaNew` between 2026-07-13 and 2026-07-15.
// Windows that reach before that date under-report the funnel, because the traffic was still
// on the old screen. The month window is the widest one shown for exactly that reason.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'challan_funnel';

// Funnel steps, in order. `screen` is the screenName in production.driverAppScreenCountEvents;
// `note` is the caption printed under the step label in the PDF.
const STEPS = [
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

// Distinct drivers AND raw events per step, over three windows: previous day, week-to-date
// (Mon -> reportDate) and month-to-date (1st -> reportDate) — the same windows app_usage and
// feature_time use, so the three product-analytics sections read on one calendar.
//
// COUNT(DISTINCT driverId) is deliberately computed per window here rather than summed from a
// daily view: a driver active on several days must count once in the week/month figure, and
// distinct counts do not add up across days.
const q = `
  WITH steps AS (
    ${STEPS.map((s, i) => `SELECT ${i + 1} AS rank_, '${s.screen}' AS screen_name`).join(' UNION ALL ')}
  ),
  ev AS (
    SELECT screenName, driverId, DATE(createdAt, 'Asia/Kolkata') AS d
    FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
    WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
      AND screenName IN (${STEPS.map((s) => `'${s.screen}'`).join(', ')})
  )
  SELECT
    s.rank_,
    s.screen_name,
    COUNTIF(e.d = @reportDate)                                                  AS events_prev,
    COUNT(DISTINCT IF(e.d = @reportDate, e.driverId, NULL))                     AS drivers_prev,
    COUNTIF(e.d BETWEEN @wStart AND @reportDate)                                AS events_week,
    COUNT(DISTINCT IF(e.d BETWEEN @wStart AND @reportDate, e.driverId, NULL))   AS drivers_week,
    COUNT(e.d)                                                                  AS events_month,
    COUNT(DISTINCT e.driverId)                                                  AS drivers_month
  FROM steps s
  LEFT JOIN ev e ON e.screenName = s.screen_name
  GROUP BY s.rank_, s.screen_name
  ORDER BY s.rank_;
`;

async function build(reportDate) {
  const wStart = weekStartMonday(reportDate);
  const mStart = monthStart(reportDate);

  let rows = [];
  try {
    rows = await query(q, { reportDate, wStart, mStart });
  } catch (e) {
    console.error(`  challan_funnel — query failed: ${e.message}`);
  }

  const byScreen = {};
  rows.forEach((r) => { byScreen[r.screen_name] = r; });

  const metrics = [];

  // Every step is emitted even at zero, so the funnel keeps its shape on a quiet day.
  // priorValue carries the step's display rank (same convention as app_usage / challan_analytics);
  // insightText carries the step's caption, so the copy lives with the definition, not the renderer.
  STEPS.forEach((step, i) => {
    const r = byScreen[step.screen] || {};
    const push = (metricKey, value) => metrics.push({
      reportName: REPORT_NAME,
      section: 'funnel',
      metricKey,
      metricLabel: step.label,
      value: Number(value || 0),
      priorValue: i + 1,
      pctDelta: null,
      unit: 'count',
      insightText: step.note,
    });

    push('prev_day_drivers', r.drivers_prev);
    push('this_week_drivers', r.drivers_week);
    push('this_month_drivers', r.drivers_month);
    push('prev_day_events', r.events_prev);
    push('this_week_events', r.events_week);
    push('this_month_events', r.events_month);
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
