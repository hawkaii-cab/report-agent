// Request lifecycle from the PRODUCTION request tables — the tail of the Suvidha funnels.
//
// WHY THIS EXISTS. `businessDataset.Suvidha*` carries only the COMPLETED requests (verified
// 2026-08-12, see SUVIDHA_LOGIC.md), so the funnels used to end on a "Request created" step that
// was really "distinct drivers who already had a completed request". Reconciled 2026-08-13 for
// border tax MTD: businessDataset held 2,614 rows from 1,699 drivers — EXACTLY production's
// completed count and its distinct completing drivers. The step never showed created requests at
// all, and no cancellation could ever appear in it. The whole lifecycle — completed / cancelled /
// refunded / expired / pending / paymentInitiated / amountAdded — lives only in
// `production.<service>Requests`.
//
// These stages are appended to the SAME funnel (section 'funnel'), continuing its rank order, so
// the section reads as one end-to-end journey: app screens in DRIVERS, then the request tail in
// REQUESTS. The unit change is real and is stated where it happens — `funnelSection` prints
// "unit changes to requests" at the seam and suppresses drop-off callouts across it, the same way
// the challan funnel has always crossed from drivers to challans.
//
// EVERY OUTCOME IS A SHARE OF "REQUEST CREATED", never of the row above: the outcomes are
// SIBLINGS that partition the top stage, not links in a chain. Each carries `compare_rank`
// pointing back at it, so the renderer divides by the right denominator.
//
// THE BUCKETS ARE EXHAUSTIVE AND MUTUALLY EXCLUSIVE — including an `other` catch-all and a
// NULL-safe normalisation — so the outcome stages always add back to Request created. A status
// this file has never seen lands in `other` and stays visible instead of vanishing.
//
// STATUS IS NORMALISED. production carries whitespace and spelling variants of one state —
// challan alone has 'amountAdded', 'amountAdded ' (trailing space) and 'amountAddedByAgent' —
// so every comparison runs on LOWER(TRIM(status)), with prefix matches for the amountAdded* and
// paymentInitiated* families (state tax fires 'paymentInitiatedExtra' more than any other status).
//
// DEDUP IS MANDATORY. The curated table is not perfectly unique (border tax: 28,838 rows /
// 28,837 docIds over 90 days), so every count takes the newest row per docId. The sibling `*Raw`
// tables are append-only change logs at ~3 rows per request and must never be counted.
//
// ⚠ THE PREV-DAY COLUMN IS IMMATURE. Stages bucket by request CREATION day, so a request created
// yesterday and completed today still counts as pending for yesterday. The prev-day completion
// rate always understates; the bars are drawn from the month window for that reason.
const { query } = require('./lib');

// Normalised status expression. IFNULL'd so a NULL status lands in `other` rather than making
// every NOT IN comparison NULL and going uncounted.
const NS = "IFNULL(LOWER(TRIM(status)), '(none)')";

// The terminal/known families, listed once so `other` can be their exact complement.
const KNOWN = "'completed', 'cancelled', 'refunded', 'expired', 'pending', 'amountmissing', 'failed'";
const OTHER_WHERE =
  `ns NOT IN (${KNOWN}) AND ns NOT LIKE 'amountadded%' AND ns NOT LIKE 'paymentinitiated%'`;

// The stage CATALOGUE. Each service picks an ordered subset (see STAGE_ORDERS) — the two tax
// services do not share a status vocabulary, so forcing them onto one list either hides a
// service's biggest bucket or fills the other's funnel with permanent zeroes.
//
// unit 'requests' = a funnel bar; unit 'leak' = a red callout hanging off the bar above (used for
// the cancelled/refunded/expired split, which must NOT be bars — they would double-count the
// failures against the combined stage they belong to).
//
// Ladder order, confirmed with the business 2026-08-13:
//   created → [early failures: amount missing, request failed] → amount added (money in)
//           → pending (being worked) → completed → cancelled + refunded + expired
const STAGE = {
  created: { label: 'Request created', unit: 'requests', where: 'TRUE', top: true },

  amountMissing: {
    label: 'Amount missing', unit: 'requests', where: "ns = 'amountmissing'",
    note: 'the amount could not be determined — fails before any money moves',
  },
  // NOT "Payment failed" — the border tax app funnel already has a leak step by that exact name,
  // and funnelSection groups steps by metricLabel, so a duplicate label silently merges the two
  // into one row and drops a rank.
  failedPay: {
    label: 'Request failed', unit: 'requests', where: "ns = 'failed'",
    note: 'the request itself errored out at the payment step',
  },
  amountAdded: {
    label: 'Amount added — awaiting fulfilment', unit: 'requests', where: "ns LIKE 'amountadded%'",
    note: 'money received; the tax still has to be filed',
  },
  pending: {
    label: 'Pending', unit: 'requests', where: "ns = 'pending'",
    note: 'accepted and being worked, no outcome yet',
  },
  paymentInitiated: {
    label: 'Payment initiated — money not received', unit: 'requests',
    where: "ns LIKE 'paymentinitiated%'",
    note: 'the driver started paying and it never landed (includes paymentInitiatedExtra)',
  },
  completed: {
    label: 'Completed', unit: 'requests', where: "ns = 'completed'",
    note: 'the service was delivered — the only outcome that earns revenue',
  },
  // Cancelled, refunded and expired are ONE outcome per the business: whichever label the row
  // carries, the driver did not get the service and the money went back.
  failed: {
    label: 'Cancelled + refunded + expired', unit: 'requests',
    where: "ns IN ('cancelled', 'refunded', 'expired')",
    note: 'one outcome under three labels — the driver did not get the service',
  },
  cancelled: { label: 'of which cancelled', unit: 'leak', where: "ns = 'cancelled'",
    note: 'carries almost none of the cancellation detail' },
  refunded: { label: 'of which refunded', unit: 'leak', where: "ns = 'refunded'",
    note: 'where the cancel timestamp and reason actually sit' },
  expired: { label: 'of which expired', unit: 'leak', where: "ns = 'expired'",
    note: 'lapsed before anyone finished it' },

  other: {
    label: 'Other / unrecognised status', unit: 'requests', where: OTHER_WHERE,
    note: 'any status this report does not yet name — kept so the stages reconcile',
  },
};

