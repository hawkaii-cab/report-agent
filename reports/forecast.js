// M3 — AI.FORECAST (built-in TimesFM) projection + expected-range grounding.
// One AI.FORECAST call forecasts all 7 headline series from the IST-day history that
// ENDS the day before reportDate. The horizon-1 point (reportDate itself) is the
// expected-range backtest — "was the actual inside its predicted band?"; horizon 2
// is the 1-day-ahead forward projection. No CREATE MODEL, no connection — built-in.
const { query, addDays } = require('./lib');

// Each headline series as (sid, dt, v) — one daily value per IST day, full history.
// sid matches the report modules' / render.js's seriesKey.
const SERIES_UNION = `
  SELECT 'total_collection' sid, istDate dt, SUM(amount) v
    FROM \`bwi-cabswalle.reporting.v_collection_daily\` GROUP BY istDate
  UNION ALL SELECT 'total_revenue', s.istDate,
    (s.revenue + IFNULL(mw.amount, 0)) / 1.18 + IFNULL(b.booking_revenue, 0) / 1.18 + IFNULL(su.net_revenue, 0) + IFNULL(gt.guaranteed_revenue, 0) / 1.18
    FROM \`bwi-cabswalle.reporting.v_subscription_daily\` s
    -- Membership bought with wallet balance — the same extra subscription term reports/revenue.js
    -- and v_profit_daily carry, so the projection is fitted to the metric it actually forecasts.
    LEFT JOIN \`bwi-cabswalle.reporting.v_membership_wallet_daily\` mw ON s.istDate = mw.istDate
    LEFT JOIN \`bwi-cabswalle.reporting.v_booking_daily\` b ON s.istDate = b.istDate
    LEFT JOIN (
      SELECT istDate, SUM(net_revenue) AS net_revenue
      FROM \`bwi-cabswalle.reporting.v_suvidha_daily\` GROUP BY istDate
    ) su ON s.istDate = su.istDate
    LEFT JOIN (
      SELECT DATE(createdAt, 'Asia/Kolkata') AS istDate, SUM(advanceAmount) AS guaranteed_revenue
      FROM \`bwi-cabswalle.businessDataset.guaranteedTrips\`
      WHERE status = 'completed'
      GROUP BY istDate
    ) gt ON s.istDate = gt.istDate
  UNION ALL SELECT 'subscription_revenue', s.istDate, s.revenue + IFNULL(mw.amount, 0)
    FROM \`bwi-cabswalle.reporting.v_subscription_daily\` s
    LEFT JOIN \`bwi-cabswalle.reporting.v_membership_wallet_daily\` mw ON s.istDate = mw.istDate
  UNION ALL SELECT 'booking_revenue', istDate, booking_revenue / 1.18
    FROM \`bwi-cabswalle.reporting.v_booking_daily\`
  UNION ALL SELECT 'suvidha_total_revenue', istDate, SUM(net_revenue) v
    FROM \`bwi-cabswalle.reporting.v_suvidha_daily\` GROUP BY istDate
  UNION ALL SELECT 'suvidha_taxes_revenue', istDate, net_revenue v
    FROM \`bwi-cabswalle.reporting.v_suvidha_daily\` WHERE grp = 'non_challan'
  UNION ALL SELECT 'suvidha_challan_revenue', istDate, net_revenue v
    FROM \`bwi-cabswalle.reporting.v_suvidha_daily\` WHERE grp = 'challan'
  UNION ALL SELECT 'suvidha_total_collection', istDate, SUM(amount) v
    FROM (
      SELECT istDate, amount FROM \`bwi-cabswalle.reporting.v_collection_daily\` WHERE category = 'suvidha'
      UNION ALL
      SELECT istDate, amount FROM \`bwi-cabswalle.reporting.v_consumption_daily\` WHERE category = 'suvidha'
    ) GROUP BY istDate
  UNION ALL SELECT 'suvidha_refund_requests', istDate, SUM(refund_count) v
    FROM \`bwi-cabswalle.reporting.v_suvidha_refund_daily\` GROUP BY istDate
  UNION ALL SELECT 'suvidha_refund_amount', istDate, SUM(refund_amount) v
    FROM \`bwi-cabswalle.reporting.v_suvidha_refund_daily\` GROUP BY istDate
  UNION ALL SELECT 'onboarded_users', istDate, onboarded_users
    FROM \`bwi-cabswalle.reporting.v_users_daily\`
  UNION ALL SELECT 'premium_users_daily', snapshotDate, premiumDrivers
    FROM \`bwi-cabswalle.businessDataset.DriverDailySnapshot\`
  UNION ALL SELECT 'active_users_daily', istDate, active_drivers
    FROM \`bwi-cabswalle.reporting.v_active_users_daily\`
  UNION ALL SELECT 'active_users_7d', snapshotDate, activeUsers7d
    FROM \`bwi-cabswalle.businessDataset.DriverDailySnapshot\`
  UNION ALL SELECT 'active_users_30d', snapshotDate, activeUsers30d
    FROM \`bwi-cabswalle.businessDataset.DriverDailySnapshot\`
  UNION ALL SELECT 'total_unique_drivers', istDate, total_unique_drivers
    FROM \`bwi-cabswalle.reporting.v_value_provided_daily\`
  UNION ALL SELECT 'unique_customers', istDate, unique_customers
    FROM \`bwi-cabswalle.reporting.v_value_provided_daily\`
  UNION ALL SELECT 'wallet_consumption', istDate, SUM(amount) v
    FROM \`bwi-cabswalle.reporting.v_consumption_daily\`
    WHERE category IN ('booking', 'suvidha', 'others') GROUP BY istDate
  UNION ALL SELECT 'wallet_topup', istDate, amount
    FROM \`bwi-cabswalle.reporting.v_wallet_topup_daily\`
  UNION ALL SELECT 'active_membership', istDate, active_count
    FROM \`bwi-cabswalle.reporting.v_membership_daily\`
  UNION ALL SELECT 'driver_ltv', istDate, ltv
    FROM \`bwi-cabswalle.reporting.v_driver_ltv_daily\`
  UNION ALL SELECT 'daily_arpu', istDate, daily_arpu
    FROM \`bwi-cabswalle.reporting.v_driver_ltv_daily\`
  UNION ALL SELECT 'total_expense', istDate, total_expense
    FROM \`bwi-cabswalle.reporting.v_expense_daily\`
  UNION ALL SELECT 'total_tech_expense', istDate, total_tech_expense
    FROM \`bwi-cabswalle.reporting.v_tech_expense_daily\`
  UNION ALL SELECT 'total_other_expense', istDate, total_other_expense
    FROM \`bwi-cabswalle.reporting.v_other_expense_daily\`
  UNION ALL SELECT 'total_profit', istDate, profit
    FROM \`bwi-cabswalle.reporting.v_profit_daily\`
  UNION ALL SELECT 'lead_revenue', istDate, lead_revenue
    FROM \`bwi-cabswalle.reporting.v_lead_model_daily\``;

