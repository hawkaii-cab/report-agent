const { query } = require('./reports/lib');
const path = require('path');
const fs = require('fs');

const DEFAULT_CFG = {
  heroTitle: "DAILY REPORT",
  deltaSuffix: "vs prev day",
  xLabelFormatter: (d) => d.slice(8), // 'YYYY-MM-DD' -> 'DD'
  includeMonthPage: true,
  includeForecastCaption: true,
  metricsTable: "ReportMetrics",
  seriesTable: "ReportTimeseries",
  subtitle: null, // null -> prettyDate(reportDate)
  sectionTitle: {}, // { [reportName]: { title, caption } } — overrides heading / chart caption
  chartCaption: null, // small clarifier under each section heading (e.g. what an x-axis point means)
  filePrefix: "report",
  mergedHorizons: true,
  includeYearPage: false,
  chartHeights: { single: 280, multi: 240, stacked: 280 },
};

let CFG = { ...DEFAULT_CFG };

async function run() {
  const renderCode = fs.readFileSync(path.join(__dirname, 'service', 'render.js'), 'utf8');
  let fixedCode = renderCode.replace(/require\("\.\.\/reports\//g, 'require("./reports/');
  fixedCode = fixedCode.replace(/require\("\.\/charts"\)/g, 'require("./service/charts")');
  fixedCode = fixedCode.replace(/require\('\.\/charts'\)/g, 'require("./service/charts")');
  
  const tempFile = path.join(__dirname, 'temp_render_test.js');
  const patch2 = fixedCode + '\nmodule.exports.runTest = async (reportDate, cfg) => { CFG = { ...DEFAULT_CFG, ...(cfg || {}) }; const data = await fetchData(reportDate); return buildDoc(data, reportDate); };';
  fs.writeFileSync(tempFile, patch2);
  
  try {
    const tempRender2 = require('./temp_render_test');
    const reportDate = '2026-06-04';
    const docDef = await tempRender2.runTest(reportDate, tempRender2.MERGED_CFG);
    
    // Find section with Trips Analytics
    let tripsSectionIdx = -1;
    for (let i = 0; i < docDef.content.length; i++) {
      const item = docDef.content[i];
      if (item && item.id === "pb-sec-trips") {
        tripsSectionIdx = i;
      }
    }
    
    if (tripsSectionIdx !== -1) {
      const el73 = docDef.content[tripsSectionIdx + 3];
      console.log("\n--- Element 73 (Trips Created Block) SVG analysis ---");
      const weeklySvg = el73.stack[3].svg;
      const monthlySvg = el73.stack[5].columns[2].stack[1].svg;
      
      console.log("Weekly SVG all paths:");
      let match;
      const pathRegex = /<path[^>]*d="([^"]*)"[^>]*>/g;
      while ((match = pathRegex.exec(weeklySvg)) !== null) {
        console.log(`Found path: ${match[0].slice(0, 150)}... (d length: ${match[1].length})`);
      }
      
      console.log("\nMonthly SVG all paths:");
      while ((match = pathRegex.exec(monthlySvg)) !== null) {
        console.log(`Found path: ${match[0].slice(0, 150)}... (d length: ${match[1].length})`);
      }
    }
  } finally {
    if (fs.existsSync(tempFile)) {
      fs.unlinkSync(tempFile);
    }
  }
}

run().catch(console.error);
