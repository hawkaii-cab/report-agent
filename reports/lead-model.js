// Lead Model Analytics — the wasted-trip recovery engine.
//
// Customers create trips; earlier a driver called through a masked number and CabsWale
// charged on number exchange — trips nobody called were simply wasted. Those wasted trips
// are now converted into priced LEADS: a driver/vendor pays a fixed ₹5,000 advance deposit
// to enter the lead-buying panel, and buying a lead unlocks the customer's real number.
//
// Emits (reportName 'lead_model'):
//   headline   — lead sales revenue, deposit float held (+ active depositors),
//                wasted-trip recovery % (month-to-date)
//   breakdown  — adoption + refund-watch stats (custom-rendered in service/render.js)
//   funnel     — Trips created → Wasted (uncalled) → Converted to leads → Priced & listed
//                → Sold, plus the Expired-unsold leak; same shape/keys as the other
//                funnels so service/render.js funnelSection() draws it unchanged
//   lead_buyers / lead_refund_reasons — the buyer table and the refund-reason list
//   series     — 7-day daily trends from reporting.v_lead_model_daily
//
// FUNNEL COHORT NOTE: funnel stages bucket by trip CREATION day so each stage stays a
// subset of the one above (a lead created Monday and sold Wednesday counts in Monday's
// cohort at every stage). The trend series bucket by EVENT day instead (revenue on
// payment day, sold on assignment day) — so "Sold" in the funnel and the leads_sold
// chart legitimately differ on any single day.
const { query, addDays, pctDelta, weekStartMonday, monthStart } = require('./lib');

const REPORT_NAME = 'lead_model';

const TRIPS = '`bwi-cabswalle.production.trips`';
const LEAD_PAYMENTS = '`bwi-cabswalle.businessDataset.LeadPayments`';
const DEPOSITS = '`bwi-cabswalle.businessDataset.LeadAdvanceDeposit`';
const DEPOSIT_PAYMENTS = '`bwi-cabswalle.businessDataset.LeadAdvanceDepositPayment`';

// The fixed panel advance deposit. The float metric is depositors × this business
// constant, per spec — the table's `amount` column is not used (early rows carry
// test amounts, not the production ₹5,000).
const DEPOSIT_AMOUNT = 5000;

// --- Recovery flow (unit: trips; cohort = trip creation day) -------------------------------
// The stages are a TREE, not a single chain — `called` and `wasted` are the two branches of
// `created`, and `sold` / `expired` / `live` are the three outcomes of the lead panel. That
// is what the Sankey in service/charts.js draws, so each stage declares its parent (`of`)
// rather than relying on the row above it.
//   emitted as metricKey `flow_<stage>_<prev|week|month>`, section 'flow'
const FLOW_STAGES = [
  { key: 'created',   label: 'Trips created',        of: null,
    note: 'every trip a customer created, all process types', where: 'TRUE' },
  { key: 'called',    label: 'Called (number exchange)', of: 'created',
    note: 'a phone number was exchanged — the existing model earned here',
    where: 'IFNULL(numberExchangedCount, 0) > 0' },
  { key: 'wasted',    label: 'Wasted (uncalled)',     of: 'created',
    note: 'no phone number was ever exchanged on the trip',
    where: 'IFNULL(numberExchangedCount, 0) = 0' },
  { key: 'converted', label: 'Converted to leads',    of: 'wasted',
    note: "moved into the lead panel (processType = 'lead')", where: "processType = 'lead'" },
  { key: 'priced',    label: 'Priced & listed',       of: 'converted',
    note: 'a leadPrice was set — visible to depositors',
    where: "processType = 'lead' AND leadPrice IS NOT NULL" },
  { key: 'unpriced',  label: 'Not yet priced',        of: 'converted',
    note: 'in the panel but carries no leadPrice — no driver can buy it yet',
    where: "processType = 'lead' AND leadPrice IS NULL" },
  // PAYMENT-BACKED, not the leadAssigned flag. On 2026-08-21 the flag was TRUE on 22 trips
  // that had no successful LeadPayments row (233 assigned vs 211 paid, Rs 1,196 of lead value),
  // so the funnel was overstating sales by ~10% and could never tie to lead_revenue. `leadPaid`
  // below is the join to a successful payment; expired/live use NOT leadPaid for the same
  // reason, keeping sold + expired + live exactly equal to converted.
  { key: 'sold',      label: 'Sold (number unlocked)', of: 'converted',
    note: 'a driver PAID for the lead — customer number revealed', where: 'leadPaid' },
  // A lead dies on the CUSTOMER'S TRAVEL DATE, not when leadPriceValidUpto lapses — once the
  // trip has gone, nobody will ever buy it. Expired and Still-sellable are therefore the two
  // halves of "unsold", split on whether that travel date has passed, which makes
  // sold + expired + live exactly equal to converted. Kept identical to the expiry rule in
  // reports/sql/v_lead_model_daily.sql so the funnel and the chart can never disagree.
  { key: 'expired',   label: 'Expired unsold (lost twice)', of: 'converted',
    note: 'the trip has already travelled with no buyer — wasted a second time',
    where: "processType = 'lead' AND NOT leadPaid " +
           "AND startDate IS NOT NULL " +
           "AND DATE(startDate, 'Asia/Kolkata') <= @reportDate" },
  { key: 'live',      label: 'Still sellable (trip ahead)', of: 'converted',
    note: 'unsold, but the customer has not travelled yet — it can still be bought',
    where: "processType = 'lead' AND NOT leadPaid " +
           "AND (startDate IS NULL " +
           "     OR DATE(startDate, 'Asia/Kolkata') > @reportDate)" },
];

