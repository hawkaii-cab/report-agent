// AI prose for the daily exception summary, via BigQuery AI.GENERATE (Gemini 2.5 Flash).
//
// The model receives ONLY the findings reports/anomaly.js already flagged. It never decides
// what is wrong and never contributes a number — it writes the verdict, the one thing to
// check first, and a short "so what" per finding. Same connection and endpoint as
// reports/insights.js, so no new key, dependency or quota.
//
// Every failure here is non-fatal: the page is complete without AI text, because every
// figure and flag on it is computed. A model outage must not stop the morning brief.
const { query } = require('./lib');

const GEN_SQL = `SELECT AI.GENERATE(@p,
  connection_id => 'bwi-cabswalle.us.reporting-ai',
  endpoint => 'gemini-2.5-flash'
).result AS out`;

const REPORT_TAG = { business: 'BUSINESS', product: 'PRODUCT', suvidha: 'SUVIDHA', lead: 'LEAD MODEL' };

const fmt = (v, unit) => {
  if (v == null) return '—';
  const n = Math.round(Number(v));
  if (unit === 'pct') return n + '%';
  if (unit === 'seconds') return n + 's';
  return (unit === 'inr' ? '₹' : '') + n.toLocaleString('en-IN');
};

// One compact line per finding — everything the model needs, nothing it could mistake for
// licence to invent a figure.
function findingLine(f, i) {
  const tag = REPORT_TAG[f.report] || 'BUSINESS';
  const n = i + 1;

  if (f.kind === 'stall') {
    return `${n}. [${tag}] [DATA INTEGRITY] Total Expense is understated: the ${f.component} ` +
      `expense source has not updated for ${f.stallDays} days (last movement ${f.stallSince}), ` +
      `so real spend recorded is 0. Its month-to-date total is frozen at ${fmt(f.frozenMtd, 'inr')}. ` +
      `The report still displays ${fmt(f.storedValue, 'inr')} because expense is stored as ` +
      `month-to-date total divided by day-of-month — a frozen source therefore decays about 5% ` +
      `per day and MASQUERADES AS A COST SAVING. This is a broken pipeline, not a saving, and ` +
      `it means Total Expense (and therefore profit) is currently wrong.`;
  }
  if (f.kind === 'squeeze') {
    return `${n}. [${tag}] [14-DAY SQUEEZE] ${f.headline}. Revenue 7-day median ` +
      `${fmt(f.revenue.prior, 'inr')} -> ${fmt(f.revenue.recent, 'inr')} (${f.revenue.pct.toFixed(1)}%), ` +
      `total expense 7-day median ${fmt(f.cost.prior, 'inr')} -> ${fmt(f.cost.recent, 'inr')} ` +
      `(+${f.cost.pct.toFixed(1)}%). ${f.why}`;
  }
  if (f.kind === 'divergence') {
    return `${n}. [${tag}] [DIVERGENCE] ${f.headline}. ` +
      `${f.fell.label} ${f.fell.pctDelta.toFixed(1)}% to ${fmt(f.fell.value, f.fell.unit)}, ` +
      `while ${f.rose.label} +${f.rose.pctDelta.toFixed(1)}% to ${fmt(f.rose.value, f.rose.unit)}. ` +
      `Known interpretation: ${f.why}`;
  }

  const bits = [`now ${fmt(f.value, f.unit)}`];
  if (f.pctDelta != null) bits.push(`${f.pctDelta >= 0 ? '+' : ''}${f.pctDelta.toFixed(1)}% vs prior day`);
  if (f.bandBreach) bits.push(`OUTSIDE its 95% forecast range of ${fmt(f.expectedLow, f.unit)}–${fmt(f.expectedHigh, f.unit)}`);
  if (Math.abs(f.z) >= 2) bits.push(`${Math.abs(f.z).toFixed(1)} sigma from its 28-day norm`);
  if (f.streak >= 3) bits.push(`${f.streak} consecutive days moving the wrong way (${f.streakMovePct.toFixed(1)}% cumulative)`);
  if (f.windowPct != null) {
    bits.push(`14-day trend ${f.windowPct >= 0 ? '+' : ''}${f.windowPct.toFixed(1)}% ` +
      `(7-day median ${fmt(f.windowPrior, f.unit)} -> ${fmt(f.windowRecent, f.unit)})`);
  }
  if (f.suspectDataGap) bits.push('LOWER THAN ANY VALUE IN 60 DAYS — likely a data-pipeline gap, not a business event');
  if (f.provisional) bits.push('SHORT BASELINE — this report launched recently, treat as provisional');
  return `${n}. [${tag}] [${f.severity.toUpperCase()}] ${f.displayLabel}: ${bits.join('; ')}.`;
}

