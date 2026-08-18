// Report — Driver Wallet Analytics: the headline liability (one card, no trend chart) plus
// a FIFO money-aging table showing how OLD the money sitting in driver wallets is.
const { query, addDays, pctDelta } = require('./lib');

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
// ⚠ IT USES A DIFFERENT BASIS FROM THE HEADLINE CARD and the two totals do NOT match:
//   card  = t_current_driver_balance_daily, frozen nightly by the MERGE in reports/run.js
//           from `businessDataset.currentDriverBalance` — SUM(balance) with NO filter at all,
//           so overdrawn drivers net OFF the total
//   aging = `production.currentDriverBalance`, read live, balance >= 0, test drivers excluded
//
// THE WHOLE GAP IS THE OVERDRAFTS — it reconciles to the rupee:
//   card                     Rs.1,06,25,986   (08-17 snapshot)
//   + overdrafts removed     Rs.   3,52,027   (2,060 drivers with balance < 0)
//   = aging total            Rs.1,09,78,013
//
// The test-driver exclusion is a NO-OP against the card's basis, despite appearances:
// `businessDataset.currentDriverBalance` already contains ZERO test drivers, while
// `production.currentDriverBalance` carries 29 of them holding Rs.1,64,557. Filtering them
// out of production is exactly what lands it back on the businessDataset population — it is
// not a second component of the gap. (An earlier version of this comment claimed it was.)
//
// The aging basis is the truer LIABILITY — you do not owe a driver a negative balance — but
// the card is left on its own historical basis so its trend and prev-day delta stay
// comparable with every previously issued report. See BUSINESS_REPORT_LOGIC.md section 6.1.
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

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  let balanceRows = [];
  try {
    balanceRows = await query(
      'SELECT CAST(syncedAt AS STRING) AS istDate, total_balance AS amount ' +
      'FROM `bwi-cabswalle.reporting.t_current_driver_balance_daily` ' +
      'WHERE syncedAt BETWEEN DATE(@start) AND DATE(@d)',
      { start: windowStart, d: reportDate }
    );
  } catch (err) {
    console.warn("  WARNING: Could not fetch driver wallet balance:", err.message);
  }

  const balanceMap = {};
  for (const r of balanceRows) {
    balanceMap[r.istDate] = Number(r.amount) || 0;
  }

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

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