// One scalar row: every flow stage × window (prev day / week-to-date / month-to-date),
// counted in trips by IST creation day. `_priorm` (month-to-date as of the PRIOR day)
// exists only to give the recovery % headline a real day-over-day baseline.
function funnelQuery() {
  const parts = [];
  FLOW_STAGES.forEach(({ key, where }) => {
    parts.push(
      `COUNTIF(d = @reportDate AND (${where}))                   AS ${key}_prev`,
      `COUNTIF(d BETWEEN @wStart AND @reportDate AND (${where})) AS ${key}_week`,
      `COUNTIF(d BETWEEN @mStart AND @reportDate AND (${where})) AS ${key}_month`,
      `COUNTIF(d BETWEEN @pmStart AND @prior AND (${where}))     AS ${key}_priorm`
    );
  });
  return `
    WITH paid AS (
      SELECT DISTINCT tripDetails_tripId AS tripId
      FROM ${LEAD_PAYMENTS}
      WHERE paymentDetails_status = TRUE AND tripDetails_tripId IS NOT NULL
    ),
    x AS (
      SELECT IFNULL(DATE(t.createdAtTimestamp, 'Asia/Kolkata'), t.createdAt) AS d,
             t.numberExchangedCount, t.processType, t.leadPrice, t.startDate,
             p.tripId IS NOT NULL AS leadPaid
      FROM ${TRIPS} t
      LEFT JOIN paid p ON p.tripId = t.tripId
    )
    SELECT ${parts.join(',\n           ')} FROM x;
  `;
}

