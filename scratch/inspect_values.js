const { query } = require('../reports/lib');

async function inspectValues() {
  try {
    const events = await query(`
      SELECT eventName, count(*) as cnt 
      FROM \`bwi-cabswalle.production.conversions\` 
      GROUP BY eventName
    `);
    console.log('conversions eventNames:', events);

    const channels = await query(`
      SELECT channel, count(*) as cnt 
      FROM \`bwi-cabswalle.production.conversions\` 
      GROUP BY channel
    `);
    console.log('conversions channels:', channels);

    const models = await query(`
      SELECT modelVersion, count(*) as cnt 
      FROM \`bwi-cabswalle.ranker.algoEvents\` 
      GROUP BY modelVersion
    `);
    console.log('algoEvents modelVersions:', models);

    const apiModels = await query(`
      SELECT modelVersion, count(*) as cnt 
      FROM \`bwi-cabswalle.ranker.apiCalls\` 
      GROUP BY modelVersion
    `);
    console.log('apiCalls modelVersions:', apiModels);
  } catch (e) {
    console.error('Error inspecting values:', e);
  }
}

inspectValues();
