const { query } = require('./reports/lib');
(async () => {
  // request_count per service from the view, FY-to-date
  const v = await query(
    "SELECT service, SUM(request_count) reqs FROM `bwi-cabswalle.reporting.v_suvidha_per_service_daily` " +
    "WHERE istDate BETWEEN DATE('2025-04-01') AND DATE('2026-06-24') GROUP BY 1 ORDER BY reqs DESC");
  console.log('=== v_suvidha_per_service_daily request_count by service (FY) ===');
  console.log(JSON.stringify(v, null, 2));

  // completedAt null rate per source table
  const tables = {
    border_tax:'SuvidhaBorderTax', puc:'SuvidhaPuc', state_tax:'SuvidhaStateTax',
    state_tax_check:'SuvidhaStateTaxCheck', challan_requests:'SuvidhaChallanRequests', challan_check:'SuvidhaChallanCheck'
  };
  console.log('\n=== source table completedAt null counts ===');
  for (const [svc,t] of Object.entries(tables)) {
    const [r] = await query("SELECT COUNT(*) total, COUNTIF(completedAt IS NULL) nulls FROM `bwi-cabswalle.businessDataset."+t+"`");
    console.log(`${svc.padEnd(18)} total=${r.total} nullCompletedAt=${r.nulls}`);
  }
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