// Deposit adoption: did the ₹5,000 convert into a buying habit, or a refund request?
//
// ⚠ EVERY FIGURE HERE IS AS OF @reportDate — nothing after the end of that IST day is visible.
// It used to read the live `active = TRUE` flag with no date filter at all, which meant a report
// for the 12th counted depositors who paid on the 13th: on 2026-08-12 the float read 4 × ₹5,000
// = ₹20,000 when only 2 deposits were actually held that day (₹10,000). Same class of drift
// CLAUDE.md warns about for `production.drivers` — a live "current state" flag cannot
// reconstruct a past day, so the state is derived from the dated refund columns instead and a
// re-run of an old date now returns the same number forever.
//
// "Active" = the deposit was PAID on/before the date and the money had not yet been RELEASED
// back. A refund that is merely REQUESTED does not end the float — cabswale still holds the
// ₹5,000 until it is paid out — so release is keyed on the refund payment completing, while
// `refund_requesters` (the refund-rate metric) keys on the request itself.
//
// `released(d)` is the "the money has gone back" test as of date expression `d`. IFNULL-guarded
// on purpose: a refund row whose payment status is still NULL would otherwise make the whole
// predicate NULL, and `NOT NULL` silently drops that depositor out of the float — the opposite
// of the truth, since an unpaid refund means cabswale is still holding the ₹5,000.
const released = (d) => `IFNULL(
    refundRequestDetails_refundRequestId IS NOT NULL
    AND LOWER(refundRequestDetails_payment) = 'completed'
    AND DATE(COALESCE(refundRequestDetails_updatedAt, refundRequestDetails_at),
             'Asia/Kolkata') <= ${d}, FALSE)`;

// Shared by every module that reports the deposit float at a period end (weekly / monthly /
// month-progress / year-progress). Takes one @asOf DATE param. Never read the live `active`
// flag — it cannot reconstruct a past day.
const ACTIVE_DEPOSITORS_ASOF = `
  SELECT COUNT(DISTINCT driverDetails_id) AS active_depositors
  FROM ${DEPOSITS}
  WHERE paymentDetails_status = TRUE
    AND DATE(createdAt, 'Asia/Kolkata') <= DATE(@asOf)
    AND NOT ${released('DATE(@asOf)')}
`;

const adoptionQuery = `
  WITH dep AS (
    SELECT driverDetails_id AS driverId,
           MIN(createdAt) AS depositAt,
           MIN(DATE(createdAt, 'Asia/Kolkata')) AS depositDay,
           LOGICAL_OR(IFNULL(refundRequestDetails_refundRequestId IS NOT NULL
                             AND DATE(refundRequestDetails_at, 'Asia/Kolkata') <= @reportDate,
                             FALSE))                      AS refundRequested,
           LOGICAL_OR(${released('@reportDate')})         AS refundReleased,
           LOGICAL_OR(${released('@prior')})              AS refundReleasedPrior
    FROM ${DEPOSITS}
    WHERE paymentDetails_status = TRUE
      AND DATE(createdAt, 'Asia/Kolkata') <= @reportDate
    GROUP BY driverId
  ),
  buy AS (
    SELECT driverDetails_id AS driverId, MIN(paymentDetails_at) AS firstBuyAt, COUNT(*) AS buys
    FROM ${LEAD_PAYMENTS}
    WHERE paymentDetails_status = TRUE
      AND DATE(paymentDetails_at, 'Asia/Kolkata') <= @reportDate
    GROUP BY driverId
  )
  SELECT
    COUNTIF(NOT d.refundReleased)                                        AS active_depositors,
    COUNTIF(d.depositDay <= @prior AND NOT d.refundReleasedPrior)        AS active_depositors_prior,
    COUNT(*)                                                             AS total_depositors,
    COUNTIF(b.firstBuyAt IS NOT NULL
            AND TIMESTAMP_DIFF(b.firstBuyAt, d.depositAt, DAY) BETWEEN 0 AND 7) AS activated_7d,
    COUNTIF(d.refundRequested)                                           AS refund_requesters,
    (SELECT COUNTIF(buys >= 2) FROM buy)                                 AS repeat_buyers,
    (SELECT COUNT(*) FROM buy)                                           AS any_buyers
  FROM dep d LEFT JOIN buy b USING (driverId);
`;

