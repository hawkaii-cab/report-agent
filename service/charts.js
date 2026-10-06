// Chart rendering for the executive PDF — Apache ECharts in SSR mode.
// echarts.init(null, …, { ssr: true, renderer: 'svg' }) renders a chart to an SVG
// string in pure Node (no browser, no node-canvas); pdfmake embeds that string via
// an { svg } node. `animation: false` keeps the SVG static and pdfmake-friendly.
//
// Two builders, one per data shape — both draw 7-day actual + 1-day AI.FORECAST
// projection with a 95% confidence band, in a caller-supplied accent colour:
//   areaChart — gradient-filled smooth line, for revenue trends
//   barChart  — rounded gradient bars, for daily counts
const echarts = require('echarts');

// Compact Indian-notation number for axis ticks / point labels (1.9L, 88k, 12).
function fmtShort(v) {
  const n = Number(v) || 0;
  const a = Math.abs(n);
  if (a >= 1e7) return (n / 1e7).toFixed(1).replace(/\.0$/, '') + 'Cr';
  if (a >= 1e5) return (n / 1e5).toFixed(1).replace(/\.0$/, '') + 'L';
  if (a >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
  return String(Math.round(n));
}

// '#rrggbb' + alpha -> 'rgba(r,g,b,a)', for gradient colour stops.
function rgba(hex, alpha) {
  const h = hex.replace('#', '');
  return `rgba(${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ` +
    `${parseInt(h.slice(4, 6), 16)}, ${alpha})`;
}

// Vertical (top -> bottom) linear gradient.
const vGrad = (stops) => ({ type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: stops });

// Shared geometry: actual over the first aN slots, forecast over the rest, plus the
// stacked confidence-band arrays. The forecast/band bridge the last actual point
// (index aN-1) so the projection visually continues from it.
//   actual   = [{ pointDate:'YYYY-MM-DD', value }]
//   forecast = [{ pointDate, value, low, high }]   (may be empty — then actual only)
function prep(actual, forecast) {
  const fc = forecast || [];
  const aN = actual.length;
  const hasFc = fc.length > 0;
  const allDates = [...actual.map((p) => p.pointDate), ...fc.map((p) => p.pointDate)];
  const n = allDates.length;
  const lastA = aN ? Number(actual[aN - 1].value) || 0 : 0;

  const actualData = [...actual.map((p) => Number(p.value) || 0), ...fc.map(() => null)];
  const fcLine = allDates.map((_, i) => {
    if (i === aN - 1) return hasFc ? lastA : null;
    if (i >= aN) return Number(fc[i - aN].value) || 0;
    return null;
  });
  const bandLow = allDates.map((_, i) => {
    if (i === aN - 1) return hasFc ? lastA : null;
    if (i >= aN) return Number(fc[i - aN].low) || 0;
    return null;
  });
  const bandHeight = allDates.map((_, i) => {
    if (i === aN - 1) return hasFc ? 0 : null;
    if (i >= aN) { const f = fc[i - aN]; return (Number(f.high) || 0) - (Number(f.low) || 0); }
    return null;
  });
  return { allDates, aN, n, actualData, fcLine, bandLow, bandHeight,
    fcValues: fc.map((p) => Number(p.value) || 0) };
}

// The two stacked series that draw the 95% confidence band (invisible lower bound +
// shaded high-low height) — ECharts' standard confidence-interval recipe.
function bandSeries(g, color) {
  return [
    { type: 'line', data: g.bandLow, stack: 'band', symbol: 'none', silent: true,
      smooth: true, lineStyle: { opacity: 0 }, areaStyle: { opacity: 0 } },
    { type: 'line', data: g.bandHeight, stack: 'band', symbol: 'none', silent: true,
      smooth: true, lineStyle: { opacity: 0 }, areaStyle: { color: rgba(color, 0.13) } },
  ];
}

// Common axes. boundaryGap=false hugs the line to the edges; true centres bars.
// xLabelFormatter maps a 'YYYY-MM-DD' point key to its axis tick (default: day-of-month).
function axes(g, boundaryGap, xLabelFormatter = (d) => d.slice(8)) {
  return {
    xAxis: {
      type: 'category', data: g.allDates.map(xLabelFormatter), boundaryGap,
      axisLine: { lineStyle: { color: '#d0d0d0' } }, axisTick: { show: false },
      axisLabel: { color: '#888', fontSize: 9 },
    },
    yAxis: {
      type: 'value', splitLine: { lineStyle: { color: '#eee' } },
      axisLabel: { color: '#aaa', fontSize: 9, formatter: fmtShort },
    },
  };
}

function render(width, height, option) {
  const chart = echarts.init(null, null, { renderer: 'svg', ssr: true, width, height });
  chart.setOption({ animation: false, ...option });
  const svg = chart.renderToSVGString();
  chart.dispose();
  return svg;
}

// Gradient-filled smooth area line + dashed forecast — for revenue trends.
function areaChart(actual, forecast, opts = {}) {
  const { width = 515, height = 210, color = '#2563eb', xLabelFormatter } = opts;
  const g = prep(actual, forecast);
  return render(width, height, {
    grid: { left: 6, right: 50, top: 24, bottom: 6, containLabel: true },
    ...axes(g, false, xLabelFormatter),
    series: [
      ...bandSeries(g, color),
      // actual — smooth line with a vivid->faint gradient fill
      { type: 'line', data: g.actualData, smooth: true, symbol: 'circle', symbolSize: 5,
        lineStyle: { color, width: 2.5 }, itemStyle: { color },
        areaStyle: { color: vGrad([
          { offset: 0, color: rgba(color, 0.40) },
          { offset: 1, color: rgba(color, 0.03) }]) },
        label: { show: true, position: 'top', fontSize: 9, fontWeight: 'bold', color,
          formatter: (o) => (o.dataIndex === g.aN - 1 ? fmtShort(o.value) : '') } },
      // forecast — dashed continuation
      { type: 'line', data: g.fcLine, smooth: true, symbol: 'circle', symbolSize: 4,
        lineStyle: { color, width: 2.5, type: 'dashed' }, itemStyle: { color },
        label: { show: true, position: 'top', fontSize: 9, color,
          formatter: (o) => (o.dataIndex === g.n - 1 ? fmtShort(o.value) : '') } },
    ],
  });
}

// Rounded gradient bars (solid actual, translucent forecast) — for daily counts.
function barChart(actual, forecast, opts = {}) {
  const { width = 515, height = 210, color = '#2563eb', xLabelFormatter } = opts;
  const g = prep(actual, forecast);
  const solidFill = vGrad([
    { offset: 0, color: rgba(color, 0.95) }, { offset: 1, color: rgba(color, 0.55) }]);
  const fcFill = vGrad([
    { offset: 0, color: rgba(color, 0.38) }, { offset: 1, color: rgba(color, 0.16) }]);
  // one bar series — per-point itemStyle: solid for actual slots, translucent for forecast
  const barData = g.allDates.map((_, i) => {
    const isFc = i >= g.aN;
    return {
      value: isFc ? g.fcValues[i - g.aN] : g.actualData[i],
      itemStyle: { color: isFc ? fcFill : solidFill, borderRadius: [3, 3, 0, 0] },
    };
  });
  return render(width, height, {
    grid: { left: 6, right: 50, top: 24, bottom: 6, containLabel: true },
    ...axes(g, true, xLabelFormatter),
    series: [
      ...bandSeries(g, color),
      { type: 'bar', data: barData, barWidth: '58%',
        showBackground: true, backgroundStyle: { color: rgba(color, 0.05) },
        label: { show: true, position: 'top', fontSize: 9, color,
          formatter: (o) => (o.dataIndex === g.aN - 1 || o.dataIndex === g.n - 1
            ? fmtShort(o.value) : '') } },
    ],
  });
}

// Stacked-area composition — each category a coloured band, bands sum to the total;
// the total's dashed 1-day forecast + 95% band continue from the top of the stack.
//   actualDates = ['YYYY-MM-DD' x7]
//   components  = [{ name, color, values:[7 numbers] }]  (bottom -> top of stack)
//   forecast    = [{ pointDate, value, low, high }]      (the total; may be empty)
function stackedAreaChart(actualDates, components, forecast, opts = {}) {
  const { width = 515, height = 210, xLabelFormatter = (d) => d.slice(8),
    showLegend = true, denseX = false } = opts;
  const FC = '#334155'; // slate — the total forecast, distinct from the category palette
  const fc = forecast || [];
  const aN = actualDates.length;
  const allDates = [...actualDates, ...fc.map((p) => p.pointDate)];
  const n = allDates.length;
  // total at the last actual day = sum of every component there — the stack's top edge
  const lastTotal = components.reduce((s, c) => s + (Number(c.values[aN - 1]) || 0), 0);

  const at = (i, pick) => {
    if (i === aN - 1) return fc.length ? pick.bridge : null;
    if (i >= aN) return pick.fc(fc[i - aN]);
    return null;
  };
  const fcLine = allDates.map((_, i) => at(i, { bridge: lastTotal, fc: (f) => Number(f.value) || 0 }));
  const bandLow = allDates.map((_, i) => at(i, { bridge: lastTotal, fc: (f) => Number(f.low) || 0 }));
  const bandHeight = allDates.map((_, i) =>
    at(i, { bridge: 0, fc: (f) => (Number(f.high) || 0) - (Number(f.low) || 0) }));

  // Per-day totals across all stacked components — labelled at the top of the stack.
  const totals = actualDates.map((_, i) =>
    components.reduce((s, c) => s + (Number(c.values[i]) || 0), 0));

  const compSeries = components.map((c, idx) => {
    const isTop = idx === components.length - 1;
    return {
      type: 'line', name: c.name, stack: 'comp',
      // Top band keeps a small marker per point so its per-day total label has an
      // anchor in SVG SSR (ECharts skips labels when symbol === 'none').
      symbol: isTop ? 'circle' : 'none', symbolSize: isTop ? 3 : 0, showSymbol: true,
      data: [...c.values.map((v) => Number(v) || 0), ...fc.map(() => null)],
      lineStyle: { width: 1, color: c.color }, itemStyle: { color: c.color },
      areaStyle: { color: rgba(c.color, 0.85) },
      ...(isTop ? {
        label: { show: true, position: 'top', fontSize: 9, fontWeight: 'bold', color: '#1f2937',
          formatter: (o) => (o.dataIndex < aN ? fmtShort(totals[o.dataIndex]) : '') },
      } : {}),
    };
  });

  return render(width, height, {
    legend: showLegend
      ? { data: components.map((c) => c.name), top: 0, left: 'center',
          itemWidth: 10, itemHeight: 8, itemGap: 14, textStyle: { fontSize: 8, color: '#555' } }
      : { show: false },
    grid: { left: 6, right: 50, top: showLegend ? 28 : 10, bottom: 6, containLabel: true },
    xAxis: { type: 'category', data: allDates.map(xLabelFormatter), boundaryGap: false,
      axisLine: { lineStyle: { color: '#d0d0d0' } }, axisTick: { show: false },
      axisLabel: { color: '#888', fontSize: denseX ? 7 : 9, interval: denseX ? 0 : 'auto', hideOverlap: !denseX } },
    yAxis: { type: 'value', splitLine: { lineStyle: { color: '#eee' } },
      axisLabel: { color: '#aaa', fontSize: 9, formatter: fmtShort } },
    series: [
      // 95% band of the total forecast (behind everything)
      { type: 'line', data: bandLow, stack: 'band', symbol: 'none', silent: true, smooth: true,
        lineStyle: { opacity: 0 }, areaStyle: { opacity: 0 } },
      { type: 'line', data: bandHeight, stack: 'band', symbol: 'none', silent: true, smooth: true,
        lineStyle: { opacity: 0 }, areaStyle: { color: rgba(FC, 0.12) } },
      // stacked category bands
      ...compSeries,
      // total — dashed 1-day forecast
      { type: 'line', data: fcLine, smooth: true, symbol: 'circle', symbolSize: 4,
        lineStyle: { color: FC, width: 2, type: 'dashed' }, itemStyle: { color: FC },
        label: { show: true, position: 'top', fontSize: 9, color: FC,
          formatter: (o) => (o.dataIndex === n - 1 ? fmtShort(o.value) : '') } },
    ],
  });
}

// Filled smooth area with EVERY actual point labelled, plus the standard dashed
// 1-day AI.FORECAST continuation and 95% band shared with the other chart types.
// Shorter default height so several stack on one page.
//   actual   = [{ pointDate:'YYYY-MM-DD', value }]
//   forecast = [{ pointDate, value, low, high }]  (optional; omit for actuals-only)
function areaBasicChart(actual, forecast, opts = {}) {
  const { width = 515, height = 140, color = '#2563eb', xLabelFormatter } = opts;
  const g = prep(actual, forecast);
  return render(width, height, {
    grid: { left: 6, right: 50, top: 22, bottom: 6, containLabel: true },
    ...axes(g, false, xLabelFormatter),
    series: [
      ...bandSeries(g, color),
      // actual — smooth filled area with a label at every point
      { type: 'line', data: g.actualData, smooth: true, symbol: 'circle', symbolSize: 5,
        lineStyle: { color, width: 2.5 }, itemStyle: { color },
        areaStyle: { color: vGrad([
          { offset: 0, color: rgba(color, 0.40) },
          { offset: 1, color: rgba(color, 0.03) }]) },
        label: { show: true, position: 'top', fontSize: 9, fontWeight: 'bold', color,
          formatter: (o) => (o.dataIndex < g.aN ? fmtShort(o.value) : '') } },
      // forecast — dashed continuation, label only the last point
      { type: 'line', data: g.fcLine, smooth: true, symbol: 'circle', symbolSize: 4,
        lineStyle: { color, width: 2.5, type: 'dashed' }, itemStyle: { color },
        label: { show: true, position: 'top', fontSize: 9, color,
          formatter: (o) => (o.dataIndex === g.n - 1 ? fmtShort(o.value) : '') } },
    ],
  });
}

// Small self-scaled trend for the merged report's weekly/monthly mini-charts: a filled
// area over `points` (complete periods) + an optional dashed hollow "to-date" point for the
// in-progress period (drawn in partialColor). points = [{ pointDate, value }].
function miniTrendChart(points, opts = {}) {
  const { width = 250, height = 120, color = '#2563eb', partialColor = '#FF653F',
    xLabelFormatter = (d) => d.slice(8), partial = null, denseX = false, labelColor = null,
    gridRight = 46, gridLeft = 6, gridTop = 12, gridBottom = 18,
    // yScale: fit the y-axis to the DATA RANGE instead of anchoring it at 0.
    // Off by default — for a FLOW (revenue, spend, counts) a 0-based axis is correct, because
    // the bar's height is the magnitude and zooming in would exaggerate noise.
    // Turn it on for a STOCK (a balance, a liability), where the level is huge, never near 0,
    // and the only thing worth reading is the movement: on a 0-based axis a wallet liability
    // that moved 0.05% week-on-week is a flat line pinned to the top of the chart.
    yScale = false,
    // valueFormatter: overrides fmtShort for BOTH the y-axis ticks and the point labels.
    // Needed whenever yScale zooms into a narrow band: fmtShort keeps one decimal, so a
    // liability axis spanning Rs.1,10,12,000-Rs.1,10,19,000 renders as seven identical
    // "1.1Cr" ticks. Pass a finer formatter there. Keep the two in step — axis and labels
    // reading different precisions is worse than either alone.
    valueFormatter = null,
    // estimatedHead: the first N points are RECONSTRUCTED, not measured. They are drawn as
    // their own dashed, muted segment that joins the solid line at index N, so an estimate can
    // never be mistaken for a reading. Mirror image of `partial`, which does the same for the
    // in-progress tail.
    estimatedHead = 0, estimatedColor = '#94a3b8',
    // labelMode: which measured points carry a value label.
    //   'all'   every point (default) — right for the 7-8 point charts
    //   'axis'  only the points whose DATE is printed on the x-axis (the xLabelEvery stride),
    //           so every value sits directly above its date. At ~30 points a label on every
    //           one overlaps into an unreadable band; on the stride they are as far apart as
    //           the dates, which were spaced to fit.
    labelMode = 'all',
    // xLabelEvery: print every Nth x-axis label, counted back from the LAST point so the
    // latest day is always labelled. 1 (default) keeps the current print-all behaviour.
    xLabelEvery = 1,
    // insetFirstLabel: left-align the first point's value label so it sits inside the plot.
    // The first point is ON the y-axis (boundaryGap is off), so a centred label straddles the
    // tick labels there — and on a zoomed stock axis it lands level with a tick and overprints it.
    insetFirstLabel = false } = opts;
  if (labelMode !== 'all' && labelMode !== 'axis') {
    throw new TypeError(`miniTrendChart: unknown labelMode '${labelMode}' (expected 'all' or 'axis')`);
  }
  if (!Number.isInteger(xLabelEvery) || xLabelEvery < 1) {
    throw new TypeError(`miniTrendChart: xLabelEvery must be a positive integer, got ${xLabelEvery}`);
  }
  const fmtVal = valueFormatter || fmtShort;
  const lblColor = labelColor || color; // point-number colour (kept readable, e.g. navy)
  const N = points.length;
  const labels = points.map((p) => xLabelFormatter(p.pointDate));
  const allLabels = partial ? [...labels, partial.label] : labels;
  const E = Math.max(0, Math.min(estimatedHead, N));
  // A value of exactly `null` is a GAP — a day with no reading — and stays null, so ECharts
  // breaks the line there instead of drawing a fake 0. Every existing caller passes numbers,
  // so for them this is the old `Number(v) || 0` unchanged.
  const vals = points.map((p) => (p.value === null ? null : Number(p.value) || 0));
  // Whether x slot i prints its date. The stride counts back from the LAST slot, so the latest
  // is always dated. The ONE predicate for both the axis and labelMode 'axis', so a value label
  // can only ever sit on a dated point and the two can never drift out of step.
  const xShown = (i) => (allLabels.length - 1 - i) % xLabelEvery === 0;
  // A measured, non-gap point, and — in 'axis' mode — one whose date is printed.
  const showLabel = (i) => i >= E && i < N && vals[i] !== null && (labelMode === 'all' || xShown(i));
  // The solid line starts at index E — the first MEASURED point. Everything before it is null
  // so the estimated segment below owns that stretch of the axis.
  const insetAt0 = insetFirstLabel && showLabel(0);
  const solidVals = vals.map((v, i) => {
    if (i < E) return null;
    // A per-item label merges over the series label, so the formatter below still applies.
    return i === 0 && insetAt0 ? { value: v, label: { align: 'left' } } : v;
  });
  const solid = partial ? [...solidVals, null] : solidVals;
  const series = [{
    type: 'line', data: solid, smooth: true, symbol: 'circle', symbolSize: 3,
    lineStyle: { color, width: 2.5 }, itemStyle: { color },
    areaStyle: { color: vGrad([{ offset: 0, color: rgba(color, 0.34) }, { offset: 1, color: rgba(color, 0.02) }]) },
    // Label every complete point (like the daily chart), not just the last — or only the
    // dated ones, per labelMode.
    label: { show: true, position: 'top', fontSize: 7, fontWeight: 'bold', color: lblColor, distance: 3,
      formatter: (o) => (showLabel(o.dataIndex) ? fmtVal(o.value) : '') },
  }];
  if (E) {
    // Estimated head: indices 0..E, the last of which is the first measured point, so the two
    // segments meet rather than leaving a visual gap.
    const estData = vals.map((v, i) => (i <= E ? v : null));
    series.push({
      type: 'line', data: estData, smooth: true, symbol: 'emptyCircle', symbolSize: 4,
      lineStyle: { color: estimatedColor, width: 2, type: 'dashed' },
      itemStyle: { color: estimatedColor },
      label: { show: true, position: 'top', fontSize: 7, color: estimatedColor, distance: 3,
        formatter: (o) => (o.dataIndex < E && o.value != null ? fmtVal(o.value) : '') },
    });
  }
  if (partial && N) {
    const dashed = [...Array(N - 1).fill(null), Number(points[N - 1].value) || 0, Number(partial.value) || 0];
    // In-progress slope: thin dashed line + small hollow marker, in the partial colour.
    series.push({
      type: 'line', data: dashed, smooth: false, symbol: 'emptyCircle', symbolSize: 5,
      lineStyle: { color: partialColor, width: 1.5, type: 'dashed' },
      itemStyle: { color: partialColor },
      label: { show: true, position: 'top', fontSize: 7, color: lblColor,
        formatter: (o) => (o.dataIndex === allLabels.length - 1 ? fmtVal(o.value) : '') },
    });
  }
  return render(width, height, {
    grid: { left: gridLeft, right: gridRight, top: gridTop, bottom: gridBottom, containLabel: true },
    xAxis: { type: 'category', data: allLabels, boundaryGap: false,
      axisLine: { lineStyle: { color: '#d0d0d0' } }, axisTick: { show: false },
      // denseX (uniform short labels, e.g. months): show every label evenly. Otherwise
      // (wider date labels, e.g. weeks): let ECharts hide overlapping ones.
      // xLabelEvery > 1 thins them on a fixed stride anchored on the last slot, so the
      // spacing stays even instead of whatever hideOverlap happens to leave.
      axisLabel: { color: '#888', fontSize: denseX ? 7 : 8, hideOverlap: !denseX,
        interval: xLabelEvery === 1 ? 0 : (i) => xShown(i) } },
    yAxis: { type: 'value', scale: yScale, splitLine: { lineStyle: { color: '#eee' } },
      axisLabel: { color: '#aaa', fontSize: 8, formatter: fmtVal } },
    series,
  });
}

// Month-to-date membership waterfall — floating-step bar bridge from an opening total
// through signed flow steps to a closing total. ECharts' standard waterfall recipe:
// an invisible "base" stack lifts each visible bar to its running-total position.
//   steps = [{ label, value, kind: 'total' | 'pos' | 'neg' | 'adj' }]
//     total — full bar from 0 (opening/closing), slate;
//     pos/neg — inflow/outflow step (value's sign is applied by kind), blue/orange;
//     adj — signed reconciliation step (net adjustment / drift), gray.
// Polarity palette validated with the dataviz six-checks (blue↔orange ΔE 31+ under CVD;
// slate/gray are the deliberate neutral anchors) — every bar carries a direct ± value
// label, so identity is never color-alone.
function waterfallChart(steps, opts = {}) {
  const { width = 515, height = 190 } = opts;
  const COLOR = { total: '#334155', pos: '#2563eb', neg: '#ea580c', adj: '#94a3b8' };
  let running = 0;
  const base = [], bars = [], deltas = [];
  for (const s of steps) {
    const raw = Number(s.value) || 0;
    if (s.kind === 'total') {
      base.push(0);
      bars.push({ value: raw, itemStyle: { color: COLOR.total, borderRadius: [3, 3, 0, 0] } });
      deltas.push(null);           // totals labelled with the plain value
      running = raw;
    } else {
      const signed = s.kind === 'neg' ? -Math.abs(raw) : raw;
      const start = running;
      running += signed;
      base.push(Math.min(start, running));
      bars.push({
        value: Math.abs(signed),
        itemStyle: { color: COLOR[s.kind], borderRadius: signed >= 0 ? [3, 3, 0, 0] : [0, 0, 3, 3] },
      });
      deltas.push(signed);
    }
  }
  return render(width, height, {
    grid: { left: 6, right: 12, top: 26, bottom: 6, containLabel: true },
    xAxis: {
      type: 'category', data: steps.map((s) => s.label),
      axisLine: { lineStyle: { color: '#d0d0d0' } }, axisTick: { show: false },
      axisLabel: { color: '#666', fontSize: 8, interval: 0 },
    },
    yAxis: {
      type: 'value', splitLine: { lineStyle: { color: '#eee' } },
      axisLabel: { color: '#aaa', fontSize: 9, formatter: fmtShort },
    },
    series: [
      { type: 'bar', stack: 'wf', data: base, silent: true,
        itemStyle: { color: 'transparent' } },
      { type: 'bar', stack: 'wf', data: bars, barWidth: '55%',
        label: { show: true, position: 'top', fontSize: 9, fontWeight: 'bold', color: '#1f2937',
          formatter: (o) => {
            const d = deltas[o.dataIndex];
            if (d === null) return fmtShort(o.value);
            return (d >= 0 ? '+' : '−') + fmtShort(Math.abs(d));
          } } },
    ],
  });
}

// Categorical percent bars (matches the style of the report's rounded bars): one bar
// per item, single accent hue (identity is carried by the axis labels, not color),
// every bar direct-labelled "NN%". Y axis fixed 0–max(40, data) so small rates don't
// visually inflate.
//   items = [{ label, value }]  (value in percent, 0–100)
function pctBarChart(items, opts = {}) {
  const { width = 250, height = 150, color = '#2563eb' } = opts;
  const fill = vGrad([
    { offset: 0, color: rgba(color, 0.95) }, { offset: 1, color: rgba(color, 0.55) }]);
  const maxVal = Math.max(40, ...items.map((it) => Number(it.value) || 0));
  return render(width, height, {
    grid: { left: 6, right: 10, top: 22, bottom: 4, containLabel: true },
    xAxis: {
      type: 'category', data: items.map((it) => it.label),
      axisLine: { lineStyle: { color: '#d0d0d0' } }, axisTick: { show: false },
      axisLabel: { color: '#666', fontSize: 8, interval: 0, hideOverlap: false },
    },
    yAxis: {
      type: 'value', max: Math.ceil(maxVal / 10) * 10, splitLine: { lineStyle: { color: '#eee' } },
      axisLabel: { color: '#aaa', fontSize: 9, formatter: (v) => v + '%' },
    },
    series: [{
      type: 'bar', barWidth: '55%',
      data: items.map((it) => ({ value: Number(it.value) || 0, itemStyle: { color: fill, borderRadius: [3, 3, 0, 0] } })),
      label: { show: true, position: 'top', fontSize: 9, fontWeight: 'bold', color: '#1f2937',
        formatter: (o) => o.value + '%' },
    }],
  });
}

// Stacked bars — two or more parts of one whole per period, e.g. leads sold vs leads expired
// unsold. Legend sits under the axis, as in the reference design.
//   labels = ['Jun 8', 'Jun 15', ...]  (already formatted for the axis)
//   series = [{ name, color, values: [n numbers] }]   bottom -> top of the stack
//
// opts.percent = true draws it as a 100% stack: every bar is full height and the segments are
// each period's SHARE, which is what makes the mix comparable across periods of very different
// size. Normalising throws the volume away, so the period's raw total is printed above each
// bar — without it a bar that is 100% expired out of 1 lead looks identical to one out of 500.
// A period with no data at all draws nothing rather than an empty full-height bar.
function stackedBarChart(labels, series, opts = {}) {
  const { width = 515, height = 150, showLegend = true, percent = false } = opts;
  const totals = labels.map((_, i) =>
    series.reduce((sum, s) => sum + (Number(s.values[i]) || 0), 0));
  const valueAt = (s, i) => {
    const raw = Number(s.values[i]) || 0;
    if (!percent) return raw;
    return totals[i] > 0 ? (raw / totals[i]) * 100 : null; // null => nothing drawn
  };
  // Every real segment carries its own share label; a zero-height phantom bar stacked on top
  // carries the period total. (One ECharts series has one label, so the total needs its own
  // series — it is left out of legend.data, so it never shows up in the legend.)
  const barSeries = series.map((s) => ({
    type: 'bar', name: s.name, stack: 'total', barMaxWidth: 34,
    data: labels.map((_, i) => valueAt(s, i)),
    // Near-flat fill: a strong gradient would put each segment's pale end against the
    // next segment's dark end, reading as a band that isn't in the data.
    itemStyle: {
      color: vGrad([{ offset: 0, color: rgba(s.color, 0.95) }, { offset: 1, color: rgba(s.color, 0.87) }]),
    },
    label: percent
      ? { show: true, position: 'inside', fontSize: 7.5, fontWeight: 'bold', color: '#FFFFFF',
          formatter: (o) => (o.value >= 12 ? Math.round(o.value) + '%' : '') }
      : { show: false },
  }));
  if (percent) {
    barSeries.push({
      type: 'bar', stack: 'total', barMaxWidth: 34, silent: true,
      data: labels.map(() => 0),
      itemStyle: { color: 'transparent' },
      label: { show: true, position: 'top', fontSize: 7, color: '#6b7280',
        formatter: (o) => (totals[o.dataIndex] > 0 ? fmtShort(totals[o.dataIndex]) : '') },
    });
  }
  return render(width, height, {
    legend: showLegend
      ? { data: series.map((s) => s.name), bottom: 0, left: 'center', itemWidth: 10, itemHeight: 8,
          itemGap: 16, textStyle: { fontSize: 8, color: '#555' } }
      : { show: false },
    // Extra right padding in percent mode: the total sits centred above the last bar and
    // would otherwise be clipped by the grid edge (a 3-digit total loses its last digit).
    grid: { left: 6, right: percent ? 24 : 14, top: percent ? 20 : 12, bottom: showLegend ? 20 : 4, containLabel: true },
    xAxis: {
      type: 'category', data: labels,
      axisLine: { lineStyle: { color: '#d0d0d0' } }, axisTick: { show: false },
      axisLabel: { color: '#888', fontSize: 8, interval: 0, hideOverlap: false },
    },
    yAxis: percent
      ? { type: 'value', max: 100, splitLine: { lineStyle: { color: '#eee' } },
          axisLabel: { color: '#aaa', fontSize: 8, formatter: (v) => v + '%' } }
      : { type: 'value', minInterval: 1, splitLine: { lineStyle: { color: '#eee' } },
          axisLabel: { color: '#aaa', fontSize: 8, formatter: fmtShort } },
    series: barSeries,
  });
}

// Lead-model recovery flow — a Sankey-style band diagram of the wasted-trip recovery
// engine, hand-rolled as an SVG string. Every other chart here is ECharts SSR; this one needs
// exact control of band geometry and in-band labels, which a generic sankey series does not
// give. pdfmake embeds it through the same { svg } node as the ECharts output.
//
//   Trips created --+-- Called (number exchange) ..... the existing model, flow ends here
//                   +-- Wasted (uncalled) --+-- never entered the panel (leaks away)
//                                           +-- Into the lead panel --+-- Sold (unlocked)
//                                                                     +-- Expired unsold
//                                                                     +-- Still open
//
// "Still open" is the deliberate remainder — converted minus sold minus expired. It covers
// both a lead that is priced and inside its validity window AND one not yet priced; neither
// has an outcome, and lumping them keeps the outcome bands summing exactly to the panel.
//
// Band heights are proportional to `created`, EXCEPT that any non-zero stage is floored at
// MIN_BAND pt — a stage of 3 trips out of 3,000 must still read as a visible band rather than
// vanish. Every band therefore carries its own printed count: the geometry shows the shape,
// the labels carry the truth.
//   stages = { created, called, wasted, converted, sold, expired }
function recoveryFlowChart(stages, opts = {}) {
  const {
    width = 515, height = 250,
    // Semantic colours, on-brand: indigo = the existing number-exchange model, neutral gray
    // = wasted, gold = sold (money recovered), coral = expired (wasted a second time).
    calledColor = '#1E104E', wastedColor = '#9FAAB6', leakColor = '#E8ECEF',
    soldColor = '#E0A21A', expiredColor = '#FF653F', openColor = '#C7D0D8',
    ink = '#1E104E', muted = '#6b7280',
  } = opts;

  const n = (v) => Math.max(0, Number(v) || 0);
  const created = n(stages.created), called = n(stages.called), wasted = n(stages.wasted);
  const converted = n(stages.converted), sold = n(stages.sold), expired = n(stages.expired);
  const stillOpen = Math.max(0, converted - sold - expired);

  const fmt = (v) => Math.round(v).toLocaleString('en-IN');
  const pct = (a, b) => {
    if (!(b > 0)) return '—';
    const p = (a / b) * 100;
    return (p > 0 && p < 10 ? p.toFixed(1) : String(Math.round(p))) + '%';
  };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  if (created <= 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="54" viewBox="0 0 ${width} 54">` +
      `<text x="${width / 2}" y="30" font-family="Ubuntu, sans-serif" font-size="8" fill="${muted}" ` +
      `text-anchor="middle">No trips created in this window yet.</text></svg>`;
  }

  const PAD_T = 17;       // top caption row
  const GAP = 15;         // white channel between the called flow and the wasted flow
  const BOT_ROWS = 34;    // two caption rows under the bands
  const LEGEND_H = 40;
  const TRACK = height - PAD_T - BOT_ROWS - LEGEND_H;
  const MIN_BAND = 2.6;
  const xTaper = Math.round(width * 0.30);  // where the wasted band starts narrowing
  const xSplit = Math.round(width * 0.52);  // where the panel splits into outcomes

  const txt = (x, y, s, o = {}) =>
    `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="Ubuntu, sans-serif" ` +
    `font-size="${o.size || 6.6}" fill="${o.fill || muted}"` +
    `${o.bold ? ' font-weight="bold"' : ''}${o.anchor ? ` text-anchor="${o.anchor}"` : ''}` +
    `${o.spacing ? ` letter-spacing="${o.spacing}"` : ''}>${esc(s)}</text>`;
  const rect = (x, y, w, h, fill) =>
    `<rect x="${x}" y="${y.toFixed(2)}" width="${w}" height="${Math.max(0, h).toFixed(2)}" fill="${fill}"/>`;
  // Cubic-bezier band between two vertical edges — the Sankey ribbon.
  const ribbon = (x0, y0t, y0b, x1, y1t, y1b, fill) => {
    const cx = (x0 + x1) / 2;
    return `<path d="M${x0},${y0t.toFixed(2)} C${cx},${y0t.toFixed(2)} ${cx},${y1t.toFixed(2)} ` +
      `${x1},${y1t.toFixed(2)} L${x1},${y1b.toFixed(2)} C${cx},${y1b.toFixed(2)} ${cx},` +
      `${y0b.toFixed(2)} ${x0},${y0b.toFixed(2)} Z" fill="${fill}"/>`;
  };

  const out = [];
  const usable = TRACK - GAP;
  const scale = usable / created;
  const band = (v) => (v > 0 ? Math.max(v * scale, MIN_BAND) : 0);

  // --- level 1: created splits into called + wasted (they sum to created by construction) ---
  let hCalled = band(called), hWasted = band(wasted);
  const fit = usable / Math.max(usable, hCalled + hWasted); // undo any overshoot from the floor
  hCalled *= fit; hWasted *= fit;
  const yCalled = PAD_T;
  const yWasted = yCalled + hCalled + GAP;
  const yWastedBot = yWasted + hWasted;

  // --- level 2: every wasted trip lands in exactly one of four outcomes, so the right-hand
  // stack always fills the wasted band exactly — no ragged white space when the panel is
  // still small. "Never listed" is the share that was wasted but never entered the panel. ---
  const neverListed = Math.max(0, wasted - converted);
  // `den`/`denLabel` are the share each outcome is quoted against — the three panel outcomes
  // against the panel, "never listed" against everything wasted. Carried on the band so a
  // callout can print the same share the captions do.
  const outcomes = [
    { v: sold, color: soldColor, label: 'Sold', onDark: true, den: converted, denLabel: 'of panel' },
    { v: expired, color: expiredColor, label: 'Expired unsold', onDark: true, den: converted, denLabel: 'of panel' },
    { v: stillOpen, color: openColor, label: 'Still open', onDark: false, den: converted, denLabel: 'of panel' },
    { v: neverListed, color: leakColor, label: 'Never listed', onDark: false, den: wasted, denLabel: 'of wasted' },
  ].filter((o) => o.v > 0);

  const SPLIT_GAP = 2;                                     // hairline between outcome bands
  const gaps = Math.max(0, outcomes.length - 1) * SPLIT_GAP;
  // Heights proportional to `wasted`, floored so a handful of trips still shows, then
  // normalised so the stack (bands + hairlines) is exactly as tall as the wasted band.
  const raw = outcomes.map((o) => (wasted > 0 ? Math.max((o.v / wasted) * hWasted, MIN_BAND) : 0));
  const rawSum = raw.reduce((s, h) => s + h, 0) || 1;
  const norm = raw.map((h) => (h / rawSum) * Math.max(0, hWasted - gaps));

  // called — constant-height band running the full width
  out.push(rect(0, yCalled, width, hCalled, calledColor));
  // wasted — solid to xTaper, then fans into its outcome bands
  out.push(rect(0, yWasted, xTaper, hWasted, wastedColor));

  let ySrc = yWasted, yDst = yWasted;
  const placed = [];
  outcomes.forEach((o, i) => {
    const hSrc = (raw[i] / rawSum) * hWasted;              // its slice of the solid band
    const h = norm[i];                                     // its band on the right
    out.push(ribbon(xTaper, ySrc, ySrc + hSrc, xSplit, yDst, yDst + h, o.color));
    out.push(rect(xSplit, yDst, width - xSplit, h, o.color));
    placed.push({ ...o, y: yDst, h });
    ySrc += hSrc;
    yDst += h + SPLIT_GAP;
  });

  // --- in-band labels, only where the band is tall enough to hold the text ---
  if (hCalled >= 13) out.push(txt(11, yCalled + hCalled / 2 + 3, `Called · ${fmt(called)}`,
    { size: 8.5, bold: true, fill: '#FFFFFF' }));
  if (hWasted >= 13) out.push(txt(11, yWasted + hWasted / 2 + 3, `Wasted · ${fmt(wasted)}`,
    { size: 8.5, bold: true, fill: ink }));
  placed.forEach((o) => {
    if (o.h < 11) return;
    out.push(txt(xSplit + 9, o.y + o.h / 2 + 3, `${o.label} · ${fmt(o.v)}`,
      { size: 8, bold: true, fill: o.onDark ? '#FFFFFF' : ink }));
  });

  // --- callouts for the hairline bands ---
  // A stage of a dozen leads out of thousands is floored to a 2.6pt band: it is visible, but it
  // cannot hold its own label, and a caption parked at the foot of the chart names a line the
  // eye can't connect it to (that was the old EXPIRED UNSOLD caption — it sat under "Never
  // listed", four bands away from the coral hairline it described). Each unlabelled band now
  // prints its label in its own colour inside the free right-hand space of the roomiest band
  // below it, with a leader line running back up to the hairline it names.
  // `Sold` is exempt: its caption already sits in the white channel immediately above the
  // stack, touching its own band.
  const calloutFor = {};   // label -> true, so the fallback captions know what was drawn
  placed.forEach((o, i) => {
    if (o.h >= 11 || o.label === 'Sold') return;
    // roomiest band below — the leader may cross the bands in between, which is what makes it
    // readable as a pointer rather than as another band's label.
    const host = placed.slice(i + 1).filter((b) => b.h >= 16).sort((a, b) => b.h - a.h)[0];
    if (!host) return;
    const hostY = host.y + 11 + Object.keys(calloutFor).length * 11; // stack multiple callouts
    if (hostY > host.y + host.h - 4) return;
    const lx = width - 6;
    out.push(`<path d="M${lx},${(o.y + o.h / 2).toFixed(2)} L${lx},${(hostY - 2.5).toFixed(2)} ` +
      `L${lx - 4},${(hostY - 2.5).toFixed(2)}" stroke="${o.color}" stroke-width="0.9" fill="none"/>`);
    out.push(txt(lx - 7, hostY, `${o.label.toUpperCase()} · ${fmt(o.v)} · ${pct(o.v, o.den)} ${o.denLabel}`,
      { bold: true, spacing: 0.5, anchor: 'end', fill: o.color }));
    calloutFor[o.label] = true;
  });

  // --- captions. The top row frames the source and the called branch; the sold caption sits
  // in the white channel just above the split; the handoff sits under the taper. ---
  out.push(txt(0, 10, `TRIPS CREATED · ${fmt(created)}`, { bold: true, spacing: 0.5 }));
  out.push(txt(width, 10, `CALLED (NUMBER EXCHANGE) · ${fmt(called)} · ${pct(called, created)}`,
    { bold: true, spacing: 0.5, anchor: 'end', fill: calledColor }));
  if (sold > 0) {
    out.push(txt(width, yWasted - 4, `LEADS SOLD · ${fmt(sold)} · ${pct(sold, converted)} of panel`,
      { bold: true, spacing: 0.5, anchor: 'end', fill: soldColor }));
  }
  const row1 = yWastedBot + 12;
  out.push(txt(xTaper + (xSplit - xTaper) / 2, row1,
    `WASTED INTO LEAD PANEL · ${fmt(converted)} · ${pct(converted, wasted)} of wasted`,
    { bold: true, spacing: 0.5, anchor: 'middle' }));
  // Fallback only: when the expired band is tall enough to carry its own in-band label, or
  // when no band below had room for a callout, the count still has to appear somewhere.
  if (expired > 0 && !calloutFor['Expired unsold']) {
    const expiredBand = placed.find((o) => o.label === 'Expired unsold');
    if (!(expiredBand && expiredBand.h >= 11)) {
      out.push(txt(width, row1, `EXPIRED UNSOLD · ${fmt(expired)} · ${pct(expired, converted)} of panel`,
        { bold: true, spacing: 0.5, anchor: 'end', fill: expiredColor }));
    }
  }

  // --- legend: 3 x 2, one entry per band the eye has to tell apart ---
  const legend = [
    [calledColor, 'Number-exchange trips (existing model)'],
    [wastedColor, 'Wasted trips entering the lead panel'],
    [soldColor, 'Leads sold — number unlocked'],
    [expiredColor, 'Leads expired unsold (lost twice)'],
    [openColor, 'Still open — no verdict yet'],
    [leakColor, 'Wasted, never listed as a lead'],
  ];
  const colW = Math.floor(width / 3);
  const legTop = height - LEGEND_H + 10;
  legend.forEach(([color, label], i) => {
    const lx = (i % 3) * colW;
    const ly = legTop + Math.floor(i / 3) * 14;
    out.push(`<circle cx="${lx + 4.5}" cy="${(ly - 2.5).toFixed(1)}" r="4.2" fill="${color}"/>`);
    out.push(txt(lx + 13, ly, label, { size: 7.2, fill: ink }));
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}">${out.join('')}</svg>`;
}

// Weekly driver growth accounting, one chart: stacked bars of retained / new / resurrected above
// zero, churned below it, and the quick ratio as a line drawn OVER the bars on its own right-hand
// axis. The dashed line marks 1.0 (break-even); each quick-ratio point is green at or above 1.0 and
// red below it, and its value sits in a white box so it stays legible over the bars.
//   labels = ['29 Jun', ...]; rows = [{ retained, new, resurrected, churned, active, qr }]
function growthAccountingChart(labels, rows, opts = {}) {
  const { width = 515, height = 360,
    colors = { retained: '#1E104E', new: '#FF653F', resurrected: '#FFC85C', churned: '#9CA3AF', qr: '#0EA5E9' },
    up = '#16a34a', down = '#dc2626' } = opts;
  const maxActive = Math.max(...rows.map((r) => r.active));
  const maxChurn = Math.max(...rows.map((r) => r.churned));
  // Left (counts) axis, hidden — every bar carries its own labels.
  const lMin = -maxChurn * 1.15;
  const lMax = maxActive * 1.1;
  // Right (ratio) axis: always includes 1.0. The ratio line runs inside the Retained segments —
  // above the zero line, below the Retained labels (drawn at the segment tops) — so no point or
  // value label covers a bar label. Positions are fractions of the grid height from the bottom.
  const qs = rows.map((r) => r.qr).filter((v) => v != null);
  const qLo = Math.min(1, ...qs), qHi = Math.max(1, ...qs);
  const zeroAt = -lMin / (lMax - lMin);
  const lowestRetainedTop = zeroAt + Math.min(...rows.map((r) => r.retained)) / (lMax - lMin);
  const pLo = zeroAt + 0.07;
  const pHi = Math.max(lowestRetainedTop - 0.11, pLo + 0.1);
  const R = Math.max(qHi - qLo, 0.05) / (pHi - pLo);
  const rMin = qLo - pLo * R;
  const rMax = rMin + R;
  const ticks = [];
  for (let t = Math.ceil(rMin * 10) / 10; t <= rMax + 1e-9; t += 0.1) ticks.push(Math.round(t * 10) / 10);
  const segLabel = (color, position = 'inside') => ({
    show: true, position, fontSize: 7, color,
    formatter: (o) => (Math.abs(o.value) >= maxActive * 0.045 ? fmtShort(o.value) : ''),
  });
  const bar = (name, key, color, labelColor, sign = 1, labelPos) => ({
    type: 'bar', name, stack: 'g', barWidth: '56%', yAxisIndex: 0,
    data: rows.map((r) => sign * r[key]), itemStyle: { color },
    label: segLabel(labelColor, labelPos),
  });
  return render(width, height, {
    textStyle: { fontFamily: 'Ubuntu' },
    legend: { top: 0, itemWidth: 10, itemHeight: 8, itemGap: 14, textStyle: { fontSize: 8.5, color: '#1E104E' },
      data: ['Retained', 'New', 'Resurrected', 'Churned', 'Quick ratio'] },
    grid: { left: 8, right: 36, top: 30, bottom: 20 },
    xAxis: { type: 'category', data: labels, axisTick: { show: false },
      axisLine: { lineStyle: { color: '#d1d5db' } }, axisLabel: { fontSize: 8, color: '#1E104E' } },
    yAxis: [
      { type: 'value', min: lMin, max: lMax, show: false },
      { type: 'value', min: rMin, max: rMax, position: 'right',
        name: 'Quick ratio', nameGap: 8, nameTextStyle: { fontSize: 7.5, color: colors.qr, fontWeight: 'bold', align: 'right' },
        axisLine: { show: true, lineStyle: { color: colors.qr } }, axisTick: { show: false }, splitLine: { show: false },
        axisLabel: { fontSize: 7.5, color: colors.qr, customValues: ticks, formatter: (v) => v.toFixed(1) } },
    ],
    series: [
      bar('Retained', 'retained', colors.retained, '#FFFFFF', 1, 'insideTop'),
      bar('New', 'new', colors.new, '#FFFFFF'),
      bar('Resurrected', 'resurrected', colors.resurrected, '#1E104E'),
      // Invisible bar on top of the stack carrying each week's active-driver total.
      { type: 'bar', name: 'total', stack: 'g', yAxisIndex: 0, data: rows.map(() => 0),
        itemStyle: { color: 'transparent' },
        label: { show: true, position: 'top', fontSize: 8, fontWeight: 'bold', color: '#1E104E',
          formatter: (o) => fmtShort(rows[o.dataIndex].active) } },
      { ...bar('Churned', 'churned', colors.churned, '#FFFFFF', -1),
        label: { show: true, position: 'bottom', fontSize: 7.5, color: '#6b7280', formatter: (o) => '−' + fmtShort(-o.value) } },
      { type: 'line', name: 'Quick ratio', yAxisIndex: 1, z: 10, symbol: 'circle', symbolSize: 8,
        // Labels sit on the far side of the 1.0 line from it, so none are struck through by it.
        data: rows.map((r) => ({ value: r.qr,
          itemStyle: { color: r.qr >= 1 ? up : down, borderColor: '#FFFFFF', borderWidth: 1.5 },
          label: { position: r.qr >= 1 ? 'top' : 'bottom', color: r.qr >= 1 ? up : down } })),
        lineStyle: { color: colors.qr, width: 2.5, shadowColor: '#FFFFFF', shadowBlur: 3 },
        itemStyle: { color: colors.qr },
        label: { show: true, fontSize: 8, fontWeight: 'bold', distance: 5,
          backgroundColor: '#FFFFFF', borderRadius: 2, padding: [1, 3],
          formatter: (o) => (o.value == null ? '' : Number(o.value).toFixed(2)) },
        markLine: { silent: true, symbol: 'none', lineStyle: { color: up, type: 'dashed', width: 1.2 },
          label: { show: false }, data: [{ yAxis: 1 }] } },
    ],
  });
}

module.exports = { areaChart, barChart, stackedAreaChart, areaBasicChart, miniTrendChart, waterfallChart, pctBarChart, stackedBarChart, recoveryFlowChart, growthAccountingChart, fmtShort };
