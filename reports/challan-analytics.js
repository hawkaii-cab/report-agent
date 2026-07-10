const { query, weekStartMonday, monthStart, addDays, addMonths } = require('./lib');

const REPORT_NAME = 'challan_analytics';

// L3 view: one row per (IST created-day × challan type × settlement party). See
// reports/sql/v_challan_requests_daily.sql for the column semantics.
const VIEW = '`bwi-cabswalle.reporting.v_challan_requests_daily`';

// Funnel stages — stable metricKeys, each emitted × prev/week/month. Cancelled + Refunded
// are combined into one stage (the view's cancelled_refunded column).
const FUNNEL = [
  { key: 'pending',            col: 'pending',            label: 'Pending' },
  { key: 'processing',         col: 'processing',         label: 'Processing' },
  { key: 'completed',          col: 'completed',          label: 'Completed' },
  { key: 'cancelled_refunded', col: 'cancelled_refunded', label: 'Cancelled / Refunded' },
];

// Challan type is a fixed set of three (normalised by the view). Always shown in this order,
// even at zero — rank (priorValue) fixes the display order in the renderer.
const CHALLAN_TYPES = ['Virtual', 'Physical', 'Online'];

// 'challanwala' -> 'Challanwala', 'cabswale' -> 'Cabswale'.
function titleCase(s) {
  return String(s || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

async function build(reportDate) {
  const wStart = weekStartMonday(reportDate);
  const wEnd = addDays(wStart, 6);
  const mStart = monthStart(reportDate);
  const mEnd = addDays(addMonths(mStart, 1), -1);
  const params = { reportDate, wStart, wEnd, mStart, mEnd };

  // SUM(IF(<window>, col, 0)) fragments — prev day / current week / current month.
  const win = (col) => ({
    prev:  `SUM(IF(created_at = @reportDate, ${col}, 0))`,
    week:  `SUM(IF(created_at BETWEEN @wStart AND @wEnd, ${col}, 0))`,
    month: `SUM(IF(created_at BETWEEN @mStart AND @mEnd, ${col}, 0))`,
  });

  const metrics = [];

  // --- 1) Funnel + 4) Total challan amount collected — one scalar row over the whole view ---
  const scalarParts = [];
  FUNNEL.forEach(({ key, col }) => {
    const w = win(col);
    scalarParts.push(`${w.prev} AS ${key}_prev`, `${w.week} AS ${key}_week`, `${w.month} AS ${key}_month`);
  });
  const amt = win('completed_challan_amount');
  scalarParts.push(`${amt.prev} AS amount_prev`, `${amt.week} AS amount_week`, `${amt.month} AS amount_month`);

  let s = {};
  try {
    const rows = await query(`SELECT\n  ${scalarParts.join(',\n  ')}\nFROM ${VIEW}`, params);
    if (rows && rows.length) s = rows[0];
  } catch (e) {
    console.error(`  challan_analytics — funnel/amount query failed: ${e.message}`);
  }

  // Funnel: each stage × prev/week/month. priorValue carries the display rank.
  FUNNEL.forEach((f, i) => {
    ['prev', 'week', 'month'].forEach((tf) => {
      metrics.push({
        reportName: REPORT_NAME, section: 'funnel',
        metricKey: `${f.key}_${tf}`, metricLabel: f.label,
        value: Number(s[`${f.key}_${tf}`] || 0),
        priorValue: i + 1, pctDelta: null, unit: 'count', insightText: null,
      });
    });
  });

  // Total challan amount collected (INR, completed only) × prev/week/month.
  ['prev', 'week', 'month'].forEach((tf) => {
    metrics.push({
      reportName: REPORT_NAME, section: 'amount_collected',
      metricKey: `challan_amount_${tf}`, metricLabel: 'Total Challan Amount Collected',
      value: Number(s[`amount_${tf}`] || 0),
      priorValue: 1, pctDelta: null, unit: 'inr', insightText: null,
    });
  });

  // --- 2) Challan type distribution — fixed three types (Virtual / Physical / Online) ---
  // Always emit all three in order, even at zero. 'Other' (legacy/unclassified) is dropped.
  try {
    const w = win('total');
    const typeRows = await query(
      `SELECT challan_type,
              ${w.prev}  AS prev,
              ${w.week}  AS week,
              ${w.month} AS month
       FROM ${VIEW}
       GROUP BY challan_type`,
      params
    );
    const byType = {};
    typeRows.forEach((r) => { byType[r.challan_type] = r; });
    CHALLAN_TYPES.forEach((label, i) => {
      const r = byType[label] || {};
      ['prev', 'week', 'month'].forEach((tf) => {
        metrics.push({
          reportName: REPORT_NAME, section: 'type_distribution',
          metricKey: `challan_type_${i + 1}_${tf}`, metricLabel: label,
          value: Number(r[tf] || 0), priorValue: i + 1,
          pctDelta: null, unit: 'count', insightText: null,
        });
      });
    });
  } catch (e) {
    console.error(`  challan_analytics — type distribution query failed: ${e.message}`);
  }

  // --- 3) Settlement analytics — all-time, one group per settlement party ---
  // Per party: challan count + Cabswale SC + Challanwala SC + Total SC (= sum of both).
  // No prev/week/month framing (the spec asks only for a settlementBy breakdown).
  try {
    const settleRows = await query(
      `SELECT settlement_by,
              SUM(total)          AS challans,
              SUM(cabswale_sc)    AS cabswale_sc,
              SUM(challanwala_sc) AS challanwala_sc
       FROM ${VIEW}
       GROUP BY settlement_by
       ORDER BY challans DESC, settlement_by`
    );
    settleRows.forEach((r, i) => {
      const label = titleCase(r.settlement_by);
      const rank = i + 1;
      const cabswaleSc = Number(r.cabswale_sc || 0);
      const challanwalaSc = Number(r.challanwala_sc || 0);
      const push = (field, value, unit) => metrics.push({
        reportName: REPORT_NAME, section: 'settlement',
        metricKey: `challan_settle_${rank}_${field}`, metricLabel: label,
        value: Number(value || 0), priorValue: rank,
        pctDelta: null, unit, insightText: null,
      });
      push('count', Number(r.challans || 0), 'count');
      push('cabswale_sc', cabswaleSc, 'inr');
      push('challanwala_sc', challanwalaSc, 'inr');
      push('total_sc', cabswaleSc + challanwalaSc, 'inr');
    });
  } catch (e) {
    console.error(`  challan_analytics — settlement query failed: ${e.message}`);
  }

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
