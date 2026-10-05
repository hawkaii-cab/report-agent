const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query } = require('../reports/lib');

async function run() {
  const res = await query("SELECT * FROM `bwi-cabswalle.reporting.ReportTimeseriesMonthly` WHERE seriesKey = 'customers_creating_trips' ORDER BY reportDate DESC");
  console.log(res);
}
run().catch(console.error);
