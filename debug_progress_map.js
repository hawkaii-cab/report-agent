const { query, monthStart, addMonths } = require('./reports/lib');

const DEFAULT_CFG = {
  metricsTable: "ReportMetrics",
  seriesTable: "ReportTimeseries",
  mergedHorizons: true
};
let CFG = { ...DEFAULT_CFG };

function getProgress(reportName, k) {
  return (CFG._progressMap && CFG._progressMap[reportName + "||" + k]) || {};
}

async function main() {
  try {
    const reportDate = '2026-06-10';
    
    const metrics = await query(
      "SELECT reportName, section, metricKey, metricLabel, value, priorValue, pctDelta, " +
      "unit, insightText, expectedLow, expectedHigh, inRange " +
      "FROM `bwi-cabswalle.reporting.ReportMetrics` WHERE reportDate = DATE(@d) " +
      "ORDER BY reportName, section, metricKey",
      { d: reportDate }
    );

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

    console.log('Keys in historyMap matching consumption:');
    Object.keys(historyMap).filter(k => k.startsWith('consumption')).forEach(k => {
      console.log(k, 'points:', historyMap[k].length);
    });

    console.log('\nMetrics for consumption on reportDate:');
    metrics.filter(m => m.reportName === 'consumption').forEach(m => {
      console.log(`${m.metricKey}: value=${m.value}, priorValue=${m.priorValue}, pctDelta=${m.pctDelta}`);
    });

  } catch(e) {
    console.error(e);
  }
}
main();
