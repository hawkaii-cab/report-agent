const { query } = require('../reports/lib');

const sql = `
WITH onboarded AS (
  SELECT driverId
  FROM bwi-cabswalle.businessDataset.drivers
  WHERE DATE(onboardedAt, 'Asia/Kolkata') = DATE '2026-09-30'
), membership_buyers AS (
  SELECT driverId
  FROM bwi-cabswalle.businessDataset.Payments
  WHERE category = 'subscription'
    AND driverId IS NOT NULL
    AND DATE(createdAt, 'Asia/Kolkata') = DATE '2026-09-30'

  UNION DISTINCT

  SELECT t.partnerId AS driverId
  FROM bwi-cabswalle.production.driverWalletTransactions t
  WHERE t.type = 'debit'
    AND t.createdAt = DATE '2026-09-30'
    AND (
      REGEXP_CONTAINS(TRIM(t.msg), r'(?i)^membership(\\s+purchase)?(\\s+\\(\\s*\\d+\\s*days?\\s*\\))?$')
      OR (
        LOWER(t.msg) LIKE '%member%'
        AND STRPOS(t.msg, '+91') = 0
        AND LOWER(t.msg) NOT LIKE '%another number%'
        AND LOWER(t.msg) NOT LIKE '%this no%'
        AND LOWER(t.msg) NOT LIKE '%this number%'
        AND LOWER(t.msg) NOT LIKE '%transfer from membership%'
        AND LOWER(t.msg) NOT LIKE '%bonus%'
      )
    )
    AND NOT IFNULL(
      t.partnerId IN (
        SELECT driverId
        FROM bwi-cabswalle.businessDataset.TestingDriverId
        WHERE driverId IS NOT NULL
      ),
      FALSE
    )
)
SELECT DISTINCT o.driverId
FROM onboarded o
JOIN membership_buyers m USING (driverId)
ORDER BY o.driverId
`;

query(sql).then(rows => console.log(JSON.stringify(rows, null, 2))).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
