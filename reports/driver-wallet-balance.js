// Report — Driver Wallet Analytics: the headline liability card, a FIFO money-aging table
// showing how OLD the money sitting in driver wallets is, and three liability trends —
// weekly (8 weeks), daily (7 days) and daily over the trailing 30 days.
const { query, addDays, pctDelta, weekStartMonday } = require('./lib');

const REPORT_NAME = 'driver_wallet_balance';
const AGING_HISTORY_TABLE = '`bwi-cabswalle.reporting.DriverWalletAgingSnapshot`';

// Trailing windows for the two daily liability charts. DAILY_DAYS feeds the existing
// `driver_wallet_balance` series and must stay 7 — other consumers read that key as a
// 7-point series. The 30-day chart gets a key of its own rather than widening that one.
const DAILY_DAYS = 7;
const TREND_DAYS = 30;

// The trailing `days` IST days ending on reportDate, oldest first, one point per day that
// HAS a frozen reading. A missing day is skipped, never zero-filled: a liability of ₹0 would
// draw as a fake crash in a stock series. render.js re-lays the points on a dense calendar,
// so a skipped day shows as a break in the line rather than being silently joined across.
function trailingDailyPoints(balanceByDate, reportDate, days) {
  const points = [];
  for (let i = days - 1; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    if (balanceByDate.has(ds)) points.push({ pointDate: ds, value: balanceByDate.get(ds) });
  }
  return points;
}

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
    AND DATE(createdAt) < DATE_ADD(DATE(@asOf), INTERVAL 1 DAY)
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
  -- Bucket by age: DATE_DIFF from credit date to the requested IST snapshot date
  SELECT
    CASE
      WHEN DATE_DIFF(DATE(@asOf), DATE(createdAt), DAY) <= 15  THEN 1
      WHEN DATE_DIFF(DATE(@asOf), DATE(createdAt), DAY) <= 30  THEN 2
      WHEN DATE_DIFF(DATE(@asOf), DATE(createdAt), DAY) <= 90  THEN 3
      WHEN DATE_DIFF(DATE(@asOf), DATE(createdAt), DAY) <= 180 THEN 4
      WHEN DATE_DIFF(DATE(@asOf), DATE(createdAt), DAY) <= 365 THEN 5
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
  // One read covers the card, its prior day and both daily charts — the widest window wins.
  // Include the exact 30-day baseline as well as the 30 plotted trend points.
  const windowStart = addDays(reportDate, -TREND_DAYS);

  // Reads total_liability — SUM(balance) WHERE balance > 0, test drivers excluded — which has
  // been the definition of `driver_wallet_balance` since 2026-08-18. The older total_balance
  // column (no filter, so overdrafts net off) is still written by run.js but is NOT read here.
  //
  // `IS NOT NULL` is doing real work: days rolled up before the redefinition have no
  // total_liability and cannot get one (see the run.js MERGE comment). Skipping them keeps
  // the metric single-basis — a COALESCE onto total_balance would silently mix a net position
  // into a liability series and show a fake ~3.3% jump on the changeover day. Missing days
  // simply have no metric, which the balanceByDate lookup below already handles.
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

  // A Map, not a plain object, so a date lookup can never hit an inherited property.
  // A value that does not parse as a finite number is dropped with a warning instead of the
  // old `|| 0` — for a stock, a 0 is not "unknown", it is a false reading of a ₹1Cr liability.
  const balanceByDate = new Map();
  for (const r of balanceRows) {
    const amount = Number(r.amount);
    if (!Number.isFinite(amount)) {
      console.warn(`  WARNING: driver wallet liability for ${r.istDate} is not a number (${r.amount}) — skipped`);
      continue;
    }
    balanceByDate.set(r.istDate, amount);
  }
  // The MERGE in run.js writes today's row just before this runs, so a miss here means that
  // MERGE failed (its own warning will be above). Say so: the card would read ₹0 and both
  // daily charts would end a day early, which otherwise looks like a real drop.
  if (!balanceByDate.has(reportDate)) {
    console.warn(`  WARNING: no frozen driver wallet liability for ${reportDate} — card and daily charts will lack that day`);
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
    const value = balanceByDate.get(reportDate) || 0;
    const priorValue = balanceByDate.get(prior) || 0;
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
  // pctDelta = liability change versus the snapshot 30 days earlier, when available.
  //
  // ⚠ The driver counts do NOT sum to the number of drivers holding a balance (29,159 across
  // the slabs vs 26,715 distinct drivers). One driver's balance can survive as several FIFO
  // layers of different ages, so they are counted in every slab they have money in. The
  // liability column DOES sum.
  let agingRows = [];
  try {
    agingRows = await query(AGING_SQL, { asOf: reportDate });
  } catch (err) {
    console.warn('  WARNING: Could not compute driver wallet money aging:', err.message);
  }

  // Keep the bucket liabilities so a later report can compare this live FIFO snapshot with
  // the snapshot from exactly 30 days earlier. This history cannot be reconstructed from the
  // current-state balance table, so the first 30 days after deployment have no comparison.
  let priorAgingRows = [];
  let agingComparisonEstimated = false;
  try {
    await query(
      'CREATE TABLE IF NOT EXISTS ' + AGING_HISTORY_TABLE + ' (' +
      'snapshotDate DATE NOT NULL, slabNo INT64 NOT NULL, liability FLOAT64 NOT NULL, ' +
      'capturedAt TIMESTAMP NOT NULL)'
    );
    priorAgingRows = await query(
      'SELECT slabNo, liability FROM ' + AGING_HISTORY_TABLE +
      ' WHERE snapshotDate = DATE(@d)',
      { d: addDays(reportDate, -30) }
    );
    if (!priorAgingRows.length) {
      // Historical per-driver balances were not stored. Replay the ledger through the
      // comparison date and scale its surviving layers to today's authoritative balances.
      // This is an estimate until exact daily bucket snapshots exist.
      priorAgingRows = await query(AGING_SQL, { asOf: addDays(reportDate, -30) });
      agingComparisonEstimated = priorAgingRows.length > 0;
    }
    if (agingRows.length) {
      await query(
        'DELETE FROM ' + AGING_HISTORY_TABLE + ' WHERE snapshotDate = DATE(@d)',
        { d: reportDate }
      );
      const values = agingRows.map((r) =>
        `(DATE(@d), ${Number(r.slab_no)}, ${Number(r.liability) || 0}, CURRENT_TIMESTAMP())`).join(', ');
      await query(
        'INSERT INTO ' + AGING_HISTORY_TABLE +
        ' (snapshotDate, slabNo, liability, capturedAt) VALUES ' +
        values,
        { d: reportDate }
      );
    }
  } catch (err) {
    console.warn('  WARNING: Could not read/write driver wallet aging history:', err.message);
  }
  const priorAgingBySlab = new Map(
    priorAgingRows.map((r) => [Number(r.slabNo ?? r.slab_no), Number(r.liability)])
  );
  const priorAgingTotal = priorAgingRows.length
    ? priorAgingRows.reduce((sum, r) => sum + (Number(r.liability) || 0), 0)
    // The overall liability has its own frozen daily history, so the TOTAL row can use it
    // before 30 days of bucket snapshots have accumulated.
    : balanceByDate.get(addDays(reportDate, -30)) ?? null;
  const currentAgingTotal = agingRows.reduce((sum, r) => sum + (Number(r.liability) || 0), 0);
  for (const r of agingRows) {
    const liability = Number(r.liability) || 0;
    const priorLiability = priorAgingBySlab.get(Number(r.slab_no));
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown',
      metricKey: `dwb_aging_${r.slab_no}`,
      metricLabel: String(r.slab),
      value: liability,
      priorValue: Number(r.drivers) || 0,
      pctDelta: priorLiability == null ? null : pctDelta(liability, priorLiability),
      unit: 'inr',
      insightText: String(Number(r.pct_of_total) || 0),
    });
  }
  if (agingRows.length) {
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: 'dwb_aging_total',
      metricLabel: 'Total Money Aging Liability', value: currentAgingTotal,
      priorValue: priorAgingTotal, pctDelta: priorAgingTotal == null
        ? null : pctDelta(currentAgingTotal, priorAgingTotal),
      unit: 'inr', insightText: null,
    });
    if (agingComparisonEstimated) {
      metrics.push({
        reportName: REPORT_NAME, section: 'breakdown', metricKey: 'dwb_aging_estimated',
        metricLabel: 'Aging comparison is estimated', value: 1, priorValue: null,
        pctDelta: null, unit: 'count', insightText: null,
      });
    }
  }

  // Two daily liability series off the same readings, so the charts agree by construction:
  //   driver_wallet_balance      last 7 days  — the "Daily Trend" chart
  //   driver_wallet_balance_30d  last 30 days — the "Last 30 Days" chart
  // Both are levels (a stock), never summed. Days before 2026-08-17 have no total_liability
  // and are skipped, so near that date the 30-day series is genuinely shorter than 30.
  const series = [];
  for (const [seriesKey, days] of [['driver_wallet_balance', DAILY_DAYS], ['driver_wallet_balance_30d', TREND_DAYS]]) {
    for (const p of trailingDailyPoints(balanceByDate, reportDate, days)) {
      series.push({ reportName: REPORT_NAME, seriesKey, pointDate: p.pointDate, value: p.value });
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
