// Deterministic anomaly detection for the daily exception summary.
//
// Covers ALL FOUR reports — business, product, suvidha, lead — in one scan. They all read
// the same `reporting.ReportMetrics` table and differ only in which reportNames they render
// (service/render.js MERGED_CFG / PRODUCT_CFG / LEAD_CFG, reports/run-suvidha.js REPORTS),
// so a single pass covers everything; each finding is tagged with the report it belongs to.
//
// DESIGN RULE — the model never decides what is wrong. Every flag here is arithmetic over
// numbers already in ReportMetrics. reports/exception-insight.js only writes prose for what
// this file already flagged. Same split as reports/insights.js: SQL computes, the model
// narrates. A model asked "what looks wrong across 2,500 metrics" answers differently every
// morning, which is fatal for the one artifact whose whole job is to be trusted.
//
// Detectors, scored and merged:
//   BAND BREACH   value outside its AI.FORECAST 95% interval (`inRange`, written by run.js)
//   Z-SCORE       |value - mean| / stdev against its own trailing 28 days
//   STREAK        n consecutive days moving in the metric's BAD direction
//   14-DAY WINDOW latest 7 days vs the 7 before, on medians — catches slow bleed that never
//                 posts an alarming single day (revenue -12.2% over 5-18 Aug 2026)
//   DIVERGENCE    declared metric pairs that should move together but didn't
//   SQUEEZE       revenue trending down WHILE cost trends up, both on the 14-day window
//   STALL         an expense source that stopped updating (see EXPENSE section)
//
// Only BAD movement is reported, with one exception: falling cost is surfaced as good news.
//
// See EXCEPTION_SUMMARY_LOGIC.md for the human-readable description of every rule.
const { query } = require('./lib');

const BASELINE_DAYS = 28;
const HISTORY_DAYS = 60;
const MIN_HISTORY = 10;      // days of history before a series is scored
const MIN_HISTORY_NEW = 5;   // young series (a newly launched report) — flagged provisional
const STREAK_MIN_MOVE = 4;   // percent; a streak of tiny moves is arithmetic, not a trend
const WINDOW_HALF = 7;
const WINDOW_MIN_MOVE = 8;   // percent
const MONTH_RAMP_DAYS = 4;   // see steadyState()

// --- which report owns which reportName ---------------------------------------
// Primary ownership: a finding appears under exactly one report heading. Sections shared
// between reports (consumption and value_drivers appear in both business and suvidha;
// active_users and app_usage in both business and product) go to the report that treats
// them as its subject rather than as context.
const REPORT_OF = {
  lead_model: 'lead',

  suvidha: 'suvidha',
  suvidha_per_service: 'suvidha',
  suvidha_agents: 'suvidha',
  border_tax_requests: 'suvidha',
  challan_analytics: 'suvidha',
  challanwala: 'suvidha',

  challan_funnel: 'product',
  border_tax_funnel: 'product',
  state_tax_funnel: 'product',
  sos_funnel: 'product',
  support_funnel: 'product',
  stay_funnel: 'product',
  app_usage: 'product',
  feature_time: 'product',
  active_users: 'product',
  users: 'product',
  support_tickets: 'product',
  club_analytics: 'product',
};
const reportOf = (reportName) => REPORT_OF[reportName] || 'business';

const REPORT_META = {
  business: { label: 'BUSINESS', blurb: 'revenue · collection · profit · wallet · trips' },
  product: { label: 'PRODUCT', blurb: 'feature funnels · app usage · activity' },
  suvidha: { label: 'SUVIDHA', blurb: 'services · challan · taxes' },
  lead: { label: 'LEAD MODEL', blurb: 'trip pipeline · deposits · lead sales' },
};
const REPORT_ORDER = ['business', 'product', 'suvidha', 'lead'];

// --- EXPENSE: one combined number, not a pile of line items --------------------
//
// `profit_total_expense` IS marketing + tech + other (verified 12 Aug 2026:
// 23,271 = 10,227 + 13,044 + 0), so it is the single expense metric worth an executive's
// attention. The three components and every line item beneath them (Google Ads, Influencer,
// Cashfree, Customer Interakt, OTP Less, ...) are excluded from spend monitoring — they are
// either irregular by nature or too granular to act on daily.
//
// All expense figures are stored as (month-to-date total / day-of-month), NOT as daily
// spend, so they are de-averaged before scoring:
//     daily(D) = value(D) x dayOfMonth(D) - value(D-1) x dayOfMonth(D-1)
// Left raw, a frozen source decays ~5%/day and reads as a genuine cost saving — exactly what
// happened to marketing expense from 13 Aug 2026 (stored fell 10,227 -> 6,818, a -33%
// "saving", while the implied month total sat frozen at 1,22,728 and true spend was zero).
const EXPENSE_TOTAL_KEY = 'profit_total_expense';
// Watched for STALLS only — never reported as spend movement in their own right.
const EXPENSE_COMPONENTS = {
  total_expense: 'Marketing',
  total_tech_expense: 'Tech',
  total_other_expense: 'Other',
};
const EXPENSE_REPORTS = new Set(['expenses', 'tech_expenses', 'other_expenses']);
const dayOfMonth = (d) => Number(d.slice(8, 10));

