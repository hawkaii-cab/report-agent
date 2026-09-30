const { query } = require('../reports/lib');

async function inspectTables() {
  const tables = [
    { ds: 'ranker', t: 'algoEvents' },
    { ds: 'ranker', t: 'apiCalls' },
    { ds: 'production', t: 'conversions' }
  ];

  for (const item of tables) {
    try {
      const cols = await query(`
        SELECT column_name, data_type 
        FROM \`bwi-cabswalle.${item.ds}.INFORMATION_SCHEMA.COLUMNS\`
        WHERE table_name = '${item.t}'
      `);
      console.log(`\n================ ${item.ds}.${item.t} Columns (${cols.length}) ================`);
      console.log(cols.map(c => `${c.column_name}: ${c.data_type}`).join('\n'));

      const sample = await query(`
        SELECT * 
        FROM \`bwi-cabswalle.${item.ds}.${item.t}\`
        LIMIT 2
      `);
      console.log(`\nSample row from ${item.ds}.${item.t}:`);
      console.log(JSON.stringify(sample, null, 2));
    } catch (e) {
      console.error(`Error on ${item.ds}.${item.t}:`, e.message);
    }
  }
}

inspectTables();
