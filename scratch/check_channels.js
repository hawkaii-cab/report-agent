const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query, yesterdayIST, addDays, monthStart } = require('../reports/lib');

const reportDate = yesterdayIST();
const mStart = monthStart(reportDate);

async function main() {
  // Check what channels produce conversions
  const conv = await query(`
    SELECT
      channel,
      eventName,
      COUNT(*) as cnt,
      COUNT(DISTINCT driverId) as drivers,
      COUNT(DISTINCT tripId) as trips
    FROM \`bwi-cabswalle.production.conversions\`
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
    GROUP BY channel, eventName
    ORDER BY channel, cnt DESC
  `, { reportDate });

  console.log(`\nConversions by channel+eventName on ${reportDate}:`);
  conv.forEach(r => console.log(`  ${r.channel.padEnd(18)} ${r.eventName.padEnd(28)} cnt=${r.cnt}  drivers=${r.drivers}  trips=${r.trips}`));

  // Check ranker algoEvents channel for same day
  const algo = await query(`
    SELECT
      channel,
      COUNT(*) as events,
      COUNT(DISTINCT driverId) as drivers,
      COUNT(DISTINCT tripId) as trips,
      COUNTIF(sent=TRUE) as sent
    FROM \`bwi-cabswalle.ranker.algoEvents\`
    WHERE DATE(decidedAt, 'Asia/Kolkata') = @reportDate
    GROUP BY channel
  `, { reportDate });

  console.log(`\nalgoEvents by channel on ${reportDate}:`);
  algo.forEach(r => console.log(`  ${r.channel.padEnd(18)} events=${r.events}  drivers=${r.drivers}  trips=${r.trips}  sent=${r.sent}`));

  // Check if customerTrip notifications actually exist in conversions
  const custTrip = await query(`
    SELECT
      eventName, COUNT(*) as cnt
    FROM \`bwi-cabswalle.production.conversions\`
    WHERE DATE(createdAt, 'Asia/Kolkata') = @reportDate
      AND channel = 'customerTrip'
    GROUP BY eventName
  `, { reportDate });
  console.log(`\ncustomerTrip events on ${reportDate}:`, custTrip);

  // Check if there are any numberExchange/leadBought in the ranker algoEvents trips
  const customerConv = await query(`
    SELECT COUNT(DISTINCT c.tripId) as conv_trips
    FROM \`bwi-cabswalle.production.conversions\` c
    JOIN \`bwi-cabswalle.ranker.algoEvents\` a
      ON a.tripId = c.tripId
    WHERE DATE(c.createdAt, 'Asia/Kolkata') = @reportDate
      AND DATE(a.decidedAt, 'Asia/Kolkata') = @reportDate
      AND c.eventName IN ('numberExchange', 'leadBought')
  `, { reportDate });
  console.log(`\nRanker trips with numberExchange/leadBought on ${reportDate}:`, customerConv);
}

main().catch(console.error);