// --- direction registry --------------------------------------------------------
// good: 'up' | 'down' | 'neutral'   tier: 1 act-today, 2 important, 3 detail
// basis: 'flow' (z on level) | 'stock' (z on daily CHANGE — a cumulative series would
//        otherwise sit permanently 3-sigma above its own mean and flag every single day)
// deAverage: stored as month-to-date average, rebuild true daily value first
const REGISTRY = {
  total_revenue: { good: 'up', tier: 1, basis: 'flow' },
  total_collection: { good: 'up', tier: 1, basis: 'flow' },
  total_profit: { good: 'up', tier: 1, basis: 'flow' },
  subscription_revenue: { good: 'up', tier: 1, basis: 'flow' },
  trips_created: { good: 'up', tier: 1, basis: 'flow' },
  trips_confirmed: { good: 'up', tier: 1, basis: 'flow' },
  total_unique_drivers: { good: 'up', tier: 1, basis: 'flow' },
  wallet_consumption: { good: 'up', tier: 1, basis: 'flow' },
  active_users_daily: { good: 'up', tier: 1, basis: 'flow' },
  onboarded_users: { good: 'up', tier: 1, basis: 'flow' },
  suvidha_total_revenue: { good: 'up', tier: 1, basis: 'flow' },
  lead_revenue: { good: 'up', tier: 1, basis: 'flow' },
  // The single expense metric — marketing + tech + other, de-averaged to true daily spend.
  [EXPENSE_TOTAL_KEY]: { good: 'down', tier: 1, basis: 'flow', deAverage: true, label: 'Total Expense' },

  booking_revenue: { good: 'up', tier: 2, basis: 'flow' },
  suvidha_total_collection: { good: 'up', tier: 2, basis: 'flow' },
  suvidha_taxes_revenue: { good: 'up', tier: 2, basis: 'flow' },
  suvidha_challan_revenue: { good: 'up', tier: 2, basis: 'flow' },
  wallet_topup: { good: 'up', tier: 2, basis: 'flow' },
  daily_arpu: { good: 'up', tier: 2, basis: 'flow' },
  total_app_users: { good: 'up', tier: 2, basis: 'flow' },
  lead_recovery_pct: { good: 'up', tier: 2, basis: 'flow' },
  active_users_7d: { good: 'up', tier: 2, basis: 'stock' },
  active_users_30d: { good: 'up', tier: 2, basis: 'stock' },
  driver_wallet_balance: { good: 'neutral', tier: 2, basis: 'stock' },

  svc_border_tax_revenue: { good: 'up', tier: 3, basis: 'flow' },
  svc_state_tax_revenue: { good: 'up', tier: 3, basis: 'flow' },
  svc_state_tax_check_revenue: { good: 'up', tier: 3, basis: 'flow' },
  svc_challan_check_revenue: { good: 'up', tier: 3, basis: 'flow' },
  svc_challan_requests_revenue: { good: 'up', tier: 3, basis: 'flow' },
  svc_puc_revenue: { good: 'up', tier: 3, basis: 'flow' },
  lead_cost: { good: 'down', tier: 3, basis: 'flow' },
  trip_cost: { good: 'down', tier: 3, basis: 'flow' },
  lead_deposit_collected: { good: 'up', tier: 3, basis: 'flow' },
  lead_deposit_float: { good: 'neutral', tier: 3, basis: 'stock' },
  lead_active_depositors: { good: 'up', tier: 3, basis: 'stock' },
};

// Never scored as movement in their own right.
//   profit_revenue          — the profit section's copy of total_revenue (double-reporting)
//   driver_ltv              — cumulative all-time; only ever ratchets, every framing is noise
//   total_tickets & friends — CUMULATIVE COUNTERS (were all-time: total_tickets ran 47,381 ->
//                             49,077 over seven days, priorValue always null; since 2026-09-11
//                             month-to-date, which still only climbs until it resets on the 1st),
//                             not the daily or queue-level figures their labels suggest. Support
//                             is still covered through support_funnel, which carries true daily steps.
//   expense components      — rolled into EXPENSE_TOTAL_KEY; still stall-checked separately.
const EXCLUDE_KEYS = new Set([
  'profit_revenue', 'driver_ltv',
  'total_tickets', 'total_open', 'total_hold', 'total_in_progress', 'total_resolved',
  ...Object.keys(EXPENSE_COMPONENTS),
]);

// Funnel steps whose LABEL marks them as a drop-off, even when their unit is a neutral
// volume unit ('Cancelled during countdown' counts drivers, 'Declined the request' helpers).
const BAD_UP_LABEL = /cancel|declin|reject|fail|error|expire|refund|unresolved|not yet|lost|missed|drop|unable/i;
// Units that ARE the drop-off, straight from the rollup's own vocabulary.
const LEAK_UNITS = new Set(['leak', 'exit']);

// Below these levels a percentage move is arithmetic, not signal (1 -> 3 is +200%).
const MIN_BASE = {
  inr: 500, count: 10, pct: 1, seconds: 10, months: 1,
  drivers: 10, helpers: 5, challans: 5, requests: 10, trips: 10, leak: 3, exit: 3,
};

// lead_model encodes units as 'trips|created' — take the part before the pipe.
const baseUnit = (u) => String(u || '').split('|')[0] || 'count';

