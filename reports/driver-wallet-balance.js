// Report — Driver Wallet Analytics: the headline liability (one card, no trend chart) plus
// a FIFO money-aging table showing how OLD the money sitting in driver wallets is.
const { query, addDays, pctDelta, weekStartMonday } = require('./lib');

const REPORT_NAME = 'driver_wallet_balance';

// ── Money Aging (FIFO) ──
// How long has the money in driver wallets been sitting there? Each driver's ledger credits
// are consumed oldest-first by their total debits+holds; whatever survives is the balance,
// and each surviving layer is aged by its own credit date.
//
// The surviving layers are then SCALED to `production.currentDriverBalance` per driver, so
// the table's total always ties to the authoritative balance even where the ledger is
// incomplete. Drivers with a balance but no usable credit layers land in slab 7 ("unaged").
//
// ⚠ THIS IS LIVE, NOT AS-OF THE REPORT DATE. It reads production.currentDriverBalance (a
// current-state table) and buckets against CURRENT_DATE('Asia/Kolkata'). Re-running an old
// report date therefore returns TODAY's aging, not that day's — the same live-table drift
// CLAUDE.md warns about for production.drivers. There is no historical balance-by-age
// snapshot to reconstruct from; freezing one nightly is the fix if this ever needs history.
//
// Since the 2026-08-18 redefinition this TIES to the headline card: the card is now
// SUM(balance) WHERE balance > 0 with test drivers excluded, which is the same basis this
// query totals to. Both were Rs.1,09,78,013 on 2026-08-17. Before that the card was an
// unfiltered SUM(balance) — a net position — and the two disagreed by the Rs.3,52,027 of
// overdrafts. They read different tables (card -> businessDataset, this -> production) but
// identical populations once test drivers are out of both, so they should stay tied.
// See BUSINESS_REPORT_LOGIC.md section 6.1.
const AGING_SQL = `
WITH testing AS (
  -- Exclude test drivers
  SELECT DISTINCT driverId
  FROM \`bwi-cabswalle.businessDataset.TestingDriverId\`
  WHERE driverId IS NOT NULL
),

bal AS (
  -- Authoritative liability: balance >= 0, test drivers excluded
  SELECT b.driverId, b.balance
  FROM \`bwi-cabswalle.production.currentDriverBalance\` b
  WHERE b.balance >= 0
    AND b.driverId NOT IN (SELECT driverId FROM testing)
),

tx AS (
  -- Clean ledger: exclude corrupt row, nulls
  SELECT partnerId, createdAt, type, CAST(amount AS FLOAT64) AS amt
  FROM \`bwi-cabswalle.production.driverWalletTransactions\`
  WHERE transactionId != 'uzZsqATLCwNPmgOvipEa'
    AND partnerId IS NOT NULL
    AND createdAt IS NOT NULL
    AND type IS NOT NULL
),

drawdown AS (
  -- Total spent per driver (debit + hold)
  SELECT partnerId, SUM(IF(type IN ('debit', 'hold'), amt, 0)) AS spent
  FROM tx GROUP BY partnerId
),

credits AS (
  -- Credits ordered oldest-first, with running cumulative sum
  SELECT
    partnerId, createdAt, amt,
    SUM(amt) OVER (
      PARTITION BY partnerId ORDER BY createdAt
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS cum
  FROM tx WHERE type = 'credit'
),

layers AS (
  -- FIFO: how much of each credit survives after consuming debits oldest-first
  SELECT
    c.partnerId, c.createdAt,
    GREATEST(0, LEAST(c.amt, c.cum - IFNULL(d.spent, 0))) AS remaining
  FROM credits c
  LEFT JOIN drawdown d ON d.partnerId = c.partnerId
),

layer_total AS (
  -- Sum of surviving layers per driver
  SELECT partnerId, SUM(remaining) AS tot FROM layers GROUP BY partnerId
),

scaled AS (
  -- Scale layers to authoritative balance (so report ties exactly)
  SELECT
    l.partnerId, l.createdAt,
    l.remaining * SAFE_DIVIDE(b.balance, lt.tot) AS aged_amt
  FROM layers l
  JOIN layer_total lt ON lt.partnerId = l.partnerId
  JOIN bal b ON b.driverId = l.partnerId
  WHERE l.remaining > 0 AND lt.tot > 0
),

unaged AS (
  -- Balance with no credit rows to age
  SELECT b.driverId AS partnerId, b.balance AS aged_amt
  FROM bal b
  LEFT JOIN layer_total lt ON lt.partnerId = b.driverId
  WHERE b.balance > 0 AND (lt.partnerId IS NULL OR lt.tot <= 0)
),

bucketed AS (
  -- Bucket by age: DATE_DIFF from credit date to today (IST)
  SELECT
    CASE
      WHEN DATE_DIFF(CURRENT_DATE('Asia/Kolkata'), createdAt, DAY) <= 15  THEN 1
      WHEN DATE_DIFF(CURRENT_DATE('Asia/Kolkata'), createdAt, DAY) <= 30  THEN 2
      WHEN DATE_DIFF(CURRENT_DATE('Asia/Kolkata'), createdAt, DAY) <= 90  THEN 3
      WHEN DATE_DIFF(CURRENT_DATE('Asia/Kolkata'), createdAt, DAY) <= 180 THEN 4
      WHEN DATE_DIFF(CURRENT_DATE('Asia/Kolkata'), createdAt, DAY) <= 365 THEN 5
      ELSE 6
    END AS slab_no,
    partnerId, aged_amt
  FROM scaled
  UNION ALL
  SELECT 7, partnerId, aged_amt FROM unaged
)

SELECT
  slab_no,
  CASE slab_no
    WHEN 1 THEN '0-15 days'
    WHEN 2 THEN '16-30 days'
    WHEN 3 THEN '31-90 days (3 months)'
    WHEN 4 THEN '91-180 days (6 months)'
    WHEN 5 THEN '181-365 days (1 year)'
    WHEN 6 THEN '365+ days'
    ELSE 'unaged (no ledger basis)'
  END AS slab,
  COUNT(DISTINCT partnerId) AS drivers,
  ROUND(SUM(aged_amt), 2) AS liability,
  ROUND(100 * SUM(aged_amt) / SUM(SUM(aged_amt)) OVER (), 2) AS pct_of_total
FROM bucketed
GROUP BY slab_no
ORDER BY slab_no`;

