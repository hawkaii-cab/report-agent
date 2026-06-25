const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'value_drivers';

// All 7 Suvidha source tables as (driverId, istDate) — matches the suvidha_count CTE in
// v_value_provided_daily. Used to find returning drivers among a given day's Suvidha users.
const SUVIDHA_UNION =
  "SELECT driverId, DATE(createdAt,'Asia/Kolkata') AS d FROM ( " +
  "  SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaBorderTax` " +
  "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaStateTaxCheck` " +
  "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaStateTax` " +
  "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaRcMobileUpdate` " +
  "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaPuc` " +
  "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaChallanCheck` " +
  "  UNION ALL SELECT driverId, createdAt FROM `bwi-cabswalle.businessDataset.SuvidhaChallanRequests` " +
  ")";

// Of the drivers who used any Suvidha service on @d, how many had ALSO used Suvidha in the
// prior 30 days, prior 90 days, or ever before @d (i.e. returning / repeat drivers).
// Windows exclude @d itself, so a first-time driver counts in none of the three.
async function repeatDriverCounts(d) {
  const [r] = await query(
    'WITH suvidha AS (' + SUVIDHA_UNION + '), ' +
    '  today AS (SELECT DISTINCT driverId FROM suvidha WHERE d = DATE(@d)) ' +
    'SELECT ' +
    '  (SELECT COUNT(DISTINCT t.driverId) FROM today t WHERE EXISTS ' +
    '     (SELECT 1 FROM suvidha s WHERE s.driverId = t.driverId AND s.d BETWEEN DATE_SUB(DATE(@d), INTERVAL 30 DAY) AND DATE_SUB(DATE(@d), INTERVAL 1 DAY))) AS repeat_30d, ' +
    '  (SELECT COUNT(DISTINCT t.driverId) FROM today t WHERE EXISTS ' +
    '     (SELECT 1 FROM suvidha s WHERE s.driverId = t.driverId AND s.d BETWEEN DATE_SUB(DATE(@d), INTERVAL 90 DAY) AND DATE_SUB(DATE(@d), INTERVAL 1 DAY))) AS repeat_90d, ' +
    '  (SELECT COUNT(DISTINCT t.driverId) FROM today t WHERE EXISTS ' +
    '     (SELECT 1 FROM suvidha s WHERE s.driverId = t.driverId AND s.d < DATE(@d))) AS repeat_lifetime',
    { d });
  return {
    suvidha_repeat_drivers_30d: Number(r.repeat_30d || 0),
    suvidha_repeat_drivers_90d: Number(r.repeat_90d || 0),
    suvidha_repeat_drivers_lifetime: Number(r.repeat_lifetime || 0),
  };
}

async function build(reportDate) {
  const prior = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(istDate AS STRING) AS istDate, ' +
    'b2b_drivers_count, unique_suvidha_drivers, b2c_drivers_count, unique_customers, total_unique_drivers ' +
    'FROM `bwi-cabswalle.reporting.v_value_provided_daily` ' +
    'WHERE istDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const findFor = (ds) => rows.find((r) => r.istDate === ds) || {
    b2b_drivers_count: 0,
    unique_suvidha_drivers: 0,
    b2c_drivers_count: 0,
    unique_customers: 0,
    total_unique_drivers: 0
  };

  const cur = findFor(reportDate);
  const prev = findFor(prior);

  const defs = [
    { section: 'headline',  key: 'total_unique_drivers',    label: 'Driver Value',     valKey: 'total_unique_drivers' },
    { section: 'breakdown', key: 'b2c_drivers_count',       label: 'B2C Value',                valKey: 'b2c_drivers_count' },
    { section: 'breakdown', key: 'b2b_drivers_count',       label: 'B2B Value',                valKey: 'b2b_drivers_count' },
    { section: 'breakdown', key: 'unique_suvidha_drivers',  label: 'Suvidha Value',            valKey: 'unique_suvidha_drivers' },
    { section: 'summary',   key: 'unique_customers',        label: 'Value Customers (Phone Exchanged)', valKey: 'unique_customers' },
  ];

  const metrics = defs.map((d) => {
    const value = Number(cur[d.valKey] || 0);
    const priorValue = Number(prev[d.valKey] || 0);
    return {
      reportName: REPORT_NAME,
      section: d.section,
      metricKey: d.key,
      metricLabel: d.label,
      value,
      priorValue,
      pctDelta: pctDelta(value, priorValue),
      unit: 'count',
      insightText: null
    };
  });

  // Returning-driver KPIs — of each day's unique Suvidha drivers, how many are repeat users
  // (prior 30d / 90d / lifetime). Computed for all 7 days in the window (so the section can
  // trend them); reportDate drives the KPI value, prior day the day-over-day delta.
  const repeatDays = [];
  for (let i = 6; i >= 0; i--) repeatDays.push(addDays(reportDate, -i));
  const repeatList = await Promise.all(repeatDays.map((d) => repeatDriverCounts(d)));
  const repeatByDate = {};
  repeatDays.forEach((d, idx) => { repeatByDate[d] = repeatList[idx]; });
  const repeatCur = repeatByDate[reportDate];
  const repeatPrev = repeatByDate[prior];
  const repeatDefs = [
    { key: 'suvidha_repeat_drivers_30d', label: 'Repeat (Last 30 Days)' },
    { key: 'suvidha_repeat_drivers_90d', label: 'Repeat (Last 90 Days)' },
    { key: 'suvidha_repeat_drivers_lifetime', label: 'Repeat (Lifetime)' },
  ];
  for (const d of repeatDefs) {
    const value = repeatCur[d.key];
    const priorValue = repeatPrev[d.key];
    metrics.push({
      reportName: REPORT_NAME, section: 'breakdown', metricKey: d.key, metricLabel: d.label,
      value, priorValue, pctDelta: pctDelta(value, priorValue), unit: 'count', insightText: null,
    });
  }

  const series = [];
  for (const ds of repeatDays) {
    for (const d of repeatDefs) {
      series.push({ reportName: REPORT_NAME, seriesKey: d.key, pointDate: ds, value: repeatByDate[ds][d.key] });
    }
  }
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    const row = findFor(ds);
    for (const d of defs) {
      series.push({
        reportName: REPORT_NAME,
        seriesKey: d.key,
        pointDate: ds,
        value: Number(row[d.valKey] || 0)
      });
    }
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
