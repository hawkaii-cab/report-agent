const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { query, yesterdayIST, addDays, monthStart } = require('../reports/lib');

const reportDate = yesterdayIST();
const mStart = monthStart(reportDate);
const d7 = addDays(reportDate, -6);

async function main() {
  // Check per-driver MTD notification distribution
  const rows = await query(`
    SELECT
      driverId,
      COUNTIF(DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
              AND eventName = 'notificationDelivered') AS notifs_mtd,
      COUNTIF(DATE(createdAt, 'Asia/Kolkata') = @reportDate
              AND eventName = 'notificationDelivered') AS notifs_day
    FROM \`bwi-cabswalle.production.conversions\`
    WHERE driverId IS NOT NULL
      AND DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
    GROUP BY driverId
    ORDER BY notifs_mtd DESC
    LIMIT 30
  `, { mStart, reportDate });

  console.log(`Top 30 drivers by MTD notifs (mStart=${mStart}, reportDate=${reportDate}):`);
  rows.forEach((r, i) => {
    console.log(`  #${i+1} ${r.driverId.slice(0,12)}  MTD=${r.notifs_mtd}  today=${r.notifs_day}`);
  });

  // Summary stats
  const stats = await query(`
    WITH dc AS (
      SELECT
        driverId,
        COUNTIF(eventName = 'notificationDelivered') AS notifs
      FROM \`bwi-cabswalle.production.conversions\`
      WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN @mStart AND @reportDate
        AND driverId IS NOT NULL
      GROUP BY driverId
    )
    SELECT
      COUNT(*) AS total_drivers,
      SUM(notifs) AS total_notifs,
      MAX(notifs) AS max_notifs,
      AVG(notifs) AS avg_notifs,
      STDDEV(notifs) AS stddev_notifs
    FROM dc
  `, { mStart, reportDate });

  console.log('\nSummary stats:', stats[0]);
}

main().catch(console.error);
