const { query } = require('./reports/lib');

const q = `
CREATE OR REPLACE VIEW \`bwi-cabswalle.reporting.v_guaranteed_booking_routes_combined\` AS
SELECT
  CONCAT(
    selectedRoutesId[SAFE_OFFSET(0)].pickupCity,
    ' - ',
    selectedRoutesId[SAFE_OFFSET(0)].dropCity
  ) AS route,
  COUNTIF(DATE(createdAt, 'Asia/Kolkata') = DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 1 DAY)) AS prev_day_count,
  COUNTIF(DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)) AND DATE_ADD(DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), WEEK(MONDAY)), INTERVAL 6 DAY)) AS this_week_count,
  COUNTIF(DATE(createdAt, 'Asia/Kolkata') BETWEEN DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH) AND LAST_DAY(CURRENT_DATE('Asia/Kolkata'), MONTH)) AS this_month_count
FROM \`bwi-cabswalle.production.driverGuaranteedTripRoute\`
WHERE DATE(createdAt, 'Asia/Kolkata') >= DATE_TRUNC(CURRENT_DATE('Asia/Kolkata'), MONTH)
GROUP BY route
ORDER BY this_month_count DESC
LIMIT 25;
`;

async function main() {
  try {
    console.log("Creating view...");
    await query(q);
    console.log("View created successfully.");
  } catch (err) {
    console.error("Error creating view:", err);
  }
}

main();