// Per-service stage order.
//
// ⚠ BORDER TAX IS DELIBERATELY NOT EXHAUSTIVE. `paymentInitiated` and `other` are dropped at the
// business's request, so its outcome stages do NOT add back to Request created — the residual was
// 1 request in August 2026 (a lone paymentInitiated row). State tax keeps both, because there
// `paymentInitiated*` is 434 requests — 36% of everything it raises and its single largest
// bucket — and dropping it would delete the service's main finding.
const STAGE_ORDERS = {
  borderTax: ['created', 'amountMissing', 'failedPay', 'amountAdded', 'pending',
    'completed', 'failed', 'cancelled', 'refunded', 'expired'],
  stateTax: ['created', 'amountMissing', 'failedPay', 'amountAdded', 'pending',
    'paymentInitiated', 'completed', 'failed', 'cancelled', 'refunded', 'expired', 'other'],
};

const stagesFor = (order) => (STAGE_ORDERS[order] || STAGE_ORDERS.stateTax)
  .map((key) => ({ key, ...STAGE[key] }));

// One scalar row: every stage × window, in deduped requests by IST creation day. The `created`
// stage also carries DISTINCT DRIVERS, which is what makes the drivers -> requests seam legible.
function lifecycleQuery(table, driverCol, stages) {
  const parts = [];
  stages.forEach(({ key, where }) => {
    parts.push(
      `COUNTIF(d = @reportDate AND (${where}))                   AS ${key}_prev`,
      `COUNTIF(d BETWEEN @wStart AND @reportDate AND (${where})) AS ${key}_week`,
      `COUNTIF(d BETWEEN @mStart AND @reportDate AND (${where})) AS ${key}_month`
    );
  });
  parts.push(
    `COUNT(DISTINCT IF(d = @reportDate, drv, NULL))                   AS drv_prev`,
    `COUNT(DISTINCT IF(d BETWEEN @wStart AND @reportDate, drv, NULL)) AS drv_week`,
    `COUNT(DISTINCT drv)                                              AS drv_month`
  );
  return `
    WITH dedup AS (
      SELECT DATE(createdAt, 'Asia/Kolkata') AS d,
             ${NS} AS ns,
             ${driverCol} AS drv,
             ROW_NUMBER() OVER (PARTITION BY docId ORDER BY updatedAt DESC) AS rn
      FROM \`bwi-cabswalle.production.${table}\`
      WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    ),
    x AS (SELECT d, ns, drv FROM dedup WHERE rn = 1)
    SELECT ${parts.join(',\n           ')} FROM x;
  `;
}

const num = (n) => Number(n || 0).toLocaleString('en-IN');

// Emits section 'funnel' rows continuing the app funnel's rank order, in the shape
// service/render.js funnelSection() already reads:
//   metricKey   — prev_day_drivers / this_week_drivers / this_month_drivers (window counts),
//                 plus compare_rank so each outcome is a share of "Request created"
//   priorValue  — the rank
//   unit        — 'requests' (bar) or 'leak' (callout)
//   insightText — the caption under the label
// Returns [] on failure so a production-table problem degrades this tail only and never takes
// the app-screen funnel above it down.
async function buildLifecycle(reportName, table, params, rankOffset, order,
  driverCol = 'partnerDetailsId') {
  const stages = stagesFor(order);
  let row = {};
  try {
    const rows = await query(lifecycleQuery(table, driverCol, stages), params);
    if (rows && rows.length) row = rows[0];
  } catch (e) {
    console.error(`  ${reportName} — lifecycle query failed (${table}): ${e.message}`);
    return [];
  }

  const createdRank = rankOffset + 1;
  const reqs = Number(row.created_month || 0);
  const drivers = Number(row.drv_month || 0);
  // The seam caption: the funnel arrives here in drivers and continues in requests, so the step
  // that changes unit names both sides of the change. Month-to-date, matching the bars.
  const seamNote = drivers
    ? `month to date, ${num(drivers)} drivers raised ${num(reqs)} requests — ` +
      `${(reqs / drivers).toFixed(2)} each`
    : 'every request actually raised — the real denominator';

  const metrics = [];
  stages.forEach((stage, i) => {
    const rank = rankOffset + i + 1;
    const add = (metricKey, value) => metrics.push({
      reportName,
      section: 'funnel',
      metricKey,
      metricLabel: stage.label,
      value: Number(value || 0),
      priorValue: rank,
      pctDelta: null,
      unit: stage.unit,
      insightText: stage.top ? seamNote : stage.note,
    });
    add('prev_day_drivers', row[`${stage.key}_prev`]);
    add('this_week_drivers', row[`${stage.key}_week`]);
    add('this_month_drivers', row[`${stage.key}_month`]);
    // Every outcome is a share of Request created, never of whichever stage precedes it.
    if (!stage.top && stage.unit === 'requests') {
      metrics.push({
        reportName, section: 'funnel', metricKey: 'compare_rank',
        metricLabel: stage.label, value: createdRank, priorValue: rank,
        pctDelta: null, unit: stage.unit, insightText: stage.note,
      });
    }
  });
  return metrics;
}

module.exports = { buildLifecycle, STAGE, STAGE_ORDERS, stagesFor };
