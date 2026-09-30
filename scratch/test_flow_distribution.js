// Quick smoke-test for flow-distribution.js build()
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

const { build, REPORT_NAME } = require('../reports/flow-distribution');
const { yesterdayIST } = require('../reports/lib');

async function main() {
  const reportDate = process.env.REPORT_DATE || yesterdayIST();
  console.log(`\n=== ${REPORT_NAME} build() smoke test — ${reportDate} ===\n`);
  try {
    const { metrics, series } = await build(reportDate);
    console.log(`Metrics: ${metrics.length}`);
    console.log(`Series:  ${series.length}`);

    // Print headlines
    const headlines = metrics.filter(m => m.section === 'headline');
    console.log('\n--- HEADLINE ---');
    headlines.forEach(m => {
      const val = m.unit === 'pct' ? (Number(m.value)||0).toFixed(1) + '%' : String(Math.round(m.value||0));
      console.log(`  ${m.metricKey.padEnd(26)} = ${val}`);
    });

    // Print funnel
    const funnel = metrics.filter(m => m.section === 'funnel' && m.metricKey.endsWith('_prev'));
    console.log('\n--- FUNNEL (today) ---');
    funnel.forEach(m => console.log(`  ${m.metricLabel.padEnd(28)} ${String(Math.round(m.value||0)).padStart(8)}`));

    // Print rounds
    const rounds = metrics.filter(m => m.section === 'rounds').filter(m => m.metricKey.startsWith('fd_r_matched'));
    console.log('\n--- ROUNDS (matched pool) ---');
    rounds.forEach(m => console.log(`  ${m.metricLabel.padEnd(36)} ${String(Math.round(m.value||0)).padStart(6)}`));

    // Print fairness
    const fairness = metrics.filter(m => m.section === 'fairness');
    console.log('\n--- FAIRNESS ---');
    fairness.forEach(m => {
      const val = m.unit === 'pct' ? (Number(m.value)||0).toFixed(1) + '%' : (Number(m.value)||0).toFixed(3);
      console.log(`  ${m.metricKey.padEnd(30)} ${val}`);
    });

    // Print route supply count
    const routes = metrics.filter(m => m.section === 'route_supply' && m.metricKey === 'fd_route_trip_count');
    console.log(`\n--- ROUTE SUPPLY (${routes.length} routes) ---`);
    routes.slice(0, 5).forEach(m => console.log(`  ${m.metricLabel.padEnd(50)} trips=${Math.round(m.value)}`));

    // Print needs attention
    const unconv = metrics.filter(m => m.section === 'needs_attention' && m.metricKey === 'fd_unconverted_trip');
    const unreach = metrics.filter(m => m.section === 'needs_attention' && m.metricKey === 'fd_unreached_driver');
    console.log(`\n--- NEEDS ATTENTION ---`);
    console.log(`  Unconverted trips: ${unconv.length}`);
    console.log(`  Unreached drivers: ${unreach.length}`);

    console.log(`\n✅ smoke test PASSED`);
  } catch (e) {
    console.error('❌ ERROR:', e.message || e);
    process.exit(1);
  }
}
main();
