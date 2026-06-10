const { query } = require('./reports/lib');

async function main() {
  try {
    const rows = await query(`
      SELECT column_name, data_type 
      FROM \`bwi-cabswalle.businessDataset.INFORMATION_SCHEMA.COLUMNS\` 
      WHERE table_name = 'guaranteedTrips'
    `);
    console.log(rows);
  } catch(e) {
    console.error(e);
  }
}
main();