// The active depositors themselves, as of the report date — same rule as `active_depositors`
// above, one row per driver. Emitted as the `lead_depositors` section so the report can name
// who is actually holding a deposit rather than only counting them.
const depositorListQuery = `
  SELECT driverDetails_id AS driverId,
         IFNULL(ANY_VALUE(driverDetails_name), '(unnamed)') AS name,
         IFNULL(ANY_VALUE(driverDetails_phoneNo), '') AS phone,
         CAST(MIN(DATE(createdAt, 'Asia/Kolkata')) AS STRING) AS depositDay
  FROM ${DEPOSITS}
  WHERE paymentDetails_status = TRUE
    AND DATE(createdAt, 'Asia/Kolkata') <= @reportDate
  GROUP BY driverId
  HAVING NOT LOGICAL_OR(${released('@reportDate')})
  ORDER BY depositDay, name;
`;

// Refund watch, month-to-date. Released amounts come from the deposit-payment ledger's
// refunded rows (refundMetaData_amountReleased), bucketed by the row's last update.
const refundQuery = `
  SELECT
    (SELECT COUNT(*) FROM ${DEPOSITS}
      WHERE refundRequestDetails_refundRequestId IS NOT NULL
        AND DATE(refundRequestDetails_at, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate)
      AS refund_requests_mtd,
    (SELECT IFNULL(SUM(refundMetaData_amountReleased), 0) FROM ${DEPOSIT_PAYMENTS}
      WHERE status = 'refunded'
        AND DATE(updatedAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate)
      AS refund_released_mtd;
`;

// Every paying buyer of the last 30 days (top 10 make the table; the full set feeds the
// revenue-concentration recommendation).
const buyersQuery = `
  SELECT driverDetails_id AS driverId,
         IFNULL(ANY_VALUE(driverDetails_name), '(unnamed)') AS name,
         COUNT(*) AS leads_bought,
         SUM(amount) AS spend,
         CAST(MAX(DATE(paymentDetails_at, 'Asia/Kolkata')) AS STRING) AS lastBuy
  FROM ${LEAD_PAYMENTS}
  WHERE paymentDetails_status = TRUE
    AND DATE(paymentDetails_at, 'Asia/Kolkata') BETWEEN @d30 AND @reportDate
  GROUP BY driverId
  ORDER BY spend DESC;
`;

// Refund reasons, driver-entered, from the deposit's refund request (the payment ledger's
// refundReason is a system-generated string carrying only the driver id — useless here).
const refundReasonsQuery = `
  SELECT IFNULL(NULLIF(TRIM(refundRequestDetails_reason), ''), '(no reason given)') AS reason,
         COUNT(*) AS n
  FROM ${DEPOSITS}
  WHERE refundRequestDetails_refundRequestId IS NOT NULL
  GROUP BY reason
  ORDER BY n DESC
  LIMIT 5;
`;

// Buyer status ladder — thresholds over the last-30-day purchase history:
//   At risk     — no purchase in the last 14 days
//   Power buyer — 8+ leads and bought within the last 7 days
//   Repeat      — 2+ leads, bought within the last 14 days (Slowing if quiet for 7+)
//   New         — single purchase so far
function buyerStatus(leadsBought, daysSinceLast) {
  if (daysSinceLast > 14) return 'At risk';
  if (leadsBought >= 8 && daysSinceLast <= 7) return 'Power buyer';
  if (leadsBought >= 2) return daysSinceLast > 7 ? 'Slowing' : 'Repeat';
  return 'New';
}

