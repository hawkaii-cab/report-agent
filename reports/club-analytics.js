const { query, weekStartMonday, monthStart, addDays, addMonths } = require('./lib');

const REPORT_NAME = 'club_analytics';

// Every metric this section reports, with the render label + which section it belongs to.
// Each is emitted three times (prev day / current week / current month) — the metricKey
// suffix (_prev/_week/_month) is the join handle the renderer reads.
const DEFS = [
  { key: 'member',            label: 'Member Requests',      section: 'request_bifurcation' },
  { key: 'nonmember',         label: 'Non-Member Requests',  section: 'request_bifurcation' },

  { key: 'payment_initiated', label: 'Payment Initiated',    section: 'funnel' },
  { key: 'pending',           label: 'Pending',              section: 'funnel' },
  { key: 'started',           label: 'Started',              section: 'funnel' },
  { key: 'completed',         label: 'Completed',            section: 'funnel' },
  { key: 'cancelled',         label: 'Cancelled',            section: 'funnel' },

  { key: 'plan_12h',          label: '12 Hours',             section: 'plan_bifurcation' },
  { key: 'plan_24h',          label: '24 Hours',             section: 'plan_bifurcation' },
];

async function build(reportDate) {
  const wStart = weekStartMonday(reportDate);
  const wEnd = addDays(wStart, 6);
  const mStart = monthStart(reportDate);
  const mEnd = addDays(addMonths(mStart, 1), -1);

  // The view is grouped one row per IST created-day; every column is a plain COUNTIF,
  // so a day/week/month total is just a conditional SUM of those daily counts.
  const selectParts = [];
  DEFS.forEach(({ key }) => {
    selectParts.push(`SUM(IF(created_at = @reportDate, ${key}, 0)) AS ${key}_prev`);
    selectParts.push(`SUM(IF(created_at BETWEEN @wStart AND @wEnd, ${key}, 0)) AS ${key}_week`);
    selectParts.push(`SUM(IF(created_at BETWEEN @mStart AND @mEnd, ${key}, 0)) AS ${key}_month`);
  });
  const sql =
    `SELECT\n  ${selectParts.join(',\n  ')}\n` +
    `FROM \`bwi-cabswalle.reporting.v_club_requests_combined\``;

  let r = {};
  try {
    const rows = await query(sql, { reportDate, wStart, wEnd, mStart, mEnd });
    if (rows && rows.length > 0) r = rows[0];
  } catch (e) {
    console.error(`  club_analytics — query failed: ${e.message}`);
  }

  // Check-in distribution — a snapshot bucketed by scheduled check-in date relative to
  // reportDate ("today"). Unlike the counts above this depends on reportDate at query time
  // (not a per-created-day rollup), so it's computed directly from the base table.
  // Only active/successful requests are counted — cancelled/refunded check-ins can't happen.
  let ci = {};
  try {
    const rows = await query(
      `SELECT
         COUNTIF(DATE(checkInDate, 'Asia/Kolkata') = DATE(@reportDate)) AS checkin_today,
         COUNTIF(DATE(checkInDate, 'Asia/Kolkata') = DATE_ADD(DATE(@reportDate), INTERVAL 1 DAY)) AS checkin_tomorrow,
         COUNTIF(DATE(checkInDate, 'Asia/Kolkata') > DATE_ADD(DATE(@reportDate), INTERVAL 1 DAY)) AS checkin_future
       FROM \`bwi-cabswalle.businessDataset.ClubRequests\`
       WHERE status IN ('paymentInitiated', 'pending', 'started', 'completed')`,
      { reportDate }
    );
    if (rows && rows.length > 0) ci = rows[0];
  } catch (e) {
    console.error(`  club_analytics (check-in) — query failed: ${e.message}`);
  }

  const metrics = [];
  DEFS.forEach((d, idx) => {
    ['prev', 'week', 'month'].forEach((timeframe) => {
      metrics.push({
        reportName: REPORT_NAME,
        section: d.section,
        metricKey: `${d.key}_${timeframe}`,
        metricLabel: d.label,
        value: Number(r[`${d.key}_${timeframe}`] || 0),
        priorValue: idx + 1, // rank — keeps a stable display order (mirrors guaranteed_trips)
        pctDelta: null,
        unit: 'count',
        insightText: null,
      });
    });
  });

  // Check-in distribution — single snapshot counts (no prev/week/month framing).
  const CHECKIN = [
    { key: 'checkin_today',    label: "Today's Check-ins" },
    { key: 'checkin_tomorrow', label: "Tomorrow's Check-ins" },
    { key: 'checkin_future',   label: 'Future Check-ins' },
  ];
  CHECKIN.forEach((c, idx) => {
    metrics.push({
      reportName: REPORT_NAME,
      section: 'checkin_schedule',
      metricKey: c.key,
      metricLabel: c.label,
      value: Number(ci[c.key] || 0),
      priorValue: idx + 1,
      pctDelta: null,
      unit: 'count',
      insightText: null,
    });
  });

  return { metrics, series: [] };
}

module.exports = { REPORT_NAME, build };
