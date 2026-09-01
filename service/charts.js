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
    gridRight = 46, gridLeft = 6, gridTop = 12, gridBottom = 18 } = opts;
  const lblColor = labelColor || color; // point-number colour (kept readable, e.g. navy)
  const N = points.length;
  const labels = points.map((p) => xLabelFormatter(p.pointDate));
  const allLabels = partial ? [...labels, partial.label] : labels;
  const solid = partial
    ? [...points.map((p) => Number(p.value) || 0), null]
    : points.map((p) => Number(p.value) || 0);
  const series = [{
    type: 'line', data: solid, smooth: true, symbol: 'circle', symbolSize: 3,
    lineStyle: { color, width: 2.5 }, itemStyle: { color },
    areaStyle: { color: vGrad([{ offset: 0, color: rgba(color, 0.34) }, { offset: 1, color: rgba(color, 0.02) }]) },
    // Label every complete point (like the daily chart), not just the last.
    label: { show: true, position: 'top', fontSize: 7, fontWeight: 'bold', color: lblColor, distance: 3,
      formatter: (o) => (o.dataIndex < N ? fmtShort(o.value) : '') },
  }];
  if (partial && N) {
    const dashed = [...Array(N - 1).fill(null), Number(points[N - 1].value) || 0, Number(partial.value) || 0];
    // In-progress slope: thin dashed line + small hollow marker, in the partial colour.
    series.push({
      type: 'line', data: dashed, smooth: false, symbol: 'emptyCircle', symbolSize: 5,
      lineStyle: { color: partialColor, width: 1.5, type: 'dashed' },
      itemStyle: { color: partialColor },
      label: { show: true, position: 'top', fontSize: 7, color: lblColor,
        formatter: (o) => (o.dataIndex === allLabels.length - 1 ? fmtShort(o.value) : '') },
    });
  }
  return render(width, height, {
    grid: { left: gridLeft, right: gridRight, top: gridTop, bottom: gridBottom, containLabel: true },
    xAxis: { type: 'category', data: allLabels, boundaryGap: false,
      axisLine: { lineStyle: { color: '#d0d0d0' } }, axisTick: { show: false },
      // denseX (uniform short labels, e.g. months): show every label evenly. Otherwise
      // (wider date labels, e.g. weeks): let ECharts hide overlapping ones.
      axisLabel: { color: '#888', fontSize: denseX ? 7 : 8, interval: 0, hideOverlap: !denseX } },
    yAxis: { type: 'value', splitLine: { lineStyle: { color: '#eee' } },
      axisLabel: { color: '#aaa', fontSize: 8, formatter: fmtShort } },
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

module.exports = { areaChart, barChart, stackedAreaChart, areaBasicChart, miniTrendChart, waterfallChart, pctBarChart, fmtShort };
