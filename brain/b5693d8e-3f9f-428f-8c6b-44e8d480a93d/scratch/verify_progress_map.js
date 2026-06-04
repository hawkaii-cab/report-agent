module.paths.push('c:\\Users\\vivek\\Downloads\\CABSWALE\\report\\report-agent\\node_modules');
const { query, yesterdayIST, formatWeekLabel, formatMonthLabel, weekStartMonday, monthStart, addMonths, addDays, pctDelta } = require('c:\\Users\\vivek\\Downloads\\CABSWALE\\report\\report-agent\\reports\\lib');
const path = require('path');
const fs = require('fs');

const DEFAULT_CFG = {
  heroTitle: "DAILY REPORT",
  deltaSuffix: "vs prev day",
  xLabelFormatter: (d) => d.slice(8), // 'YYYY-MM-DD' -> 'DD'
  includeMonthPage: true,
  includeForecastCaption: true,
  metricsTable: "ReportMetrics",
  seriesTable: "ReportTimeseries",
  subtitle: null, // null -> prettyDate(reportDate)
  sectionTitle: {}, // { [reportName]: { title, caption } } — overrides heading / chart caption
  chartCaption: null, // small clarifier under each section heading (e.g. what an x-axis point means)
  filePrefix: "report",
  mergedHorizons: true,
  includeYearPage: false,
  chartHeights: { single: 280, multi: 240, stacked: 280 },
};
let CFG = { ...DEFAULT_CFG };

const STOCK_KEYS = new Set([
  "premium_users", "premium_users_daily", "active_membership",
  "active_users_daily", "active_users_7d", "active_users_30d",
]);

