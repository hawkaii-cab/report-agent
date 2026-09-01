const { query } = require('./reports/lib');

async function main() {
  try {
    const reportDate = '2026-06-10';
    const rows = await query(`
      SELECT * FROM \`bwi-cabswalle.reporting.ReportTimeseries\`
      WHERE reportName = 'consumption' AND reportDate = DATE(@d)
    `, { d: reportDate });
    console.log(rows);
  } catch(e) {
    console.error(e);
  }
}
main();
