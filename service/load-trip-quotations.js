// Load per-trip quotation stats into `bwi-cabswalle.reporting.TripQuotations`.
//
// TWO MODES, and they behave very differently — pick deliberately:
//
//   npm run load:quotations -- <path-to-csv>              CSV  -> REPLACES the whole table
//   npm run load:quotations -- --table <dataset.table>    table -> ADDS ONLY MISSING tripIds
//
//   QUOTATIONS_CSV=/path/to/file.csv npm run load:quotations
//   QUOTATIONS_DRY=true npm run load:quotations -- ...    validate / plan, write nothing
//
// Expected CSV header, exactly: tripId,maxQut,minQut,avgQut
// A source table must expose those same four columns.
//
// ⚠ CSV mode is WRITE_TRUNCATE — the table is REPLACED, not appended. That is deliberate for a full
// dump, and makes re-running the same file idempotent.
//
// ⚠ --table mode is INSERT-MISSING-ONLY. A tripId that already has a row is left completely
// untouched — existing values are never overwritten, even where the two sources disagree. This is
// what you want when a newer bulk table has broader coverage but is NOT a superset: merging
// testing1.qut_trip_stats (436,216 trips) preserved 1,936 trips that only the earlier CSV had,
// 1,932 of them in 2026-07, where replacing outright would have cut that month's coverage from
// 91.7% to 55.9%. Re-running is idempotent — the second run finds nothing missing.
// Values are inserted AS-IS: no outlier filtering. The source contains implausible amounts
// (8 trips above Rs 10 crore, max Rs 54,84,85,45,45,454; 486 below Rs 100), which will skew any
// average or chart built on these columns. Filter downstream if that matters.
//
// ⚠ WHY `reporting.` AND NOT `businessDataset.`: businessDataset tables are owned by the Firestore
// sync in bwi-cabswalle/functions/process/bigQuerySync.js. This table is hand-loaded, so it lives in
// the repo-owned reporting dataset where a future sync cannot collide with it. If the app team ever
// syncs quotations natively, point reports/sql/analysis/b2c_trips_monthly.sql at that table and
// delete this one.
//
// Consumed by reports/sql/analysis/b2c_trips_monthly.sql -> npm run sheet:b2c-trips.
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env"), quiet: true });
const fs = require("fs");
const path = require("path");
const { BigQuery } = require("@google-cloud/bigquery");

const PROJECT_ID = "bwi-cabswalle";
const LOCATION = "US";
const DATASET = "reporting";
const TABLE = "TripQuotations";
const KEY_FILE = path.join(__dirname, "..", "partnersdb-service-account.json");
const DRY = process.env.QUOTATIONS_DRY === "true";

const SCHEMA = [
  { name: "tripId", type: "STRING", mode: "REQUIRED" },
  { name: "maxQut", type: "FLOAT64" },
  { name: "minQut", type: "FLOAT64" },
  { name: "avgQut", type: "FLOAT64" },
];

const bqOpts = { projectId: PROJECT_ID };
if (fs.existsSync(KEY_FILE)) bqOpts.keyFilename = KEY_FILE;
const bq = new BigQuery(bqOpts);

// Plain split is safe here: the header is fixed at 4 columns and every value is an id or a number,
// so no field can contain a comma or a quote. Anything that does not parse to 4 clean fields is
// reported rather than silently coerced.
function parse(csvPath) {
  const lines = fs.readFileSync(csvPath, "utf8").split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = lines[0].trim();
  if (header !== "tripId,maxQut,minQut,avgQut")
    throw new Error(`unexpected header: "${header}" (expected "tripId,maxQut,minQut,avgQut")`);

  const rows = [];
  const bad = [];
  const seen = new Map();
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(",");
    if (parts.length !== 4) { bad.push({ line: i + 1, why: `${parts.length} fields`, raw: lines[i] }); continue; }
    const [tripId, mx, mn, av] = parts.map((s) => s.trim());
    const nums = [Number(mx), Number(mn), Number(av)];
    if (!tripId) { bad.push({ line: i + 1, why: "empty tripId", raw: lines[i] }); continue; }
    if (nums.some((n) => !Number.isFinite(n))) { bad.push({ line: i + 1, why: "non-numeric", raw: lines[i] }); continue; }
    if (seen.has(tripId)) { bad.push({ line: i + 1, why: `duplicate tripId (first seen line ${seen.get(tripId)})`, raw: lines[i] }); continue; }
    seen.set(tripId, i + 1);
    rows.push({ tripId, maxQut: nums[0], minQut: nums[1], avgQut: nums[2] });
  }
  return { rows, bad };
}