// How many findings any one source may contribute. A funnel is a JOURNEY — opened, tapped,
// paid — so a single bad day lights up every stage and would fill the page with one story
// told six times. Report the worst stage and stop.
const MAX_PER_SECTION = { funnel: 1, usage_data: 2, time_data: 1, settlement: 1 };

const TIER_WEIGHT = { 1: 1.0, 2: 0.75, 3: 0.5 };
const CRITICAL_AT = 60;
const WATCH_AT = 32;
const PROVISIONAL_MULT = 1.5;  // young series must clear a higher bar

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const stdev = (xs, mu) => (xs.length < 2 ? 0 : Math.sqrt(xs.reduce((a, b) => a + (b - mu) * (b - mu), 0) / (xs.length - 1)));
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

function isBadMove(good, delta) {
  if (delta == null) return false;
  if (good === 'up') return delta < 0;
  if (good === 'down') return delta > 0;
  return false;
}

// Whole-report rules, for constructions that affect every metric in a section.
const REPORT_RULES = {
  expenses: { skip: true },        // rolled into EXPENSE_TOTAL_KEY
  tech_expenses: { skip: true },
  other_expenses: { skip: true },
};

// Metrics that are point-in-time LEVELS rather than per-day flows, outside the registry.
const STOCK_KEYS = new Set(['active_membership', 'premium_users']);

// Some sections put the GROUP in metricLabel and the measure in metricKey, so the label
// alone does not identify the number. challan_analytics/settlement is the live case: four
// different figures all carry the label 'Cabswale' (its own share, the counterparty's share,
// the total and the challan count). Without this a finding reads as an unqualified party
// name and the reader cannot tell which number moved.
const KEY_QUALIFIER = [
  [/_cabswale_sc$/, 'cabswale share'],
  [/_challanwala_sc$/, 'challanwala share'],
  [/_total_sc$/, 'total service charge'],
  [/_count$/, 'challan count'],
];
function qualifyLabel(row) {
  const label = String(row.metricLabel || row.metricKey);
  if (row.section !== 'settlement') return label;
  for (const [re, suffix] of KEY_QUALIFIER) {
    if (re.test(row.metricKey)) return `${label} ${suffix}`;
  }
  return label;
}

// Subscription cohort / waterfall rows are forward-looking or month-to-date constructs
// sitting in the same section as genuine daily figures; they do not move day to day.
const COHORT_LABEL = /^(Expiring|Recharged|Active at|Waterfall|Renewed of)/;

// Direction, importance and basis for ANY metric — explicit registry first, then whole-report
// rules, then the rollup's own unit vocabulary, then the label. This is what lets one scanner
// cover funnel steps, app-usage counts and feature timings without enumerating hundreds of keys.
function classify(row) {
  if (row.section === 'headline') return REGISTRY[row.metricKey] || null;

  const rule = REPORT_RULES[row.reportName];
  if (rule && rule.skip) return null;
  if (STOCK_KEYS.has(row.metricKey)) return { good: 'up', tier: 2, basis: 'stock' };
  if (row.reportName === 'subscription' && COHORT_LABEL.test(String(row.metricLabel || ''))) return null;

  // support_tickets breakdown is CUMULATIVE per category (all-time until 2026-09-11, now
  // month-to-date — still only climbs within a month) — 'Wallet' ran
  // category_total_tickets 2,533 -> 2,596 and category_open_count 203 -> 227 over seven days,
  // never once falling. The structural isCumulative() guard catches the fast-moving ones but
  // needs 5 strict rises in the window, so a category that ticks up two or three times a week
  // slips through and, scored as a level, reads as a record backlog every single day.
  //
  // Skipped wholesale until the rollup emits a per-day derivative (opened today / resolved
  // today / current backlog). When it does, direction comes from the metricKey, NOT the label
  // — the label is only the category name: category_resolved_count is higher-is-better, every
  // other category_* counter is lower-is-better. Support is covered via support_funnel
  // meanwhile, which carries true daily steps.
  if (row.reportName === 'support_tickets') return null;

  const u = baseUnit(row.unit);
  const label = String(row.metricLabel || '');
  if (LEAK_UNITS.has(u)) return { good: 'down', tier: 2, basis: 'flow' };
  if (BAD_UP_LABEL.test(label)) return { good: 'down', tier: 2, basis: 'flow' };
  // Average seconds-per-driver on a feature: more time is not clearly good (engagement) or
  // bad (confusion), so only a large swing surfaces.
  if (u === 'seconds') return { good: 'neutral', tier: 3, basis: 'flow' };
  return { good: 'up', tier: 3, basis: 'flow' };
}

// --- fetch ---------------------------------------------------------------------
//
// Daily-grain series are defined by EXCLUSION, not by key pattern, because the four reports
// name their daily rows four different ways and one of them not at all:
//   challan_funnel     prev_day_drivers               (prefix)
//   lead_model         flow_created_prev              (suffix)
//   border_tax_requests bt_manual_requests_prev_day   (matches neither)
//   suvidha            suvidha_total_requests         (no marker — breakdown IS daily)
// A pattern whitelist silently dropped every suvidha and border-tax metric.