// ── Weekly liability, with the pre-metric weeks RECONSTRUCTED ──
// Returns one row per ISO week: the week-CLOSING frozen snapshot, plus a `reconstructed`
// estimate for the weeks that predate total_liability (i.e. before 2026-08-17).
//
// WHY A RECONSTRUCTION IS POSSIBLE AT ALL, and what is actually being estimated:
//   total_liability = SUM(balance) WHERE balance > 0        (what we owe)
//   total_balance   = SUM(balance) over everyone            (a NET position)
//   difference      = the overdraft pool, |SUM(balance < 0)|
// `total_balance` is a REAL frozen daily snapshot going back to mid-June — it is not
// estimated at all, and it carries the entire SHAPE of the trend. The ONLY unknown for a past
// week is the overdraft pool, which has been ~3.5L, i.e. ~3.3% of the total. So this
// reconstructs a small additive correction onto real data, NOT the series itself.
//
// The overdraft pool is estimated by replaying driverWalletTransactions and CALIBRATING it.
// A raw replay is known to overstate the pool by ~60% (BUSINESS_REPORT_LOGIC §6, run.js),
// because the ledger is incomplete for some drivers — but the error is a stable LEVEL offset,
// not a shape error: replayed overdraft moved 5.56L → 5.70L across 8 weeks while the actual
// moved 3.52L → 3.57L, both essentially flat. So `k` (fitted on every week where both bases
// are known) rescales the replay onto the real basis.
//
// ⚠ ACCURACY: on the two weeks where the answer is known, this lands within 0.005%
// (110.18L vs 110.18L, 110.14L vs 110.13L). That figure is IN-SAMPLE — `k` is fitted on those
// same weeks — so treat it as a floor on the error, not the true out-of-sample accuracy. The
// honest bound: even if the overdraft estimate were off by 20%, the reconstructed total would
// move only ~0.66%, because 96.7% of it is the real frozen `total_balance`.
//
// ⚠ These estimates are NOT written back to t_current_driver_balance_daily. That table stays
// authoritative — pre-2026-08-18 total_liability stays NULL, per the run.js MERGE comment.
const WEEKLY_SQL = `
WITH tx AS (
  SELECT partnerId, createdAt, type, CAST(amount AS FLOAT64) amt
  FROM \`bwi-cabswalle.production.driverWalletTransactions\`
  WHERE transactionId != 'uzZsqATLCwNPmgOvipEa' AND partnerId IS NOT NULL
    AND createdAt IS NOT NULL AND type IS NOT NULL
),
wk AS (
  -- the latest frozen snapshot day inside each ISO week = that week's closing level
  SELECT DATE_TRUNC(syncedAt, WEEK(MONDAY)) weekStart, MAX(syncedAt) closedOn
  FROM \`bwi-cabswalle.reporting.t_current_driver_balance_daily\`
  WHERE syncedAt BETWEEN DATE(@start) AND DATE(@d)
  GROUP BY 1
),
snap AS (
  SELECT w.weekStart, w.closedOn, b.total_balance, b.total_liability
  FROM wk w
  JOIN \`bwi-cabswalle.reporting.t_current_driver_balance_daily\` b ON b.syncedAt = w.closedOn
),
drv AS (
  -- replayed per-driver balance as of each week-closing date
  SELECT s.weekStart, t.partnerId,
    SUM(CASE WHEN t.type = 'credit' THEN t.amt
             WHEN t.type IN ('debit', 'hold') THEN -t.amt ELSE 0 END) b
  FROM snap s JOIN tx t ON t.createdAt <= s.closedOn
  GROUP BY 1, 2
),
od AS (SELECT weekStart, SUM(IF(b < 0, -b, 0)) replay_overdraft FROM drv GROUP BY 1),
joined AS (
  SELECT s.weekStart, s.closedOn, s.total_balance, s.total_liability, o.replay_overdraft
  FROM snap s JOIN od o USING (weekStart)
),
cal AS (
  -- one scale factor, fitted across every week where BOTH bases are known
  SELECT SAFE_DIVIDE(SUM(total_liability - total_balance), SUM(replay_overdraft)) AS k
  FROM joined WHERE total_liability IS NOT NULL
)
SELECT
  j.weekStart,
  j.total_liability,
  j.total_balance + j.replay_overdraft * (SELECT k FROM cal) AS reconstructed
FROM joined j
ORDER BY j.weekStart`;

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  // Reads total_liability — SUM(balance) WHERE balance > 0, test drivers excluded — which has
  // been the definition of `driver_wallet_balance` since 2026-08-18. The older total_balance
  // column (no filter, so overdrafts net off) is still written by run.js but is NOT read here.
  //
  // `IS NOT NULL` is doing real work: days rolled up before the redefinition have no
  // total_liability and cannot get one (see the run.js MERGE comment). Skipping them keeps
  // the metric single-basis — a COALESCE onto total_balance would silently mix a net position
  // into a liability series and show a fake ~3.3% jump on the changeover day. Missing days
  // simply have no metric, which the existing balanceMap lookup already handles.
  let balanceRows = [];
  try {
    balanceRows = await query(
      'SELECT CAST(syncedAt AS STRING) AS istDate, total_liability AS amount ' +
      'FROM `bwi-cabswalle.reporting.t_current_driver_balance_daily` ' +
      'WHERE syncedAt BETWEEN DATE(@start) AND DATE(@d) AND total_liability IS NOT NULL',
      { start: windowStart, d: reportDate }
    );
  } catch (err) {
    console.warn("  WARNING: Could not fetch driver wallet balance:", err.message);
  }

  const balanceMap = {};
  for (const r of balanceRows) {
    balanceMap[r.istDate] = Number(r.amount) || 0;
  }

  // ── Weekly trend of the liability ──
  // A balance is a STOCK, not a flow, so a week's value is its LEVEL at the end of the week
  // (the latest day present in that ISO week), never a sum of the seven days. Points are
  // stamped on the week's Monday so render's formatWeekLabel() prints the week-ending date.
  //
  // Weeks with no frozen row are skipped rather than zero-filled — same rule as the daily
  // series above, and it matters more here: total_liability only exists from 2026-08-17
  // (see the run.js MERGE comment), so early weeks are genuinely absent, not zero. Today that
  // means ~1 complete week plus the in-progress one, gaining one real point every Monday.
  // Nothing can backfill it; reconstructing from driverWalletTransactions misestimates the
  // overdraft component by ~60%, and total_balance is a different basis (~3.3% lower).
  const WEEKS_BACK = 8;
  // EST_WEEKS: how many weeks BEFORE the first real reading to reconstruct (see WEEKLY_SQL).
  const EST_WEEKS = 4;
  let weeklyRows = [];
  try {
    weeklyRows = await query(WEEKLY_SQL, {
      start: weekStartMonday(addDays(reportDate, -7 * (WEEKS_BACK - 1))), d: reportDate });
  } catch (err) {
    console.warn('  WARNING: Could not fetch weekly driver wallet balance:', err.message);
  }
  // Real readings, and — for weeks that predate the metric — reconstructed ones.
  const realWeeks = [], estWeeks = [];
  for (const r of weeklyRows) {
    const weekStart = r.weekStart.value || String(r.weekStart);
    if (r.total_liability != null) {
      realWeeks.push({ weekStart, value: Number(r.total_liability) || 0 });
    } else if (r.reconstructed != null) {
      estWeeks.push({ weekStart, value: Number(r.reconstructed) || 0 });
    }
  }
  realWeeks.sort((a, b) => (a.weekStart < b.weekStart ? -1 : 1));
  estWeeks.sort((a, b) => (a.weekStart < b.weekStart ? -1 : 1));
  // Only the EST_WEEKS immediately before the first real reading. Reconstruction quality
  // degrades the further back it runs (the calibration is fitted on the overlap only), so it
  // is capped rather than run over the whole 8-week window.
  const firstReal = realWeeks.length ? realWeeks[0].weekStart : null;
  const estKept = estWeeks.filter((w) => !firstReal || w.weekStart < firstReal).slice(-EST_WEEKS);

  const defs = [
    { section: 'headline', key: 'driver_wallet_balance', label: 'Driver Wallet Balance' }
  ];

  const metrics = defs.map((d) => {
    const value = balanceMap[reportDate] || 0;
    const priorValue = balanceMap[prior] || 0;
    return { reportName: REPORT_NAME, section: d.section, metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'inr', insightText: null };
  });

  // Money-aging rows — one per age slab, consumed by render.js's Money Aging table.
  // Three numbers have to ride on a row that only carries one `value`, so:
  //   value       = liability (₹ in that slab)   — the number the table is really about
  //   priorValue  = driver count                 — display metadata, NOT a prior-day value,
  //                                                the same stash-a-number precedent as the
  //                                                subscription renewal-rate rows
  //   insightText = pct_of_total                 — stored as a string
  // pctDelta is null: there is no prior-day baseline for a live snapshot.
  //
  // ⚠ The driver counts do NOT sum to the number of drivers holding a balance (29,159 across
  // the slabs vs 26,715 distinct drivers). One driver's balance can survive as several FIFO
  // layers of different ages, so they are counted in every slab they have money in. The
  // liability column DOES sum.
  let agingRows = [];
  try {
    agingRows = await query(AGING_SQL);
  } catch (err) {
    console.warn('  WARNING: Could not compute driver wallet money aging:', err.message);
  }
  for (const r of agingRows) {
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown',
      metricKey: `dwb_aging_${r.slab_no}`,
      metricLabel: String(r.slab),
      value: Number(r.liability) || 0,
      priorValue: Number(r.drivers) || 0,
      pctDelta: null,
      unit: 'inr',
      insightText: String(Number(r.pct_of_total) || 0),
    });
  }

  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    // Cut off dates: only add to timeseries series if the date has a record in the database.
    // This prevents ECharts from drawing zeros or empty fields for prior missing dates.
    if (balanceMap[ds] !== undefined) {
      series.push({ reportName: REPORT_NAME, seriesKey: 'driver_wallet_balance', pointDate: ds, value: balanceMap[ds] });
    }
  }

  // Weekly points, oldest -> newest. The last one is the CURRENT, still-running week whenever
  // reportDate falls inside it; render draws that one as the dashed "now" marker instead of a
  // solid point, so a 3-day-old week is never read as a finished one.
  //
  // Two keys, deliberately: `_est` weeks are RECONSTRUCTED (v_..._weekly_est below) and render
  // draws them as a separate dashed, muted segment. Merging them into one key would make an
  // estimate indistinguishable from a reading.
  for (const w of estKept) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'driver_wallet_balance_weekly_est',
      pointDate: w.weekStart, value: w.value });
  }
  for (const w of realWeeks) {
    series.push({ reportName: REPORT_NAME, seriesKey: 'driver_wallet_balance_weekly',
      pointDate: w.weekStart, value: w.value });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
