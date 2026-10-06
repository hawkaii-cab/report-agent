const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query } = require('../reports/lib');

async function run() {
  const maxDate = await query("SELECT MAX(reportDate) as m FROM `bwi-cabswalle.reporting.ReportTimeseriesMonthly`");
  console.log("MAX reportDate:", maxDate[0].m);
  
  const points = await query("SELECT COUNT(*) as c FROM `bwi-cabswalle.reporting.ReportTimeseriesMonthly` WHERE seriesKey = 'customers_creating_trips' AND reportDate = (SELECT MAX(reportDate) FROM `bwi-cabswalle.reporting.ReportTimeseriesMonthly`)");
  console.log("Count of customers_creating_trips at MAX(reportDate):", points[0].c);
}
run().catch(console.error);