const daysBetween = (a, b) => Math.round((new Date(b + 'T00:00:00Z') - new Date(a + 'T00:00:00Z')) / 86400000);

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);
  const wStart = weekStartMonday(reportDate);
  const mStart = monthStart(reportDate);
  const pmStart = monthStart(prior);
  const d30 = addDays(reportDate, -29);

  const [viewRows, funnelRows, adoptionRows, refundRows, buyers, reasons, depositors] = await Promise.all([
    query(
      'SELECT CAST(istDate AS STRING) AS istDate, lead_revenue, lead_purchases, ' +
      'lead_paying_drivers, lead_new_deposits, leads_sold, leads_expired, refund_requests ' +
      'FROM `bwi-cabswalle.reporting.v_lead_model_daily` ' +
      'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
      { start: windowStart, d: reportDate }
    ),
    query(funnelQuery(), { reportDate, wStart, mStart, pmStart, prior }),
    query(adoptionQuery, { reportDate, prior }),
    query(refundQuery, { mStart, reportDate }),
    query(buyersQuery, { d30, reportDate }),
    query(refundReasonsQuery),
    query(depositorListQuery, { reportDate }),
  ]);

  const dayRow = (ds) => viewRows.find((r) => r.istDate === ds) || {};
  const val = (ds, col) => Number(dayRow(ds)[col] || 0);
  const fn = funnelRows[0] || {};
  const ad = adoptionRows[0] || {};
  const rf = refundRows[0] || {};

  const metrics = [];
  const push = (section, metricKey, metricLabel, value, priorVal, unit, insightText = null, rank = null) =>
    metrics.push({
      reportName: REPORT_NAME, section, metricKey, metricLabel,
      value, priorValue: rank != null ? rank : priorVal,
      pctDelta: rank != null ? null : pctDelta(value, priorVal),
      unit, insightText,
    });

  // ── Headline ──
  const revenue = val(reportDate, 'lead_revenue');
  push('headline', 'lead_revenue', 'Lead Sales Revenue', revenue, val(prior, 'lead_revenue'), 'inr');

  // Leads actually PAID for on the report day, bucketed on the PAYMENT day — independent of
  // when the trip was created. A lead listed on the 5th and bought today counts today. This is
  // the sales number: it ties to lead_revenue and to the B2C sheet's "Leads Sold Count".
  // NOT the same as the funnel's flow_sold_* rows, which count a trip-CREATION cohort.
  push('headline', 'leads_sold_total', 'Leads Sold (paid)',
    val(reportDate, 'lead_purchases'), val(prior, 'lead_purchases'), 'count');

  // Both levels are now derived AS OF the report date from the dated refund columns, so the
  // prior day is a real recomputation rather than whatever last night's run happened to store —
  // priorMetricValue is no longer needed here, and re-running an old date is stable.
  const activeDepositors = Number(ad.active_depositors || 0);
  const priorActive = Number(ad.active_depositors_prior || 0);
  push('headline', 'lead_deposit_float', 'Deposit Float Held',
    activeDepositors * DEPOSIT_AMOUNT, priorActive * DEPOSIT_AMOUNT, 'inr');
  push('headline', 'lead_active_depositors', 'Active Depositors', activeDepositors, priorActive, 'count');

  // Deposit money taken in on the day — a FLOW (new paid deposits × ₹5,000), unlike the float
  // above which is a live level. This is the one that sums, so it is what the month-to-date and
  // year-to-date KPI pages show. See reports/month-progress.js / year-progress.js.
  const depositCollected = val(reportDate, 'lead_new_deposits') * DEPOSIT_AMOUNT;
  push('headline', 'lead_deposit_collected', 'Deposit Collected',
    depositCollected, val(prior, 'lead_new_deposits') * DEPOSIT_AMOUNT, 'inr');

  // Wasted-trip recovery %, month-to-date: sold ÷ converted-to-lead, trip-creation cohort.
  const recovery = Number(fn.converted_month) > 0
    ? (Number(fn.sold_month) / Number(fn.converted_month)) * 100 : 0;
  const recoveryPrior = Number(fn.converted_priorm) > 0
    ? (Number(fn.sold_priorm) / Number(fn.converted_priorm)) * 100 : null;
  push('headline', 'lead_recovery_pct', 'Wasted-Trip Recovery % (MTD)', recovery, recoveryPrior, 'pct');

  // ── Adoption + refund-watch stats (breakdown) ──
  const totalDepositors = Number(ad.total_depositors || 0);
  const anyBuyers = Number(ad.any_buyers || 0);
  push('breakdown', 'lead_activated_7d_pct', 'Activated ≤7 Days of Deposit',
    totalDepositors ? (Number(ad.activated_7d) / totalDepositors) * 100 : 0, null, 'pct');
  push('breakdown', 'lead_repeat_rate', 'Repeat Purchase Rate',
    anyBuyers ? (Number(ad.repeat_buyers) / anyBuyers) * 100 : 0, null, 'pct');
  push('breakdown', 'lead_refund_requests_mtd', 'Refund Requests (MTD)',
    Number(rf.refund_requests_mtd || 0), null, 'count');
  push('breakdown', 'lead_refund_released_mtd', 'Deposit Refunded (MTD)',
    Number(rf.refund_released_mtd || 0), null, 'inr');
  push('breakdown', 'lead_refund_rate', 'Refund Rate (of all depositors)',
    totalDepositors ? (Number(ad.refund_requesters) / totalDepositors) * 100 : 0, null, 'pct');

  // ── Flow rows — one per (stage, window), keyed `flow_<stage>_<window>`.
  // priorValue carries the stage's position, insightText its caption, and the parent stage
  // travels in `unit` as 'trips|<parent>' so the renderer can compute each conversion % against
  // the stage it actually branches from rather than whichever row happens to precede it.
  let rank = 0;
  FLOW_STAGES.forEach((step) => {
    rank += 1;
    const r = rank;
    const row = (window, value) => metrics.push({
      reportName: REPORT_NAME, section: 'flow', metricKey: `flow_${step.key}_${window}`,
      metricLabel: step.label, value: Number(value || 0), priorValue: r,
      pctDelta: null, unit: `trips|${step.of || ''}`, insightText: step.note,
    });
    row('prev', fn[`${step.key}_prev`]);
    row('week', fn[`${step.key}_week`]);
    row('month', fn[`${step.key}_month`]);
  });

  // ── Top lead buyers (last 30 days) ──
  buyers.slice(0, 10).forEach((b, i) => {
    const status = buyerStatus(Number(b.leads_bought), daysBetween(b.lastBuy, reportDate));
    const label = `${b.name} · ${String(b.driverId).slice(0, 8)}`;
    push('lead_buyers', 'leads_bought', label, Number(b.leads_bought), null, 'count', status, i + 1);
    push('lead_buyers', 'spend', label, Number(b.spend), null, 'inr', null, i + 1);
  });

  // ── Refund reasons (labelled list) ──
  reasons.forEach((r, i) =>
    push('lead_refund_reasons', 'reason_count', r.reason, Number(r.n), null, 'count', null, i + 1));

  // ── Who is actually holding a deposit, as of the report date ──
  // The named roster behind the Active Depositors / Deposit Float Held cards, so the ₹ figure
  // can always be traced to people. `insightText` carries the day they paid.
  depositors.forEach((d, i) =>
    push('lead_depositors', 'depositor', `${d.name} · ${d.driverId}`,
      DEPOSIT_AMOUNT, null, 'inr', d.depositDay, i + 1));

  // ── 7-day series. These seriesKeys are shared verbatim with reports/weekly/lead-model.js
  // and reports/monthly/lead-model.js so the merged report's three-grain charts line up. ──
  const series = [];
  const add = (seriesKey, ds, value) =>
    series.push({ reportName: REPORT_NAME, seriesKey, pointDate: ds, value });
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    const payers = val(ds, 'lead_paying_drivers');
    add('lead_revenue', ds, val(ds, 'lead_revenue'));
    add('lead_new_deposits', ds, val(ds, 'lead_new_deposits'));
    add('lead_avg_leads_per_buyer', ds, payers ? val(ds, 'lead_purchases') / payers : 0);
    // lead_purchases, not leads_sold: both bucket on an event day, but only the payment
    // count is money-backed (leadAssigned was TRUE on 22 unpaid trips as of 2026-08-21).
    add('leads_sold', ds, val(ds, 'lead_purchases'));
    add('leads_sold_total', ds, val(ds, 'lead_purchases'));
    add('leads_expired', ds, val(ds, 'leads_expired'));
    add('lead_refund_requests', ds, val(ds, 'refund_requests'));
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build, DEPOSIT_AMOUNT, ACTIVE_DEPOSITORS_ASOF };
