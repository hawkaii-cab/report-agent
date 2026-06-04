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
    const query = 'SELECT Date_, Google_Ads, Influencer FROM `bwi-cabswalle.expenses.marketingExpense` ORDER BY Date_ DESC LIMIT 10';
    const [rows] = await bq.query({ query, location: LOCATION });
    console.log('Query results from marketingExpense:');
    console.log(JSON.stringify(rows, null, 2));
  } catch (err) {
    console.error('Error running query:', err);
  }
}

main();