function getPriorMonthMatchingDay(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth(); // 0..11
  const day = d.getUTCDate();

  // Shift to previous month
  const prevDate = new Date(Date.UTC(year, month - 1, 1));
  const prevYear = prevDate.getUTCFullYear();
  const prevMonth = prevDate.getUTCMonth();

  // Find last day of previous month
  const lastDayOfPrevMonth = new Date(Date.UTC(prevYear, prevMonth + 1, 0)).getUTCDate();

  const targetDay = Math.min(day, lastDayOfPrevMonth);
  const targetDateStr = `${prevYear}-${String(prevMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
  return targetDateStr;
}

function sumRange(valMap, startStr, endStr) {
  let sum = 0;
  let cur = startStr;
  while (cur <= endStr) {
    if (valMap[cur] !== undefined) {
      sum += valMap[cur];
    }
    cur = addDays(cur, 1);
  }
  return sum;
}

function avgRange(valMap, startStr, endStr) {
  let sum = 0;
  let count = 0;
  let cur = startStr;
  while (cur <= endStr) {
    if (valMap[cur] !== undefined) {
      sum += valMap[cur];
      count++;
    }
    cur = addDays(cur, 1);
  }
  return count > 0 ? sum / count : null;
}

async function fetchData(reportDate) {
  const metrics = await query(
    "SELECT reportName, section, metricKey, metricLabel, value, priorValue, pctDelta, " +
    "unit, insightText, expectedLow, expectedHigh, inRange " +
    "FROM `bwi-cabswalle.reporting." + CFG.metricsTable + "` WHERE reportDate = DATE(@d) " +
    "ORDER BY reportName, section, metricKey",
    { d: reportDate },
  );
  const series = await query(
    "SELECT reportName, seriesKey, CAST(pointDate AS STRING) AS pointDate, value, " +
    "kind, lowerBound, upperBound " +
    "FROM `bwi-cabswalle.reporting." + CFG.seriesTable + "` WHERE reportDate = DATE(@d) ORDER BY pointDate",
    { d: reportDate },
  );

  // Merged report: the weekly/monthly trend (latest complete-period rollup) and the
  // in-progress week-/month-to-date partials, indexed by seriesKey for reportSection.
  if (CFG.mergedHorizons) {
    const horizon = (table) => query(
      "SELECT seriesKey, CAST(pointDate AS STRING) AS pointDate, value FROM `bwi-cabswalle.reporting." + table +
      "` WHERE reportDate = (SELECT MAX(reportDate) FROM `bwi-cabswalle.reporting." + table + "`) ORDER BY pointDate");
    const [wk, mo, partials] = await Promise.all([
      horizon("ReportTimeseriesWeekly"),
      horizon("ReportTimeseriesMonthly"),
      query("SELECT seriesKey, kind, value FROM `bwi-cabswalle.reporting.ReportTimeseries` " +
        "WHERE reportDate = DATE(@d) AND kind IN ('wtd','mtd')", { d: reportDate }),
    ]);
    const group = (rows) => rows.reduce((m, r) => { (m[r.seriesKey] = m[r.seriesKey] || []).push({ pointDate: r.pointDate, value: Number(r.value) || 0 }); return m; }, {});
    CFG._wk = group(wk);
    CFG._mo = group(mo);
    CFG._wtd = {}; CFG._mtd = {};
    for (const r of partials) (r.kind === "wtd" ? CFG._wtd : CFG._mtd)[r.seriesKey] = Number(r.value) || 0;

    // --- Compute rolling WTD/MTD and prior WTD/MTD for all metric keys ---
    const start = monthStart(addMonths(reportDate, -1)); // 1st of previous month
    const history = await query(
      "SELECT reportName, metricKey, CAST(reportDate AS STRING) AS rDate, value " +
      "FROM `bwi-cabswalle.reporting.ReportMetrics` " +
      "WHERE reportDate BETWEEN DATE(@start) AND DATE(@d) " +
      "AND reportName NOT IN ('tech_expenses', 'expenses', 'other_expenses')",
      { start, d: reportDate }
    );

    const historyMap = {};
    for (const row of history) {
      const compoundKey = row.reportName + "||" + row.metricKey;
      if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
      historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row.value) || 0 });
    }

    // Live query for Tech Expenses history directly from the daily view
    const techMapping = require("c:\\Users\\vivek\\Downloads\\CABSWALE\\report\\report-agent\\reports\\tech-expense").MAPPING;
    const techKeys = ["total_tech_expense", ...Object.keys(techMapping)];
    const techSelect = techKeys.map(k => k).join(", ");
    const techHistoryRows = await query(
      `SELECT CAST(istDate AS STRING) AS rDate, ${techSelect} ` +
      `FROM \`bwi-cabswalle.reporting.v_tech_expense_daily\` ` +
      `WHERE istDate BETWEEN DATE(@start) AND DATE(@d)`,
      { start, d: reportDate }
    );

    for (const row of techHistoryRows) {
      for (const key of techKeys) {
        const compoundKey = "tech_expenses||" + key;
        if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
        historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row[key]) || 0 });
      }
    }

    // Live query for Marketing Expenses history directly from the daily view
    const mktKeys = ["total_expense", "google_ads", "influencer"];
    const mktSelect = mktKeys.join(", ");
    const mktHistoryRows = await query(
      `SELECT CAST(istDate AS STRING) AS rDate, ${mktSelect} ` +
      `FROM \`bwi-cabswalle.reporting.v_expense_daily\` ` +
      `WHERE istDate BETWEEN DATE(@start) AND DATE(@d)`,
      { start, d: reportDate }
    );

    for (const row of mktHistoryRows) {
      for (const key of mktKeys) {
        const compoundKey = "expenses||" + key;
        if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
        historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row[key]) || 0 });
      }
    }

    // Live query for Other Expenses history directly from the daily view
    const otherKeys = ["total_other_expense", "accounting", "legal", "office_rent", "office_expenses", "tax_vendor"];
    const otherSelect = otherKeys.join(", ");
    const otherHistoryRows = await query(
      `SELECT CAST(istDate AS STRING) AS rDate, ${otherSelect} ` +
      `FROM \`bwi-cabswalle.reporting.v_other_expense_daily\` ` +
      `WHERE istDate BETWEEN DATE(@start) AND DATE(@d)`,
      { start, d: reportDate }
    );

    for (const row of otherHistoryRows) {
      for (const key of otherKeys) {
        const compoundKey = "other_expenses||" + key;
        if (!historyMap[compoundKey]) historyMap[compoundKey] = [];
        historyMap[compoundKey].push({ rDate: row.rDate, value: Number(row[key]) || 0 });
      }
    }

    const weekStart = weekStartMonday(reportDate);
    const monthStartDay = monthStart(reportDate);

    const prevWeekStart = addDays(weekStart, -7);
    const prevWeekEnd = addDays(reportDate, -7);

    const priorMonthMatchingDay = getPriorMonthMatchingDay(reportDate);
    const prevMonthStartDay = monthStart(addMonths(reportDate, -1));

    const SNAPSHOT_KEYS = new Set([
      ...STOCK_KEYS,
      "driver_ltv",
      "daily_arpu",
      "membership_avg_months"
    ]);

    const progressMap = {};
    for (const compoundKey of Object.keys(historyMap)) {
      const valMap = {};
      for (const point of historyMap[compoundKey]) {
        valMap[point.rDate] = point.value;
      }

      const [reportName, metricKey] = compoundKey.split("||");
      const isSnapshot = SNAPSHOT_KEYS.has(metricKey);
      const isPremiumUsers = metricKey === "premium_users" || metricKey === "premium_users_daily";

      // WTD
      let wtdVal, priorWtdVal;
      if (isPremiumUsers) {
        wtdVal = avgRange(valMap, weekStart, reportDate);
        priorWtdVal = avgRange(valMap, prevWeekStart, prevWeekEnd);
      } else if (isSnapshot) {
        wtdVal = valMap[reportDate] !== undefined ? valMap[reportDate] : null;
        priorWtdVal = valMap[prevWeekEnd] !== undefined ? valMap[prevWeekEnd] : null;
      } else {
        wtdVal = sumRange(valMap, weekStart, reportDate);
        priorWtdVal = sumRange(valMap, prevWeekStart, prevWeekEnd);
      }

      // MTD
      let mtdVal, priorMtdVal;
      if (isPremiumUsers) {
        mtdVal = avgRange(valMap, monthStartDay, reportDate);
        priorMtdVal = avgRange(valMap, prevMonthStartDay, priorMonthMatchingDay);
      } else if (isSnapshot) {
        mtdVal = valMap[reportDate] !== undefined ? valMap[reportDate] : null;
        priorMtdVal = valMap[priorMonthMatchingDay] !== undefined ? valMap[priorMonthMatchingDay] : null;
      } else {
        mtdVal = sumRange(valMap, monthStartDay, reportDate);
        priorMtdVal = sumRange(valMap, prevMonthStartDay, priorMonthMatchingDay);
      }

      progressMap[compoundKey] = {
        wtd: wtdVal,
        wtdDelta: pctDelta(wtdVal, priorWtdVal),
        mtd: mtdVal,
        mtdDelta: pctDelta(mtdVal, priorMtdVal)
      };
    }
    CFG._progressMap = progressMap;
  }
  return { metrics, series };
}

async function main() {
  await fetchData('2026-06-03');
  console.log('--- Marketing Expenses (expenses) ---');
  const mktKeys = ["total_expense", "google_ads", "influencer"];
  for (const k of mktKeys) {
    const compoundKey = "expenses||" + k;
    if (CFG._progressMap[compoundKey]) {
      console.log(`${k}:`, JSON.stringify(CFG._progressMap[compoundKey], null, 2));
    }
  }

  console.log('\n--- Other Expenses (other_expenses) ---');
  const otherKeys = ["total_other_expense", "accounting", "legal", "office_rent", "office_expenses", "tax_vendor"];
  for (const k of otherKeys) {
    const compoundKey = "other_expenses||" + k;
    if (CFG._progressMap[compoundKey]) {
      console.log(`${k}:`, JSON.stringify(CFG._progressMap[compoundKey], null, 2));
    }
  }
}

main();
