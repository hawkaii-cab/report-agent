const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query, yesterdayIST } = require('../reports/lib');
const reportDate = yesterdayIST();

async function main() {
  // Check if conversion join works — ranker tripId vs conversion tripId
  const convCheck = await query(`
    SELECT
      a.tripId AS algo_tripId,
      c.tripId AS conv_tripId,
      c.driverId AS conv_driverId,
      a.driverId AS algo_driverId,
      c.eventName,
      c.channel
    FROM \`bwi-cabswalle.ranker.algoEvents\` a
    JOIN \`bwi-cabswalle.production.conversions\` c
      ON c.tripId = a.tripId
      AND c.driverId = a.driverId
    WHERE DATE(a.decidedAt, 'Asia/Kolkata') = @reportDate
      AND c.eventName IN ('numberExchange', 'leadBought')
      AND DATE(c.createdAt, 'Asia/Kolkata') = @reportDate
    LIMIT 10
  `, { reportDate });
  console.log('\nDirect join (tripId + driverId) results for numberExchange:', convCheck.length, 'rows');
  convCheck.forEach(r => console.log('  ', JSON.stringify(r)));

  // Check if tripId format differs — maybe conversion tripId is a substring of algo tripId?
  const algoTrips = await query(`
    SELECT DISTINCT tripId FROM \`bwi-cabswalle.ranker.algoEvents\`
    WHERE DATE(decidedAt, 'Asia/Kolkata') = @reportDate
    LIMIT 5
  `, { reportDate });
  const convTrips = await query(`
    SELECT DISTINCT tripId FROM \`bwi-cabswalle.production.conversions\`
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
      AND eventName IN ('numberExchange','leadBought')
    LIMIT 5
  `, { reportDate });
  
  console.log('\nSample algo tripIds:', algoTrips.map(r => r.tripId));
  console.log('Sample conv tripIds:', convTrips.map(r => r.tripId));
}
main().catch(console.error);
