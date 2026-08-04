// Support Request drop-off funnel — opening the support screen through to a resolved ticket.
//
//   1 Support screen opened   production.driverAppScreenCountEvents, screenName 'supportTicket'
//   2 Ticket raised           production.supportTickets, COUNT(DISTINCT driver_id)
//   3 Ticket resolved         ... whose LATEST status is 'resolved'
//   + Not yet resolved        leak row: latest status is open / inProgress / hold
//
// Every step counts DISTINCT DRIVERS, so there is no unit seam and each retention percentage
// is a true share of the step above.
//
// LATEST STATUS, not any status. production.supportTickets is a per-update snapshot — ~170k
// rows for ~8.4k distinct tickets in a month, i.e. one row per state change per ticket. A
// naive `status = 'resolved'` would count a ticket that merely PASSED THROUGH resolved, and
// summing the raw status counts double-counts every ticket several times over. Each ticket is
// therefore reduced to its most recent row (ROW_NUMBER over updatedAt DESC) before counting.
//
// SCOPE — the supportTicket screen only. Support is also reachable from the Raahi assistant
// chip (~10.4k drivers/month), profile completion (~3.9k) and the membership plans screen
// (~1.3k). Those are entry taps inside OTHER modules with quite different intent, so they are
// counted where they belong and are not the top of this funnel. The consequence is that rank 2
// is NOT a subset of rank 1: ~1.7k of the ~4.5k drivers who raise a ticket in a month never
// opened this screen. Counts still fall monotonically, so the funnel holds.
//
// ⚠ The app is documented as firing `support_query_submitted` when a ticket submits
// successfully, but that event produces ZERO rows in driverAppScreenCountEvents. Rank 2 comes
// from the ticket table instead, which is the better source anyway (it carries status), so
// this gap costs nothing here.
//
// Distinct from the existing `support_tickets` report, which is a category/agent leaderboard
// over the same table rather than a conversion funnel.
const { query, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'support_funnel';

const TICKETS = '`bwi-cabswalle.production.supportTickets`';

const APP_STEP = {
  screens: ['supportTicket'],
  label: 'Support screen opened',
  note: 'entry point — opened the support ticket screen',
};

// Ticket-table steps. `where` is applied to the LATEST row of each ticket.
const TICKET_STEPS = [
  {
    label: 'Ticket raised',
    note: 'a support ticket exists for this driver',
    where: 'TRUE',
  },
  {
    label: 'Ticket resolved',
    note: 'latest status is resolved',
    where: "status = 'resolved'",
  },
];

// Terminal outcome — red callout, not a bar.
const LEAK_STEP = {
  label: 'Not yet resolved',
  note: 'latest status is still open, in progress or on hold',
  where: "status != 'resolved'",
};

function appQuery() {
  return `
    SELECT
      COUNT(DISTINCT IF(d = @reportDate, driverId, NULL))                   AS drivers_prev,
      COUNT(DISTINCT IF(d BETWEEN @wStart AND @reportDate, driverId, NULL)) AS drivers_week,
      COUNT(DISTINCT driverId)                                              AS drivers_month
    FROM (
      SELECT driverId, DATE(createdAt, 'Asia/Kolkata') AS d
      FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
      WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
        AND screenName IN (${APP_STEP.screens.map((n) => `'${n}'`).join(', ')})
    );
  `;
}

// One scalar row carrying every ticket step × window, all as distinct drivers, computed over
// one row per ticket (its latest state).
function ticketQuery() {
  const steps = [...TICKET_STEPS, LEAK_STEP];
  const parts = [];
  steps.forEach(({ where }, i) => {
    parts.push(
      `COUNT(DISTINCT IF(d = @reportDate AND (${where}), driverId, NULL))                   AS s${i}_prev`,
      `COUNT(DISTINCT IF(d BETWEEN @wStart AND @reportDate AND (${where}), driverId, NULL)) AS s${i}_week`,
      `COUNT(DISTINCT IF(d BETWEEN @mStart AND @reportDate AND (${where}), driverId, NULL)) AS s${i}_month`
    );
  });
  return `
    WITH ranked AS (
      SELECT ticketId, driver_id AS driverId, status,
             DATE(createdAt, 'Asia/Kolkata') AS d,
             ROW_NUMBER() OVER (PARTITION BY ticketId ORDER BY updatedAt DESC, createdAt DESC) AS rn
      FROM ${TICKETS}
      WHERE driver_id IS NOT NULL
        AND DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    ),
    x AS ( SELECT * FROM ranked WHERE rn = 1 )
    SELECT ${parts.join(',\n           ')} FROM x;
  `;
}

async function build(reportDate) {
  const params = {
    reportDate,
    wStart: weekStartMonday(reportDate),
    mStart: monthStart(reportDate),
  };

  let app = {};
  try {
    const rows = await query(appQuery(), params);
    if (rows && rows.length) app = rows[0];
  } catch (e) {
    console.error(`  ${REPORT_NAME} — app-step query failed: ${e.message}`);
  }

  let tk = {};
  try {
    const rows = await query(ticketQuery(), params);
    if (rows && rows.length) tk = rows[0];
  } catch (e) {
    console.error(`  ${REPORT_NAME} — ticket-step query failed: ${e.message}`);
  }

  // One continuous ranked list. Every step is emitted even at zero, so the funnel keeps its
  // shape on a quiet day.
  //   priorValue  — position in the funnel, 1..n
  //   unit        — row kind AND unit word: 'drivers' (a bar) or 'leak' (red callout, no bar)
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

  push(APP_STEP, 'drivers', {
    prev: app.drivers_prev, week: app.drivers_week, month: app.drivers_month,
  });

  TICKET_STEPS.forEach((step, i) => {
    push(step, 'drivers', {
      prev: tk[`s${i}_prev`], week: tk[`s${i}_week`], month: tk[`s${i}_month`],
    });
  });

  const li = TICKET_STEPS.length;
  push(LEAK_STEP, 'leak', {
    prev: tk[`s${li}_prev`], week: tk[`s${li}_week`], month: tk[`s${li}_month`],
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
