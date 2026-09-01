const { query, addDays, pctDelta } = require('./lib');

const REPORT_NAME = 'active_users';

async function build(reportDate) {
  const priorDay = addDays(reportDate, -1);
  const windowStart = addDays(reportDate, -6);

  const rows = await query(
    'SELECT CAST(snapshotDate AS STRING) AS snapshotDate, activeToday, activeUsers7d, activeUsers30d ' +
    'FROM `bwi-cabswalle.businessDataset.DriverDailySnapshot` ' +
    'WHERE snapshotDate BETWEEN DATE(@start) AND DATE(@d)',
    { start: windowStart, d: reportDate }
  );

  const getRow = (ds) => rows.find((r) => r.snapshotDate === ds) || {};
  
  // Headline Metrics (Daily, 7d, 30d) for reportDate vs priorDay
  const curDaily = Number(getRow(reportDate).activeToday || 0);
  const prevDaily = Number(getRow(priorDay).activeToday || 0);
  
  const cur7 = Number(getRow(reportDate).activeUsers7d || 0);
  const prev7 = Number(getRow(priorDay).activeUsers7d || 0);
  
  const cur30 = Number(getRow(reportDate).activeUsers30d || 0);
  const prev30 = Number(getRow(priorDay).activeUsers30d || 0);

  const metrics = [
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'active_users_daily',
      metricLabel: 'Daily Active Users', value: curDaily, priorValue: prevDaily,
      pctDelta: pctDelta(curDaily, prevDaily), unit: 'count', insightText: null },
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'active_users_7d',
      metricLabel: 'Active Users (7 days)', value: cur7, priorValue: prev7,
      pctDelta: pctDelta(cur7, prev7), unit: 'count', insightText: null },
    { reportName: REPORT_NAME, section: 'headline', metricKey: 'active_users_30d',
      metricLabel: 'Active Users (30 days)', value: cur30, priorValue: prev30,
      pctDelta: pctDelta(cur30, prev30), unit: 'count', insightText: null },
  ];

  // Series points for daily, 7-day and 30-day active users trends
  const series = [];
  for (let i = 6; i >= 0; i--) {
    const ds = addDays(reportDate, -i);
    const dayData = getRow(ds);
    series.push({
      reportName: REPORT_NAME,
      seriesKey: 'active_users_daily',
      pointDate: ds,
      value: Number(dayData.activeToday || 0)
    });
    series.push({
      reportName: REPORT_NAME,
      seriesKey: 'active_users_7d',
      pointDate: ds,
      value: Number(dayData.activeUsers7d || 0)
    });
    series.push({
      reportName: REPORT_NAME,
      seriesKey: 'active_users_30d',
      pointDate: ds,
      value: Number(dayData.activeUsers30d || 0)
    });
  }

  return { metrics, series };
}

module.exports = { REPORT_NAME, build };