// Per-ENTITY sections: one row per agent / route / buyer / state, not a time series.
// Alerting on them needs per-entity baselines and its own page.
const SKIP_SECTIONS = [
  'agent_data', 'driver_routes', 'customer_routes', 'lead_buyers', 'lead_depositors',
  'lead_refund_reasons', 'mtd', 'ytd', 'summary', 'routes_data', 'checkin_schedule',
  'bookings_bifurcation', 'current_month', 'financial_year',
];
const SKIP_REPORTS = ['state_wise_payment_distribution', 'suvidha_agents'];

async function fetchHistory(reportDate) {
  const rows = await query(
    'SELECT reportName, section, metricKey, metricLabel, unit, CAST(reportDate AS STRING) AS d, ' +
    '       value, expectedLow, expectedHigh, inRange ' +
    'FROM `bwi-cabswalle.reporting.ReportMetrics` ' +
    'WHERE reportDate BETWEEN DATE_SUB(DATE(@d), INTERVAL ' + HISTORY_DAYS + ' DAY) AND DATE(@d) ' +
    '  AND value IS NOT NULL ' +
    '  AND section NOT IN UNNEST(@skipSections) ' +
    '  AND reportName NOT IN UNNEST(@skipReports) ' +
    // period-to-date buckets — running totals inside a week/month, never daily values
    "  AND metricKey NOT LIKE '%\\\\_week' AND metricKey NOT LIKE '%\\\\_month' " +
    "  AND metricKey NOT LIKE 'this\\\\_week%' AND metricKey NOT LIKE 'this\\\\_month%' " +
    "  AND metricKey NOT LIKE '%\\\\_wtd' AND metricKey NOT LIKE '%\\\\_mtd' " +
    "  AND metricKey NOT IN ('compare_rank', 'no_dropoff') " +
    'ORDER BY reportName, section, metricKey, metricLabel, reportDate',
    { d: reportDate, skipSections: SKIP_SECTIONS, skipReports: SKIP_REPORTS }
  );
  // In funnel sections metricKey is the TIME BUCKET and metricLabel is the funnel STEP, so
  // metricKey alone is not unique — identity needs all four parts.
  const byKey = new Map();
  for (const r of rows) {
    const k = `${r.reportName}|${r.section}|${r.metricKey}|${r.metricLabel || ''}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push({ ...r, value: Number(r.value) });
  }
  return byKey;
}

// A series that NEVER decreases across its whole history is an all-time cumulative counter
// wearing a daily label. Detected structurally rather than by name, so it also catches the
// ones nobody has noticed yet.
function isCumulative(levels) {
  if (levels.length < 10) return false;
  let rises = 0;
  for (let i = 1; i < levels.length; i++) {
    if (levels[i] < levels[i - 1]) return false;
    if (levels[i] > levels[i - 1]) rises++;
  }
  return rises >= 5;
}

// Rebuild true daily spend from a stored month-to-date average.
function deAverage(hist) {
  const out = [];
  for (let i = 1; i < hist.length; i++) {
    const r = hist[i], p = hist[i - 1];
    const d = dayOfMonth(r.d);
    const sameMonth = p.d.slice(0, 7) === r.d.slice(0, 7);
    // On the 1st, month-to-date IS that single day. After a gap we cannot difference, so
    // fall back to the stored figure.
    const daily = (!sameMonth || d === 1) ? r.value : r.value * d - p.value * dayOfMonth(p.d);
    out.push({ ...r, value: Math.max(0, daily), storedValue: r.value });
  }
  return out;
}

// Expense sources do not report evenly across a month: ad credits, unsettled billing and a
// not-yet-filled sheet put the first days near zero, then they ramp. Observed on tech expense
// — 1-4 Aug 2026 landed at Rs.160/day, 5-7 Aug ramped 3.8k -> 29k, settling ~Rs.15-16k/day.
// Left in, that ramp poisons the baseline and produced a false "tech spend +317%" critical;
// the honest steady-state comparison was +31.9%.
function steadyState(hist, isExpense) {
  if (!isExpense) return hist.map((r) => r.value);
  return hist.filter((r) => dayOfMonth(r.d) > MONTH_RAMP_DAYS).map((r) => r.value);
}

// Latest half vs the half before it, on MEDIANS so one spike or backfilled day cannot swing
// the verdict. Halves shrink (never below 5 points) when month-start days were filtered out.
function windowTrend(levels) {
  const n = levels.length;
  if (n < 10) return null;
  const h = Math.min(WINDOW_HALF, Math.floor(n / 2));
  if (h < 5) return null;
  const prior = levels.slice(n - 2 * h, n - h);
  const recent = levels.slice(n - h);
  const a = median(prior), b = median(recent);
  if (a === 0) return null;
  return { pct: ((b - a) / Math.abs(a)) * 100, priorMedian: a, recentMedian: b, half: h };
}

// Has an expense source stopped updating? True daily spend pinned at ~zero for two or more
// consecutive days, mid-month. The stored average then decays ~5%/day and reads as a cost
// saving — the failure CLAUDE.md documents for techExp, and live on marketing expense.
function expenseStall(daily) {
  const recent = daily.slice(-14);
  if (recent.length < 4) return null;
  const positive = recent.map((r) => r.value).filter((v) => v > 0);
  if (!positive.length) return null;
  const scale = median(positive);
  if (!scale || scale <= 0) return null;
  let run = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i].value < scale * 0.02) run++; else break;
  }
  const today = recent[recent.length - 1];
  // The first two days of a month are legitimately near-zero (ad credits, sheet not filled).
  if (run < 2 || dayOfMonth(today.d) <= 2) return null;
  // Report the FROZEN MONTH-TO-DATE TOTAL, not a "typical daily spend" — when a source
  // stalls there is often only one non-zero de-averaged day (the backfill in which the whole
  // month-to-date arrived at once), so a median over those is a month total wearing a daily
  // label: the exact mistake this feature exists to catch.
  return {
    days: run,
    since: recent[Math.max(0, recent.length - run)].d,
    frozenMtd: today.storedValue * dayOfMonth(today.d),
  };
}

// --- single-series scan --------------------------------------------------------

function scanSeries(fullHist, reportDate) {
  const raw = fullHist.filter((r) => r.d <= reportDate);
  if (!raw.length) return null;
  const rawToday = raw[raw.length - 1];
  if (rawToday.d !== reportDate) return null;
  if (EXCLUDE_KEYS.has(rawToday.metricKey)) return null;

  const reg = classify(rawToday);
  if (!reg) return null;

  const hist = reg.deAverage ? deAverage(raw) : raw;
  const today = hist[hist.length - 1];
  if (!today || today.d !== reportDate) return null;

  const prior = hist.slice(0, -1);
  // A newly launched report (lead_model began 11 Aug 2026) has too little history for the
  // normal bar. Rather than stay silent for two weeks, score it on the short window it has
  // and mark the finding provisional; it must also clear a higher threshold.
  const provisional = prior.length < MIN_HISTORY;
  if (prior.length < MIN_HISTORY_NEW) return null;

  // First two days of a month are legitimately near-zero for spend.
  if (reg.deAverage && dayOfMonth(today.d) <= 2) return null;

  const levels = prior.map((r) => r.value);
  const u = baseUnit(today.unit);
  const baseMean = mean(levels.slice(-BASELINE_DAYS));
  if (Math.abs(baseMean) < (MIN_BASE[u] ?? 5)) return null;
  if (reg.basis !== 'stock' && isCumulative(levels)) return null;

  let sample, observed;
  if (reg.basis === 'stock') {
    const deltas = [];
    for (let i = 1; i < prior.length; i++) deltas.push(prior[i].value - prior[i - 1].value);
    if (deltas.length < MIN_HISTORY_NEW - 1) return null;
    sample = deltas.slice(-BASELINE_DAYS);
    observed = today.value - prior[prior.length - 1].value;
  } else {
    sample = levels.slice(-BASELINE_DAYS);
    observed = today.value;
  }

  const mu = mean(sample), sd = stdev(sample, mu);
  const z = sd > 0 ? (observed - mu) / sd : observed === mu ? 0 : Math.sign(observed - mu) * 2;

  // Derived from history, NOT from the stored pctDelta — the funnel, usage and lead-flow
  // sections carry no pctDelta at all, so trusting the column would silently skip every
  // product and suvidha metric.
  const prevVal = prior[prior.length - 1].value;
  const dod = prevVal === 0 ? null : ((today.value - prevVal) / Math.abs(prevVal)) * 100;

  const belowBand = today.expectedLow != null && today.value < today.expectedLow;
  const aboveBand = today.expectedHigh != null && today.value > today.expectedHigh;
  const bandBreach = today.inRange === false &&
    (reg.good === 'up' ? belowBand : reg.good === 'down' ? aboveBand : belowBand || aboveBand);

  const zIsBad = reg.good === 'neutral' ? Math.abs(z) >= 2.5 : isBadMove(reg.good, z);
  const dodIsBad = reg.good === 'neutral' ? Math.abs(dod ?? 0) >= 25 : isBadMove(reg.good, dod);

  let streak = 0, streakMovePct = 0;
  if (reg.good !== 'neutral') {
    for (let i = hist.length - 1; i > 0; i--) {
      if (!isBadMove(reg.good, hist[i].value - hist[i - 1].value)) break;
      streak++;
    }
    if (streak > 0) {
      const from = hist[hist.length - 1 - streak].value;
      streakMovePct = from === 0 ? 0 : ((today.value - from) / Math.abs(from)) * 100;
    }
  }
  const streakCounts = streak >= 3 && Math.abs(streakMovePct) >= STREAK_MIN_MOVE;

  const wt = windowTrend(steadyState(hist, !!reg.deAverage));
  // Tier 3 is supporting detail — a slow drift in one app-usage feature is not worth an
  // executive's morning. Window trend ALONE only promotes tier 1-2; a tier 3 metric still
  // surfaces if it also breaches a band, a sigma or a streak.
  const windowBad = wt != null && reg.tier <= 2 && (
    reg.good === 'up' ? wt.pct <= -WINDOW_MIN_MOVE
      : reg.good === 'down' ? wt.pct >= WINDOW_MIN_MOVE
        : Math.abs(wt.pct) >= WINDOW_MIN_MOVE * 3);
  const windowGood = wt != null && reg.good === 'down' && wt.pct <= -WINDOW_MIN_MOVE;

  const label = reg.label || qualifyLabel(today);
  const sectionName = today.reportName.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  // Funnel rows label the STEP, not the metric — 'Hit an error window' means nothing without
  // 'Challan'. Build a name that stands alone on the page.
  const displayLabel = today.section === 'headline' ? label : `${label} — ${sectionName}`;

  const base = {
    kind: 'metric', report: reportOf(today.reportName), reportName: today.reportName,
    section: today.section, metricKey: today.metricKey, metricLabel: label, displayLabel,
    unit: LEAK_UNITS.has(u) || u === 'trips' ? 'count' : today.unit,
    value: today.value, storedValue: today.storedValue ?? null,
    priorValue: prevVal, pctDelta: dod,
    windowPct: wt ? wt.pct : null,
    windowPrior: wt ? wt.priorMedian : null,
    windowRecent: wt ? wt.recentMedian : null,
    tier: reg.tier, good: reg.good, basis: reg.basis, provisional,
    trail: hist.slice(-14).map((r) => r.value),
  };

  // Falling cost is genuine good news and worth saying out loud.
  if (windowGood && !bandBreach && !zIsBad && !dodIsBad && !streakCounts && !windowBad) {
    return {
      ...base, severity: 'good', score: Math.abs(wt.pct),
      expectedLow: null, expectedHigh: null, bandBreach: false,
      z, streak: 0, streakMovePct: 0, suspectDataGap: false,
    };
  }
  if (!bandBreach && !zIsBad && !dodIsBad && !streakCounts && !windowBad) return null;

  // A flow metric below anything seen in 60 days is far more often a broken pipeline than a
  // real business event. Say so, rather than reporting a catastrophe.
  const med = median(levels);
  const suspectDataGap = reg.basis === 'flow' && med > 0 &&
    today.value < 0.35 * med && today.value < Math.min(...levels);

  let score = 0;
  if (bandBreach) score += 40;
  if (zIsBad || (reg.good === 'neutral' && Math.abs(z) >= 2.5)) score += Math.min(Math.abs(z), 5) * 12;
  if (streakCounts) score += Math.min(streak - 2, 6) * 10;
  if (dodIsBad) score += Math.min(Math.abs(dod ?? 0), 60) * 0.4;
  if (windowBad) score += Math.min(Math.abs(wt.pct), 40) * 1.1;
  score *= TIER_WEIGHT[reg.tier] ?? 0.5;

  const watchBar = provisional ? WATCH_AT * PROVISIONAL_MULT : WATCH_AT;
  const critBar = provisional ? CRITICAL_AT * PROVISIONAL_MULT : CRITICAL_AT;
  const severity = score >= critBar ? 'critical' : score >= watchBar ? 'watch' : null;
  if (!severity) return null;

  return {
    ...base,
    expectedLow: today.expectedLow == null ? null : Number(today.expectedLow),
    expectedHigh: today.expectedHigh == null ? null : Number(today.expectedHigh),
    bandBreach, z, streak: streakCounts ? streak : 0, streakMovePct,
    windowPct: windowBad && wt ? wt.pct : null,
    score, severity, suspectDataGap,
  };
}

// --- expense component stalls (data integrity, not spend) ----------------------
//
// Spend monitoring shows only the combined Total Expense. But if a COMPONENT's source
// freezes, the combined total is silently understated — so the stall is reported once, as a
// data-integrity finding naming the component, without putting line items back on the page.
function scanExpenseStalls(byKey, reportDate) {
  const out = [];
  for (const [key, fullHist] of byKey) {
    const [reportName, section, metricKey] = key.split('|');
    if (section !== 'headline' || !EXPENSE_COMPONENTS[metricKey]) continue;
    const raw = fullHist.filter((r) => r.d <= reportDate);
    if (!raw.length || raw[raw.length - 1].d !== reportDate) continue;
    const daily = deAverage(raw);
    if (daily.length < 4) continue;
    const stall = expenseStall(daily);
    if (!stall) continue;
    const today = daily[daily.length - 1];
    out.push({
      kind: 'stall', report: 'business', reportName, section, metricKey,
      component: EXPENSE_COMPONENTS[metricKey],
      metricLabel: `${EXPENSE_COMPONENTS[metricKey]} expense`,
      displayLabel: `Total Expense is understated — ${EXPENSE_COMPONENTS[metricKey].toLowerCase()} source not updating`,
      unit: 'inr', value: 0, storedValue: today.storedValue,
      stallDays: stall.days, stallSince: stall.since, frozenMtd: stall.frozenMtd,
      pctDelta: null, expectedLow: null, expectedHigh: null, bandBreach: false,
      z: 0, streak: 0, streakMovePct: 0, windowPct: null,
      severity: 'critical', score: 95, suspectDataGap: true, provisional: false,
      tier: 1, good: 'down', basis: 'flow',
      trail: daily.slice(-14).map((r) => r.value),
    });
  }
  return out;
}

// --- divergence rules ----------------------------------------------------------
// Pairs that normally move together. When one falls and the other climbs on the same day the
// PAIR is the finding — the "revenue is degrading but trips went up" class of problem, which
// no single-metric threshold can see.
const DIVERGENCES = [
  { id: 'revenue_vs_trips', fell: 'total_revenue', rose: 'trips_created', fellMin: 8, roseMin: 3, tier: 1, report: 'business',
    headline: 'Revenue fell while trip volume rose',
    why: 'Demand held up but monetisation did not — points at take-rate, pricing or payment capture, not the top of the funnel.' },
  { id: 'revenue_vs_active', fell: 'total_revenue', rose: 'active_users_daily', fellMin: 8, roseMin: 3, tier: 1, report: 'business',
    headline: 'Revenue fell while daily active drivers rose',
    why: 'More drivers showed up and spent less. Check plan mix, failed payments, or a feature now giving away what used to be charged.' },
  { id: 'funnel_break', fell: 'trips_confirmed', rose: 'trips_created', fellMin: 10, roseMin: 3, tier: 1, report: 'business',
    headline: 'Trips created rose but confirmed trips fell',
    why: 'Conversion broke between creation and phone exchange — usually matching, notifications or a wallet-balance blocker.' },
  { id: 'wallet_float_builds', fell: 'wallet_consumption', rose: 'wallet_topup', fellMin: 10, roseMin: 5, tier: 2, report: 'business',
    headline: 'Drivers topped up more but spent less',
    why: 'Cash came in but did not convert to revenue — wallet float and the liability against it are building.' },
  { id: 'collection_vs_topup', fell: 'total_collection', rose: 'wallet_topup', fellMin: 8, roseMin: 5, tier: 2, report: 'business',
    headline: 'Total collection fell while wallet recharge rose',
    why: 'The mix shifted into wallet float and away from directly recognised collection.' },
  { id: 'onboarding_vs_subs', fell: 'subscription_revenue', rose: 'onboarded_users', fellMin: 10, roseMin: 5, tier: 2, report: 'business',
    headline: 'More drivers onboarded but subscription revenue fell',
    why: 'New drivers arriving and not converting to paid — check the onboarding-to-plan step.' },
  { id: 'liability_builds', fell: 'wallet_consumption', rose: 'driver_wallet_balance', fellMin: 10, roseMin: 3, tier: 2, report: 'business',
    headline: 'Wallet liability grew while consumption fell',
    why: 'Money owed to drivers accumulating faster than they spend it down.' },
  { id: 'suvidha_rev_vs_coll', fell: 'suvidha_total_revenue', rose: 'suvidha_total_collection', fellMin: 10, roseMin: 5, tier: 1, report: 'suvidha',
    headline: 'Suvidha collection rose but its revenue fell',
    why: 'More money passed through Suvidha while cabswale kept less of it — a service-charge or mix problem, not a volume problem.' },
  { id: 'suvidha_challan_split', fell: 'suvidha_challan_revenue', rose: 'suvidha_taxes_revenue', fellMin: 15, roseMin: 8, tier: 2, report: 'suvidha',
    headline: 'Challan revenue fell while tax revenue rose',
    why: 'The Suvidha mix shifted away from challan — check challan availability, settlement or a partner outage.' },
  { id: 'usage_vs_active', fell: 'total_app_users', rose: 'active_users_daily', fellMin: 8, roseMin: 3, tier: 2, report: 'product',
    headline: 'Active drivers rose but app screen users fell',
    why: 'Drivers are opening the app without reaching feature screens — check navigation, a broken home screen or event tracking.' },
  { id: 'lead_rev_vs_pipeline', fell: 'lead_revenue', rose: 'trips_created', fellMin: 10, roseMin: 5, tier: 1, report: 'lead',
    headline: 'Lead revenue fell while trips created rose',
    why: 'The pipeline filled but did not sell — check lead pricing, buyer demand or the sale flow.' },
  { id: 'lead_recovery_slips', fell: 'lead_recovery_pct', rose: 'trips_created', fellMin: 5, roseMin: 5, tier: 2, report: 'lead',
    headline: 'More trips created but a smaller share recovered',
    why: 'Wasted-trip recovery is not keeping pace with volume — the leak is growing in absolute terms.' },
];

function scanDivergences(latest) {
  const out = [];
  for (const rule of DIVERGENCES) {
    const a = latest.get(rule.fell), b = latest.get(rule.rose);
    if (!a || !b || a.pctDelta == null || b.pctDelta == null) continue;
    const fellBy = -a.pctDelta, roseBy = b.pctDelta;
    if (fellBy < rule.fellMin || roseBy < rule.roseMin) continue;
    if (Math.abs(a.value) < (MIN_BASE[baseUnit(a.unit)] ?? 5)) continue;
    if (Math.abs(b.value) < (MIN_BASE[baseUnit(b.unit)] ?? 5)) continue;
    const score = (fellBy + roseBy) * (TIER_WEIGHT[rule.tier] ?? 0.5);
    out.push({
      kind: 'divergence', report: rule.report, id: rule.id,
      metricKey: 'divergence_' + rule.id, metricLabel: rule.headline, displayLabel: rule.headline,
      headline: rule.headline, why: rule.why, tier: rule.tier,
      fell: { key: rule.fell, label: a.metricLabel, value: a.value, unit: a.unit, pctDelta: a.pctDelta },
      rose: { key: rule.rose, label: b.metricLabel, value: b.value, unit: b.unit, pctDelta: b.pctDelta },
      score, severity: score >= 25 ? 'critical' : 'watch',
      provisional: false, unit: 'inr',
    });
  }
  return out;
}

// --- margin squeeze ------------------------------------------------------------
// Deliberately NOT a same-day rule: both legs are 14-day window trends, because the squeeze
// that matters builds over a fortnight and never shows up as one bad Tuesday.
const SQUEEZE_RULES = [
  { id: 'margin_squeeze', revenue: 'total_revenue', cost: EXPENSE_TOTAL_KEY, tier: 1, report: 'business',
    label: 'Revenue is trending down while total expense trends up',
    why: 'A margin squeeze building over two weeks — each side alone might pass unnoticed, together they compound.' },
];

function scanSqueeze(windows) {
  const out = [];
  for (const rule of SQUEEZE_RULES) {
    const rev = windows.get(rule.revenue), cost = windows.get(rule.cost);
    if (!rev || !cost) continue;
    if (!(rev.pct <= -WINDOW_MIN_MOVE) || !(cost.pct >= WINDOW_MIN_MOVE)) continue;
    out.push({
      kind: 'squeeze', report: rule.report, id: rule.id,
      metricKey: 'squeeze_' + rule.id, metricLabel: rule.label, displayLabel: rule.label,
      headline: rule.label, why: rule.why, tier: rule.tier, unit: 'inr',
      revenue: { key: rule.revenue, pct: rev.pct, prior: rev.priorMedian, recent: rev.recentMedian },
      cost: { key: rule.cost, pct: cost.pct, prior: cost.priorMedian, recent: cost.recentMedian },
      score: (Math.abs(rev.pct) + cost.pct) * 1.4, severity: 'critical', provisional: false,
    });
  }
  return out;
}

// --- entry point ---------------------------------------------------------------

async function detectAnomalies(reportDate) {
  const byKey = await fetchHistory(reportDate);

  const all = [];
  const latest = new Map();
  const windows = new Map();
  const perReportScanned = {};
  let scanned = 0, grounded = 0;

  for (const fullHist of byKey.values()) {
    const raw = fullHist.filter((r) => r.d <= reportDate);
    const rawToday = raw[raw.length - 1];
    if (rawToday && rawToday.d === reportDate && !EXCLUDE_KEYS.has(rawToday.metricKey)) {
      const reg = classify(rawToday);
      if (reg) {
        scanned++;
        const rep = reportOf(rawToday.reportName);
        perReportScanned[rep] = (perReportScanned[rep] || 0) + 1;
        if (rawToday.inRange != null) grounded++;
        if (rawToday.section === 'headline') {
          const hist = reg.deAverage ? deAverage(raw) : raw;
          const today = hist[hist.length - 1];
          const prev = hist.length > 1 ? hist[hist.length - 2].value : null;
          if (today) {
            latest.set(rawToday.metricKey, {
              ...today,
              metricLabel: reg.label || today.metricLabel,
              pctDelta: prev == null || prev === 0 ? null : ((today.value - prev) / Math.abs(prev)) * 100,
            });
            const wt = windowTrend(steadyState(hist, !!reg.deAverage));
            if (wt) windows.set(rawToday.metricKey, wt);
          }
        }
      }
    }
    const f = scanSeries(fullHist, reportDate);
    if (f) all.push(f);
  }

  all.push(...scanExpenseStalls(byKey, reportDate));
  all.push(...scanDivergences(latest));
  all.push(...scanSqueeze(windows));
  all.sort((a, b) => b.score - a.score);

  // Cap how many findings any one source contributes — see MAX_PER_SECTION. Highest score
  // wins, so a funnel reports its worst stage rather than its whole journey.
  const perSource = {};
  const capped = [];
  for (const f of all) {
    const cap = MAX_PER_SECTION[f.section];
    if (cap && f.kind === 'metric' && f.severity !== 'good') {
      const k = `${f.reportName}|${f.section}`;
      perSource[k] = (perSource[k] || 0) + 1;
      if (perSource[k] > cap) continue;
    }
    capped.push(f);
  }

  const findings = capped.filter((f) => f.severity !== 'good');
  const positives = capped.filter((f) => f.severity === 'good');

  const byReport = {};
  for (const rep of REPORT_ORDER) {
    const items = findings.filter((f) => f.report === rep);
    byReport[rep] = {
      key: rep, ...REPORT_META[rep], findings: items,
      positives: positives.filter((f) => f.report === rep),
      scanned: perReportScanned[rep] || 0,
      critical: items.filter((f) => f.severity === 'critical').length,
    };
  }

  return {
    reportDate, findings, positives, byReport, order: REPORT_ORDER, windows,
    stats: {
      scanned, grounded, flagged: findings.length,
      critical: findings.filter((f) => f.severity === 'critical').length,
      watch: findings.filter((f) => f.severity === 'watch').length,
      good: positives.length,
      suppressed: all.length - capped.length,
    },
  };
}

module.exports = {
  detectAnomalies, classify, REGISTRY, DIVERGENCES, SQUEEZE_RULES,
  REPORT_META, REPORT_ORDER, reportOf, EXPENSE_TOTAL_KEY, EXPENSE_COMPONENTS,
  SKIP_SECTIONS, SKIP_REPORTS, EXCLUDE_KEYS, MAX_PER_SECTION,
};
