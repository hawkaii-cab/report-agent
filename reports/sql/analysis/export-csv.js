// Run any .sql file in this folder and write the result to out/<name>.csv.
//
//   node reports/sql/analysis/export-csv.js lead_purchase_routes
//
// Ad-hoc analysis only — these queries are plain SELECTs, never CREATE OR REPLACE VIEW,
// so reports/run.js applyViews() does not touch this folder.
const fs = require('fs');
const path = require('path');
const { query } = require('../../lib');

const name = (process.argv[2] || '').replace(/\.sql$/, '');
if (!name) {
  console.error('usage: node reports/sql/analysis/export-csv.js <sql-file-name>');
  process.exit(1);
}

const sqlPath = path.join(__dirname, `${name}.sql`);
const outPath = path.join(__dirname, '..', '..', '..', 'out', `${name}.csv`);

// BigQuery hands DATE/TIMESTAMP back as {value: '...'} wrappers and BigQueryInt as objects —
// flatten those before they stringify as '[object Object]' in the CSV.
const scalar = (v) => {
  if (v == null) return '';
  if (typeof v === 'object') return v.value != null ? String(v.value) : String(v);
  return String(v);
};

// RFC 4180: quote when the cell contains a comma, quote or newline; double any inner quote.
const cell = (v) => {
  const s = scalar(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

query(fs.readFileSync(sqlPath, 'utf8'))
  .then((rows) => {
    if (!rows.length) {
      console.error('no rows — nothing written');
      process.exit(1);
    }
    const cols = Object.keys(rows[0]);
    const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, csv + '\n', 'utf8');
    console.log(`${rows.length} rows -> ${outPath}`);
  })
  .catch((e) => {
    console.error('query failed:', e.message);
    process.exit(1);
  });
