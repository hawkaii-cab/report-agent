const { query } = require('../reports/lib');

async function check() {
  const datasets = ['production', 'Ranker', 'ranker', 'businessDataset'];
  for (const ds of datasets) {
    try {
      const rows = await query(`
        SELECT table_name 
        FROM \`bwi-cabswalle.${ds}.INFORMATION_SCHEMA.TABLES\`
      `);
      console.log(`\n=== DATASET: ${ds} ===`);
      console.log(rows.map(r => r.table_name).sort().join('\n'));
    } catch (e) {
      console.log(`Dataset ${ds} error: ${e.message}`);
    }
  }
}

check();
