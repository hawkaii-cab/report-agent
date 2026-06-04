module.paths.push('c:\\Users\\vivek\\Downloads\\CABSWALE\\report\\report-agent\\node_modules');
const { BigQuery } = require('@google-cloud/bigquery');
const path = require('path');
const fs = require('fs');

const PROJECT_ID = 'bwi-cabswalle';
const LOCATION = 'US';
const KEY_FILE = path.join('c:\\Users\\vivek\\Downloads\\CABSWALE\\report\\report-agent', 'partnersdb-service-account.json');

const bqOpts = { projectId: PROJECT_ID };
if (fs.existsSync(KEY_FILE)) bqOpts.keyFilename = KEY_FILE;
const bq = new BigQuery(bqOpts);

async function main() {
  try {
    const query = `
      SELECT
        CAST(istDate AS STRING) AS istDate,
        total_tech_expense,
        google_cloud,
        customer_interakt,
        partner_interakt,
        otp_less,
        cashfree,
        superfone
      FROM \`bwi-cabswalle.reporting.v_tech_expense_daily\`
      WHERE istDate BETWEEN DATE('2026-06-01') AND DATE('2026-06-03')
      ORDER BY istDate
    `;
    const [rows] = await bq.query({ query, location: LOCATION });
    console.log('Daily rows (June 1-3):');
    console.log(JSON.stringify(rows, null, 2));

    // Calculate sums
    const sums = {
      total_tech_expense: 0,
      google_cloud: 0,
      customer_interakt: 0,
      partner_interakt: 0,
      otp_less: 0,
      cashfree: 0,
      superfone: 0
    };
    for (const r of rows) {
      for (const k of Object.keys(sums)) {
        sums[k] += Number(r[k] || 0);
      }
    }
    console.log('Sums (WTD/MTD for June 3):');
    console.log(JSON.stringify(sums, null, 2));
  } catch (err) {
    console.error('Error running query:', err);
  }
}

main();