async function loadTripQuotations(csvPath) {
  const src = csvPath || process.env.QUOTATIONS_CSV || process.argv[2];
  if (!src) throw new Error("usage: npm run load:quotations -- <path-to-csv>");
  if (!fs.existsSync(src)) throw new Error(`file not found: ${src}`);

  const { rows, bad } = parse(src);
  console.log(`${path.basename(src)} -> ${PROJECT_ID}.${DATASET}.${TABLE}`);
  console.log(`  parsed   ${rows.length.toLocaleString("en-IN")} rows`);
  if (bad.length) {
    console.warn(`  SKIPPED  ${bad.length} unusable row(s):`);
    for (const b of bad.slice(0, 10)) console.warn(`     line ${b.line}: ${b.why} — ${b.raw.slice(0, 80)}`);
    if (bad.length > 10) console.warn(`     ... and ${bad.length - 10} more`);
  }
  if (!rows.length) throw new Error("nothing to load");

  // A min above its max means the dump itself is wrong; surface it rather than publishing it.
  const inverted = rows.filter((r) => r.minQut > r.maxQut);
  const outOfRange = rows.filter((r) => r.avgQut < r.minQut || r.avgQut > r.maxQut);
  if (inverted.length) console.warn(`  ⚠ ${inverted.length} row(s) have minQut > maxQut`);
  if (outOfRange.length) console.warn(`  ⚠ ${outOfRange.length} row(s) have avgQut outside [minQut, maxQut]`);

  if (DRY) {
    console.log("dry run — nothing loaded");
    return { dry: true, rows: rows.length, bad: bad.length };
  }

  // Load job (not streaming insert) so the table is never left in a streaming buffer and a re-run
  // can truncate it immediately.
  const tmp = path.join(require("os").tmpdir(), `trip-quotations-${rows.length}.ndjson`);
  fs.writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  try {
    const [job] = await bq.dataset(DATASET).table(TABLE).load(tmp, {
      sourceFormat: "NEWLINE_DELIMITED_JSON",
      schema: { fields: SCHEMA },
      writeDisposition: "WRITE_TRUNCATE",
      createDisposition: "CREATE_IF_NEEDED",
      location: LOCATION,
    });
    const errs = job.status && job.status.errors;
    if (errs && errs.length) throw new Error(`load failed: ${JSON.stringify(errs)}`);
  } finally {
    fs.unlinkSync(tmp);
  }

  const [[chk]] = await Promise.all([
    bq.query({
      query:
        "SELECT COUNT(*) AS n, COUNT(DISTINCT tripId) AS ids, MIN(minQut) AS lo, MAX(maxQut) AS hi " +
        `FROM \`${PROJECT_ID}.${DATASET}.${TABLE}\``,
      location: LOCATION,
    }),
  ]);
  console.log(`  loaded   ${Number(chk[0].n).toLocaleString("en-IN")} rows, ${Number(chk[0].ids).toLocaleString("en-IN")} distinct tripIds`);
  console.log(`  range    ${chk[0].lo} .. ${chk[0].hi}`);
  console.log("done — re-run `npm run sheet:b2c-trips` to push these into the B2C trip sheets");
  return { rows: rows.length, bad: bad.length };
}

// --table mode: add rows from a BigQuery source table for tripIds we do not already have, and touch
// nothing else. The anti-join is the whole point — an existing row always wins.
async function mergeFromTable(sourceRef) {
  const src = `\`${PROJECT_ID}.${sourceRef.replace(/`/g, "")}\``;
  const dst = `\`${PROJECT_ID}.${DATASET}.${TABLE}\``;

  // Dedupe the source first: qut_trip_stats had 436,217 rows over 436,216 distinct tripIds, and one
  // row with a NULL tripId. Both would otherwise leak into the insert.
  const dedup =
    `SELECT tripId, ANY_VALUE(maxQut) AS maxQut, ANY_VALUE(minQut) AS minQut, ANY_VALUE(avgQut) AS avgQut ` +
    `FROM ${src} WHERE tripId IS NOT NULL AND tripId != '' GROUP BY tripId`;

  const [before] = await bq.query({ query: `SELECT COUNT(*) AS n FROM ${dst}`, location: LOCATION });
  const [plan] = await bq.query({
    query:
      `WITH s AS (${dedup}) SELECT ` +
      `(SELECT COUNT(*) FROM s) AS source_rows, ` +
      `(SELECT COUNT(*) FROM s LEFT JOIN ${dst} d USING (tripId) WHERE d.tripId IS NULL) AS to_insert, ` +
      `(SELECT COUNT(*) FROM s JOIN ${dst} d USING (tripId)) AS already_present`,
    location: LOCATION,
  });
  const p = plan[0];
  console.log(`${sourceRef} -> ${PROJECT_ID}.${DATASET}.${TABLE}  (insert-missing-only)`);
  console.log(`  existing rows      ${Number(before[0].n).toLocaleString("en-IN")}`);
  console.log(`  source tripIds     ${Number(p.source_rows).toLocaleString("en-IN")}`);
  console.log(`  already present    ${Number(p.already_present).toLocaleString("en-IN")}  (left untouched)`);
  console.log(`  to insert          ${Number(p.to_insert).toLocaleString("en-IN")}`);

  if (DRY) {
    console.log("dry run — nothing written");
    return { dry: true, toInsert: Number(p.to_insert) };
  }

  await bq.query({
    query:
      `INSERT INTO ${dst} (tripId, maxQut, minQut, avgQut) ` +
      `WITH s AS (${dedup}) ` +
      `SELECT s.tripId, s.maxQut, s.minQut, s.avgQut ` +
      `FROM s LEFT JOIN ${dst} d USING (tripId) WHERE d.tripId IS NULL`,
    location: LOCATION,
  });

  const [after] = await bq.query({
    query: `SELECT COUNT(*) AS n, COUNT(DISTINCT tripId) AS ids FROM ${dst}`,
    location: LOCATION,
  });
  const added = Number(after[0].n) - Number(before[0].n);
  console.log(`  inserted           ${added.toLocaleString("en-IN")}`);
  console.log(`  table now          ${Number(after[0].n).toLocaleString("en-IN")} rows, ${Number(after[0].ids).toLocaleString("en-IN")} distinct tripIds`);
  if (Number(after[0].n) !== Number(after[0].ids)) console.warn("  ⚠ duplicate tripIds present after insert");
  console.log("done — re-run `npm run sheet:b2c-trips` to push these into the B2C trip sheets");
  return { added, total: Number(after[0].n) };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--table");
  const run = i !== -1 ? mergeFromTable(argv[i + 1] || process.env.QUOTATIONS_TABLE) : loadTripQuotations();
  run.catch((e) => {
    console.error("FATAL:", e.message || e);
    process.exit(1);
  });
}

module.exports = { loadTripQuotations, mergeFromTable };
