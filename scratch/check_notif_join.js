const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query, yesterdayIST } = require('../reports/lib');
const reportDate = yesterdayIST();

async function main() {
  // What drivers appear in BOTH algoEvents (sent=true) AND conversions notificationDelivered?
  const match = await query(`
    SELECT
      c.channel as conv_channel,
      COUNT(DISTINCT c.driverId) as drivers,
      COUNT(DISTINCT c.tripId) as trips
    FROM \`bwi-cabswalle.ranker.algoEvents\` a
    JOIN \`bwi-cabswalle.production.conversions\` c
      ON c.driverId = a.driverId
      AND c.tripId = a.tripId
    WHERE DATE(a.decidedAt, 'Asia/Kolkata') = @reportDate
      AND a.sent = TRUE
      AND c.eventName = 'notificationDelivered'
      AND DATE(c.createdAt, 'Asia/Kolkata') = @reportDate
    GROUP BY conv_channel
  `, { reportDate });
  console.log('\nalgoEvents sent=TRUE joined to notificationDelivered by (tripId, driverId):', match);

  // Same but without tripId join — just by driverId
  const byDriver = await query(`
    SELECT
      c.channel as conv_channel,
      COUNT(DISTINCT c.driverId) as drivers
    FROM \`bwi-cabswalle.ranker.algoEvents\` a
    JOIN \`bwi-cabswalle.production.conversions\` c
      ON c.driverId = a.driverId
    WHERE DATE(a.decidedAt, 'Asia/Kolkata') = @reportDate
      AND a.sent = TRUE
      AND c.eventName = 'notificationDelivered'
      AND DATE(c.createdAt, 'Asia/Kolkata') = @reportDate
    GROUP BY conv_channel
  `, { reportDate });
  console.log('\nalgoEvents sent=TRUE joined to notificationDelivered by driverId only:', byDriver);

  // What tripIds exist in BOTH algoEvents and conversions notificationDelivered?
  const overlap = await query(`
    SELECT COUNT(DISTINCT a.tripId) as algo_trips_in_conv
    FROM \`bwi-cabswalle.ranker.algoEvents\` a
    WHERE DATE(a.decidedAt, 'Asia/Kolkata') = @reportDate
      AND a.tripId IN (
        SELECT DISTINCT tripId FROM \`bwi-cabswalle.production.conversions\`
        WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
          AND eventName = 'notificationDelivered'
      )
  `, { reportDate });
  console.log('\nAlgo trips with notificationDelivered in conversions:', overlap);

  // Check ranker table for a driverId that was "sent"
  const sentDrivers = await query(`
    SELECT DISTINCT driverId
    FROM \`bwi-cabswalle.ranker.algoEvents\`
    WHERE DATE(decidedAt, 'Asia/Kolkata') = @reportDate
      AND sent = TRUE
    LIMIT 5
  `, { reportDate });
  console.log('\nSample sent driverIds from algo:', sentDrivers.map(r => r.driverId));
  
  if (sentDrivers.length > 0) {
    const testDriver = sentDrivers[0].driverId;
    // Check all conversions for this driver
    const driverConv = await query(`
      SELECT eventName, channel, tripId, createdAt
      FROM \`bwi-cabswalle.production.conversions\`
      WHERE driverId = @testDriver
        AND DATE(createdAt, 'Asia/Kolkata') = @reportDate
      ORDER BY createdAt
      LIMIT 20
    `, { reportDate, testDriver });
    console.log(`\nAll conversions for sent driver ${testDriver.slice(0,12)}:`, driverConv.map(r => `${r.eventName}|${r.channel}|tripId=${r.tripId?.slice(0,8)}`));
  }
}
main().catch(console.error);
