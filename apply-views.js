const fs = require('fs');
const { BigQuery } = require('@google-cloud/bigquery');
const bq = new BigQuery();

async function applyView(file) {
  const query = fs.readFileSync(file, 'utf8');
  console.log(`Applying view from ${file}...`);
  try {
    const [job] = await bq.createQueryJob({ query });
    await job.getQueryResults();
    console.log(`Successfully applied ${file}`);
  } catch (err) {
    console.error(`Failed to apply ${file}:`, err.message);
  }
}

(async () => {
  await applyView('./reports/sql/v_suvidha_daily.sql');
  await applyView('./reports/sql/v_suvidha_per_service_daily.sql');
})();
