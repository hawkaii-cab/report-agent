// Request lifecycle from the PRODUCTION request tables — the failure side of Suvidha that
// businessDataset.Suvidha* structurally cannot see.
//
// WHY THIS EXISTS. `businessDataset.Suvidha*` carries only the COMPLETED requests (verified
// 2026-08-12, see SUVIDHA_LOGIC.md). Any completion rate computed from it is completed ÷
// completed ≈ 100% by construction. The whole lifecycle — completed / cancelled / refunded /
// expired / pending / paymentInitiated — lives only in `production.<service>Requests`, and the
// gap is enormous: over the 30 days to 2026-08-13 border tax read 6,690 requests in
// businessDataset against 12,200 in production (55%), state tax 148 against 2,622 (5.6%).
//
// The four stages, and why they are these four:
//
//   Requests created            every request actually raised, all outcomes
//   Completed                   the service was delivered — the only state that earns revenue
//   Cancelled + refunded        ONE stage, because they are one outcome under two labels
//   Still in flight / abandoned everything that reached neither terminal state
//
// The three lower stages PARTITION the top one — a request is in exactly one of them — so
// `created = completed + failed + inflight` always reconciles. That is deliberate: it means a
// reader can never be left wondering where the missing requests went.
//
// WHY CANCELLED AND REFUNDED ARE ONE STAGE. A cancelled request is refunded automatically, so
// the two statuses are two faces of the same event. The data agrees and shows why splitting
// them misleads: over the 30 days to 2026-08-13, border tax's `refunded` rows carry the
// cancellation evidence (2,608 of 3,239 have `cancelledDetailsCancelledAt`, 2,263 have a
// reason) while the `cancelled` rows are all but empty of it (92 timestamps, 6 reasons).
// Neither status alone tells the story; together they are the failure count. Both sub-counts
// are still emitted (unit 'sub') so the split stays visible under the combined total.
//
// STATUS IS NORMALISED before matching. production carries whitespace and spelling variants of
// the same state — challan alone has 'amountAdded', 'amountAdded ' (trailing space) and
// 'amountAddedByAgent'. Matching raw status silently splits a bucket in two, so every
// comparison here runs on LOWER(TRIM(status)).
//
// DEDUP IS MANDATORY. `production.<service>Requests` is the curated one-row-per-request table
// but is not perfectly unique (border tax: 28,838 rows / 28,837 docIds over 90 days), so every
// count takes the newest row per docId. The sibling `*Raw` tables are append-only change logs
// at ~3 rows per request and must never be counted — they treble everything.
//
// ⚠ THE PREV-DAY WINDOW IS IMMATURE. Stages bucket by request CREATION day, so a request
// created yesterday and completed today still counts as in-flight for yesterday. The prev-day
// completion rate therefore always understates and the month-to-date column is the one to
// read. The renderer draws its bars from the month window for exactly this reason.
const { query } = require('./lib');

// Terminal states, normalised. Anything outside these three lands in "still in flight /
// abandoned" by subtraction, so a status this file has never seen can never go uncounted.
const DONE = "'completed'";
const GONE = "'cancelled', 'refunded'";

const STAGES = [
  {
    key: 'created', label: 'Requests created', unit: 'requests', where: 'TRUE',
    note: 'every request actually raised — the real denominator',
  },
  {
    key: 'completed', label: 'Completed', unit: 'requests', where: `ns IN (${DONE})`,
    note: 'the service was delivered — the only state that earns revenue',
  },
  {
    key: 'failed', label: 'Cancelled + refunded', unit: 'requests', where: `ns IN (${GONE})`,
    note: 'one outcome, two labels — a cancelled request is refunded automatically',
  },
  {
    key: 'cancelled', label: '· of which cancelled', unit: 'sub', where: "ns = 'cancelled'",
    note: 'status cancelled — carries almost none of the cancellation detail',
  },
  {
    key: 'refunded', label: '· of which refunded', unit: 'sub', where: "ns = 'refunded'",
    note: 'status refunded — this is where the cancel timestamp and reason actually sit',
  },
  {
    key: 'inflight', label: 'Still in flight / abandoned', unit: 'requests',
    where: `ns NOT IN (${DONE}, ${GONE})`,
    note: 'reached neither terminal state — paymentInitiated, amountAdded, pending, expired',
  },
];

// One scalar row: every stage × window (prev day / week-to-date / month-to-date), counted in
// deduped requests by IST creation day.
function lifecycleQuery(table) {
  const parts = [];
  STAGES.forEach(({ key, where }) => {
    parts.push(
      `COUNTIF(d = @reportDate AND (${where}))                   AS ${key}_prev`,
      `COUNTIF(d BETWEEN @wStart AND @reportDate AND (${where})) AS ${key}_week`,
      `COUNTIF(d BETWEEN @mStart AND @reportDate AND (${where})) AS ${key}_month`
    );
  });
  return `
    WITH dedup AS (
      SELECT DATE(createdAt, 'Asia/Kolkata') AS d,
             LOWER(TRIM(status)) AS ns,
             ROW_NUMBER() OVER (PARTITION BY docId ORDER BY updatedAt DESC) AS rn
      FROM \`bwi-cabswalle.production.${table}\`
      WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    ),
    x AS (SELECT d, ns FROM dedup WHERE rn = 1)
    SELECT ${parts.join(',\n           ')} FROM x;
  `;
}

// Emits section 'lifecycle' rows in the same shape the funnel sections use:
//   priorValue  — position in the block, 1..n
//   unit        — 'requests' (a bar) or 'sub' (an indented sub-count, no bar)
//   insightText — the caption printed under the stage label
// Returns [] on query failure so a production-table problem degrades this block only and never
// takes the app-screen funnel above it down with it.
async function buildLifecycle(reportName, table, params) {
  let row = {};
  try {
    const rows = await query(lifecycleQuery(table), params);
    if (rows && rows.length) row = rows[0];
  } catch (e) {
    console.error(`  ${reportName} — lifecycle query failed (${table}): ${e.message}`);
    return [];
  }

  const metrics = [];
  STAGES.forEach((stage, i) => {
    const rank = i + 1;
    const add = (metricKey, value) => metrics.push({
      reportName,
      section: 'lifecycle',
      metricKey,
      metricLabel: stage.label,
      value: Number(value || 0),
      priorValue: rank,
      pctDelta: null,
      unit: stage.unit,
      insightText: stage.note,
    });
    add('prev_day_requests', row[`${stage.key}_prev`]);
    add('this_week_requests', row[`${stage.key}_week`]);
    add('this_month_requests', row[`${stage.key}_month`]);
  });
  return metrics;
}

module.exports = { buildLifecycle, STAGES };
