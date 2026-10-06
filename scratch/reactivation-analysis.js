const fs = require('fs');
const { query, istDateString, weekStartMonday } = require('../reports/lib');

const reportDate = process.env.REPORT_DATE || istDateString();
const weekStart = weekStartMonday(reportDate);

const sql = `
WITH params AS (
  SELECT DATE(@weekStart) AS week_start, DATE(@reportDate) AS report_date
), app_events AS (
  SELECT driverId, DATE(createdAt, 'Asia/Kolkata') AS event_date, 'app_activity' AS action
  FROM \`bwi-cabswalle.production.driverAppScreenCountEvents\`
  WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_SUB((SELECT week_start FROM params), INTERVAL 30 DAY) AND (SELECT report_date FROM params)
  UNION ALL
  SELECT driverId, DATE(createdAt, 'Asia/Kolkata'), 'app_activity'
  FROM \`bwi-cabswalle.production.driverAppScreenTimeEvents\`
  WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_SUB((SELECT week_start FROM params), INTERVAL 30 DAY) AND (SELECT report_date FROM params)
  UNION ALL
  SELECT driverId, DATE(createdAt, 'Asia/Kolkata'), 'app_activity'
  FROM \`bwi-cabswalle.production.newFlowUsage\`
  WHERE DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_SUB((SELECT week_start FROM params), INTERVAL 30 DAY) AND (SELECT report_date FROM params)
), wallet_events AS (
  SELECT w.driverId, DATE(w.createdAt, 'Asia/Kolkata') AS event_date, 'wallet_recharge' AS action
  FROM \`bwi-cabswalle.businessDataset.Wallet\` w
  WHERE w.type = 'credit' AND w.category = 'walletTopUp'
    AND DATE(w.createdAt, 'Asia/Kolkata') BETWEEN (SELECT week_start FROM params) AND (SELECT report_date FROM params)
    AND NOT IFNULL(w.driverId IN (SELECT driverId FROM \`bwi-cabswalle.businessDataset.TestingDriverId\` WHERE driverId IS NOT NULL), FALSE)
), membership_events AS (
  SELECT t.partnerId AS driverId, t.createdAt AS event_date, 'membership_recharge' AS action
  FROM \`bwi-cabswalle.production.driverWalletTransactions\` t
  WHERE t.type = 'debit' AND t.createdAt BETWEEN (SELECT week_start FROM params) AND (SELECT report_date FROM params)
    AND NOT IFNULL(t.partnerId IN (SELECT driverId FROM \`bwi-cabswalle.businessDataset.TestingDriverId\` WHERE driverId IS NOT NULL), FALSE)
    AND (REGEXP_CONTAINS(TRIM(t.msg), r'(?i)^membership(\s+purchase)?(\s+\(\s*\d+\s*days?\s*\))?$')
      OR (LOWER(t.msg) LIKE '%member%' AND STRPOS(t.msg, '+91') = 0
        AND LOWER(t.msg) NOT LIKE '%another number%' AND LOWER(t.msg) NOT LIKE '%this no%'
        AND LOWER(t.msg) NOT LIKE '%this number%' AND LOWER(t.msg) NOT LIKE '%transfer from membership%'
        AND LOWER(t.msg) NOT LIKE '%bonus%'))
  UNION ALL
  SELECT p.driverId, DATE(p.createdAt, 'Asia/Kolkata'), 'membership_recharge'
  FROM \`bwi-cabswalle.businessDataset.Payments\` p
  WHERE p.category = 'subscription' AND p.driverId IS NOT NULL
    AND DATE(p.createdAt, 'Asia/Kolkata') BETWEEN (SELECT week_start FROM params) AND (SELECT report_date FROM params)
    AND NOT IFNULL(p.driverId IN (SELECT driverId FROM \`bwi-cabswalle.businessDataset.TestingDriverId\` WHERE driverId IS NOT NULL), FALSE)
), all_events AS (
  SELECT * FROM app_events
  UNION ALL SELECT * FROM wallet_events
  UNION ALL SELECT * FROM membership_events
), week_events AS (
  SELECT * FROM all_events WHERE event_date BETWEEN (SELECT week_start FROM params) AND (SELECT report_date FROM params)
), first_reactivation AS (
  SELECT driverId, MIN(event_date) AS reactivation_date FROM week_events WHERE driverId IS NOT NULL GROUP BY driverId
), actions AS (
  SELECT f.driverId, f.reactivation_date, STRING_AGG(DISTINCT e.action, ', ' ORDER BY e.action) AS action_types
  FROM first_reactivation f JOIN week_events e USING (driverId)
  WHERE e.event_date = f.reactivation_date GROUP BY f.driverId, f.reactivation_date
), checked AS (
  SELECT a.*, COUNT(p.driverId) AS prior_app_events, COUNT(q.driverId) AS prior_qualifying_events
  FROM actions a
  LEFT JOIN app_events p ON p.driverId = a.driverId
    AND p.event_date BETWEEN DATE_SUB(a.reactivation_date, INTERVAL 30 DAY) AND DATE_SUB(a.reactivation_date, INTERVAL 1 DAY)
  LEFT JOIN all_events q ON q.driverId = a.driverId
    AND q.event_date BETWEEN DATE_SUB(a.reactivation_date, INTERVAL 30 DAY) AND DATE_SUB(a.reactivation_date, INTERVAL 1 DAY)
  GROUP BY a.driverId, a.reactivation_date, a.action_types
)
SELECT driverId, CAST(reactivation_date AS STRING) AS reactivation_date, action_types,
  prior_app_events, prior_qualifying_events,
  prior_app_events = 0 AS confirmed_no_app_activity_30d,
  prior_qualifying_events = 0 AS confirmed_no_qualifying_activity_30d
FROM checked
WHERE prior_app_events = 0
ORDER BY reactivation_date, driverId`;

query(sql, { weekStart, reportDate }).then((rows) => {
  const counts = { total: rows.length, app_activity: 0, wallet_recharge: 0, membership_recharge: 0 };
  for (const row of rows) {
    for (const action of Object.keys(counts).slice(1)) {
      if (row.action_types.includes(action)) counts[action]++;
    }
  }
  console.log(JSON.stringify({ weekStart, reportDate, ...counts }, null, 2));
  const header = 'driver_id\treactivation_date\taction_types\tprior_app_events\tprior_qualifying_events\tconfirmed_no_app_activity_30d\tconfirmed_no_qualifying_activity_30d\n';
  const body = rows.map((row) => [row.driverId, row.reactivation_date, row.action_types, row.prior_app_events,
    row.prior_qualifying_events, row.confirmed_no_app_activity_30d, row.confirmed_no_qualifying_activity_30d].join('\t')).join('\n');
  fs.mkdirSync('out', { recursive: true });
  fs.writeFileSync(`out/reactivated-drivers-${reportDate}.tsv`, header + body + '\n');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});