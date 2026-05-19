// M1c — AI insight text via BigQuery AI.GENERATE (Gemini 2.5 Flash).
// SQL + AI.FORECAST compute every number; the model only writes prose. M3 feeds it
// the expected-range grounding so it stops calling normal variation "alarming".
const { query } = require('./lib');

const INSIGHT_SQL = `SELECT AI.GENERATE(@p,
  connection_id => 'bwi-cabswalle.us.reporting-ai',
  endpoint => 'gemini-2.5-flash'
).result AS insight`;

const fmtNum = (unit, n) =>
  (unit === 'inr' ? '₹' : '') + Math.round(Number(n)).toLocaleString('en-IN');

// Render a report's metrics as a plain-text block for the prompt, including the
// expected-range verdict where AI.FORECAST grounding is available.
function metricsBlock(metrics) {
  return metrics
    .filter((m) => m.metricKey !== 'ai_insight' && m.value != null)
    .map((m) => {
      const v = fmtNum(m.unit, m.value);
      const d = m.pctDelta == null ? ''
        : ` (${m.pctDelta >= 0 ? '+' : ''}${Number(m.pctDelta).toFixed(1)}% vs prior day)`;
      let range = '';
      if (m.expectedLow != null && m.expectedHigh != null) {
        range = m.inRange
          ? ' — within its normal forecast range'
          : ` — OUTSIDE its normal forecast range of ` +
            `${fmtNum(m.unit, m.expectedLow)}–${fmtNum(m.unit, m.expectedHigh)}`;
      }
      return `- ${m.metricLabel}: ${v}${d}${range}`;
    })
    .join('\n');
}

// One short executive paragraph about a report's metrics. Throws on failure so the
// caller can skip the insight without losing the numeric rollup. `projection` is an
// optional one-line AI.FORECAST summary of the next 7 days.
async function generateInsight(reportName, metrics, reportDate, projection) {
  const prompt =
    `cabswale is an Indian ride/cab marketplace. Write the executive insight for the ` +
    `daily "${reportName}" report, date ${reportDate}.\n\n` +
    `Metrics:\n${metricsBlock(metrics)}\n\n` +
    (projection ? `Forward outlook (model projection for the next few days, not ` +
      `today): ${projection}.\n\n` : '') +
    `Every monetary figure above is revenue or money collected/spent — none are costs ` +
    `or expenses. A metric marked "within its normal forecast range" moved within ` +
    `statistically expected bounds — treat it as normal day-to-day variation and do ` +
    `NOT call it alarming, concerning or urgent. Raise concern only for a metric ` +
    `marked OUTSIDE its range. The forward outlook is near-term context only — do NOT ` +
    `compare today's figure against it or describe today as above or below it.\n\n` +
    `Write 2-3 plain sentences for a busy executive: what moved today, whether it is ` +
    `normal variation or a genuine outlier, and the likely "so what". You may close ` +
    `with the forward outlook as a brief look-ahead. Be specific and quantitative. ` +
    `No preamble, no markdown, no bullet points — just the paragraph.`;

  const [row] = await query(INSIGHT_SQL, { p: prompt });
  const text = row && row.insight ? String(row.insight).trim() : '';
  if (!text) throw new Error('AI.GENERATE returned empty');
  return text;
}

module.exports = { generateInsight };