function positiveLine(f) {
  return `- [${REPORT_TAG[f.report]}] ${f.displayLabel}: 14-day trend ${f.windowPct.toFixed(1)}% ` +
    `(${fmt(f.windowPrior, f.unit)} -> ${fmt(f.windowRecent, f.unit)}) — moving in the good direction.`;
}

// Returns { verdict, focus, lines }. `lines` is keyed by the finding's 1-based position.
// Never throws: on any failure the caller gets empty text and the page renders without it.
async function generateExceptionInsight(reportDate, findings, positives, stats) {
  if (!findings.length) return { verdict: null, focus: null, lines: {} };

  const list = findings.map(findingLine).join('\n');
  const good = positives.length ? `\nAlso moving in the right direction:\n${positives.map(positiveLine).join('\n')}\n` : '';

  const prompt =
    `cabswale is an Indian ride/cab marketplace. You are writing the daily EXCEPTION summary ` +
    `for ${reportDate} — the brief executives read instead of four long PDF reports ` +
    `(BUSINESS, PRODUCT, SUVIDHA, LEAD MODEL), to know what to focus on today.\n\n` +
    `A deterministic detector scanned ${stats.scanned} daily metrics across all four reports ` +
    `and flagged ONLY the following. Everything not listed was inside its expected range. ` +
    `Each item is tagged with the report it belongs to.\n\n` +
    `${list}\n${good}\n` +
    `RULES:\n` +
    `- Use ONLY the numbers given. Never invent a figure, cause, region or person.\n` +
    `- You do NOT have root-cause data. Frame causes as "worth checking", never as fact.\n` +
    `- Do NOT name teams, departments, owners, or internal systems/platforms/tools. You know ` +
    `neither cabswale's org chart nor its architecture, and inventing plausible names makes ` +
    `the brief sound authoritative about things you cannot see. Refer ONLY to the metrics, ` +
    `funnel steps and reports named above.\n` +
    `- A DATA INTEGRITY item outranks business commentary: if a figure is known to be wrong, ` +
    `say so before drawing any conclusion that depends on it.\n` +
    `- An item marked as a likely data-pipeline gap must be described as a data issue to ` +
    `verify FIRST, not as a business collapse.\n` +
    `- An item marked SHORT BASELINE comes from a recently launched report — mention that ` +
    `uncertainty rather than treating it as established.\n` +
    `- The verdict must weigh all four reports. If the most important thing today sits in ` +
    `Product, Suvidha or Lead, say so.\n` +
    `- Be blunt and specific. No hedging filler, no "it is important to note".\n` +
    `- Indian number formatting; amounts already carry the rupee sign.\n\n` +
    `Return STRICT JSON, no markdown fence, exactly this shape:\n` +
    `{"verdict":"<one sentence: the single most important thing about today>",` +
    `"focus":"<one sentence: the ONE thing to check first and which metric or flow to look at>",` +
    `"lines":{"<finding number as a string>":"<max 22 words: what it means and what to check. ` +
    `Do NOT restate the figure — it is already printed above your line.>"}}`;

  const [row] = await query(GEN_SQL, { p: prompt });
  let raw = row && row.out ? String(row.out).trim() : '';
  raw = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const parsed = JSON.parse(raw);
  return {
    verdict: parsed.verdict || null,
    focus: parsed.focus || null,
    lines: parsed.lines && typeof parsed.lines === 'object' ? parsed.lines : {},
  };
}

module.exports = { generateExceptionInsight };