const HISTORY_DAYS = 90;   // context window fed to TimesFM
const HORIZON = 2;         // reportDate (grounding) + 1 forward day
const CONFIDENCE = 0.95;   // 95% prediction interval — conservative, few false alarms

// Forecast every headline series. Returns:
//   grounding: { seriesKey: { low, high, expected } }     — the band for reportDate
//   forecast:  { seriesKey: [ { pointDate, value, low, high } ] } — reportDate+1 only
async function buildForecast(reportDate) {
  const start = addDays(reportDate, -HISTORY_DAYS);
  const rows = await query(
    `SELECT sid, CAST(DATE(forecast_timestamp) AS STRING) AS dt,
            forecast_value AS v, prediction_interval_lower_bound AS lo,
            prediction_interval_upper_bound AS hi
     FROM AI.FORECAST(
       (SELECT sid, dt, v FROM (${SERIES_UNION})
        WHERE dt BETWEEN DATE(@start) AND DATE_SUB(DATE(@d), INTERVAL 1 DAY)),
       data_col => 'v', timestamp_col => 'dt', id_cols => ['sid'],
       horizon => ${HORIZON}, confidence_level => ${CONFIDENCE})
     ORDER BY sid, dt`,
    { start, d: reportDate }
  );

  const grounding = {};
  const forecast = {};
  for (const r of rows) {
    // every headline series here is non-negative — clamp the band floor at 0 so a
    // wide 95% interval can't imply negative revenue / negative onboardings.
    const v = Number(r.v);
    const lo = Math.max(0, Number(r.lo));
    const hi = Number(r.hi);
    if (r.dt === reportDate) {
      grounding[r.sid] = { low: lo, high: hi, expected: v };
    } else if (r.dt > reportDate) {
      (forecast[r.sid] = forecast[r.sid] || []).push(
        { pointDate: r.dt, value: v, low: lo, high: hi });
    }
  }
  return { grounding, forecast };
}

module.exports = { buildForecast };
