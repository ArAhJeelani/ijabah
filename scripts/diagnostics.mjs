// Engineering metrics, measured locally. Nothing is sent anywhere and no personal data is read.
//
//   npm run build
//   npm run diagnostics                      # bundle, precache, catalog, recommendation timing
//   npm run diagnostics -- --coverage        # also runs the tests with coverage (slower)
//   npm run diagnostics -- --save before.json            # keep these numbers
//   npm run diagnostics -- --compare before.json         # show the difference from saved numbers
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { duas } from "../src/data/duas.ts";
import { approvedDuas } from "../src/data/approvedDuas.ts";
import { featuredToday, isFeatureEligible } from "../src/state/personalization.ts";

const args = process.argv.slice(2);
const option = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const kb = bytes => `${(bytes / 1024).toFixed(2)} kB`;
const metrics = {};

// 1. Production bundle ---------------------------------------------------------------
if (existsSync("dist/index.html")) {
  const size = file => {
    const bytes = readFileSync(join("dist", file));
    return { raw: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length };
  };
  const html = readFileSync("dist/index.html", "utf8");
  const entry = html.match(/src="\/(assets\/index-[^"]+\.js)"/)?.[1];
  const assets = readdirSync("dist/assets").filter(name => /\.(js|css)$/.test(name));
  const total = ext => assets.filter(name => name.endsWith(ext)).map(name => size(`assets/${name}`))
    .reduce((sum, item) => ({ raw: sum.raw + item.raw, gzip: sum.gzip + item.gzip }), { raw: 0, gzip: 0 });
  const chunk = prefix => {
    const name = assets.find(file => file.startsWith(prefix) && file.endsWith(".js"));
    return name ? size(`assets/${name}`) : null;
  };
  metrics.bundle = {
    entry: entry ? size(entry) : null,
    allJs: total(".js"),
    allCss: total(".css"),
    todayChunk: chunk("TodayPage-"),
    diagnosticsChunk: chunk("TodayDiagnostics-"),
  };
  const worker = existsSync("dist/sw.js") ? readFileSync("dist/sw.js", "utf8") : "";
  const precache = JSON.parse(worker.match(/const PRECACHE = (\[.*?\]);/)?.[1] ?? "[]");
  metrics.precache = {
    files: precache.length,
    bytes: precache.reduce((sum, path) => sum + (existsSync(join("dist", path)) ? readFileSync(join("dist", path)).length : 0), 0),
    cacheName: worker.match(/const CACHE_NAME = "([^"]+)"/)?.[1] ?? null,
  };
} else {
  console.warn("No dist/ folder. Run npm run build first to measure the bundle.");
}

// 2. Catalog ------------------------------------------------------------------------------
metrics.catalog = {
  total: duas.length,
  featureEligible: duas.filter(isFeatureEligible).length,
  publishedByResearchPipeline: approvedDuas.length,
};

// 3. Recommendation timing ----------------------------------------------------------------
function bench(catalog, runs) {
  const ids = catalog.map(dua => dua.id);
  const input = {
    catalog, today: "2026-12-03", minuteOfDay: 21 * 60,
    savedIds: ids.slice(0, 10),
    interests: [{ label: "Students", categories: ["Knowledge", "Guidance"], duaIds: ids.slice(3, 8) }],
    recentlyRead: ids.slice(10, 20),
    featured: ids.slice(20, 40).map((id, i) => ({ id, day: `2026-11-${String(10 + i).padStart(2, "0")}` })),
    schedules: [{ duaIds: ids.slice(0, 3), time: "21:30", laterToday: true }],
  };
  for (let i = 0; i < 50; i++) featuredToday(input); // warm up the JIT
  const times = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    featuredToday(input);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return { catalogSize: catalog.length, runs, medianMs: times[runs >> 1], p95Ms: times[Math.floor(runs * 0.95)] };
}
// The stress catalog repeats the real one with new IDs, to see how the engine scales.
const stress = Array.from({ length: 40 }, (_, copy) => duas.map(dua => ({ ...dua, id: `${dua.id}~${copy}` }))).flat();
metrics.recommendation = { real: bench(duas, 2000), stress: bench(stress, 200) };

// 4. Test coverage (optional) -------------------------------------------------------------
if (args.includes("--coverage")) {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  const files = pkg.scripts.test.replace(/^node /, "").split(" ").filter(part => !part.startsWith("--"));
  const run = spawnSync(process.execPath, ["--experimental-strip-types", "--experimental-test-coverage", "--test", ...files],
    { encoding: "utf8", shell: false, maxBuffer: 64 * 1024 * 1024 });
  const output = run.stdout + run.stderr;
  const all = output.match(/all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/);
  const tests = output.match(/ℹ tests (\d+)[\s\S]*?ℹ pass (\d+)[\s\S]*?ℹ fail (\d+)/);
  metrics.coverage = {
    linePercent: all ? Number(all[1]) : null, branchPercent: all ? Number(all[2]) : null, functionPercent: all ? Number(all[3]) : null,
    tests: tests ? { total: Number(tests[1]), pass: Number(tests[2]), fail: Number(tests[3]) } : null,
    note: "Covers code the Node test runner imports (state, utils, data, server, Edge Function helpers). React components are not unit-tested here.",
  };
}

// Report ------------------------------------------------------------------------------------
const lines = ["# Ijabah engineering metrics", "", `Measured ${new Date().toISOString()} on Node ${process.version}.`, ""];
if (metrics.bundle) {
  const b = metrics.bundle;
  lines.push("## Bundle (production build)", "",
    "| File | Raw | Gzip |", "| --- | --- | --- |",
    `| Entry chunk | ${kb(b.entry.raw)} | ${kb(b.entry.gzip)} |`,
    `| All JavaScript | ${kb(b.allJs.raw)} | ${kb(b.allJs.gzip)} |`,
    `| All CSS | ${kb(b.allCss.raw)} | ${kb(b.allCss.gzip)} |`,
    b.todayChunk && `| Today page chunk (lazy) | ${kb(b.todayChunk.raw)} | ${kb(b.todayChunk.gzip)} |`,
    b.diagnosticsChunk && `| Diagnostics chunk (lazy, on request) | ${kb(b.diagnosticsChunk.raw)} | ${kb(b.diagnosticsChunk.gzip)} |`,
    "", `Service worker precaches ${metrics.precache.files} files (${kb(metrics.precache.bytes)}) as \`${metrics.precache.cacheName}\`.`, "");
}
const r = metrics.recommendation;
lines.push("## Catalog", "", `${metrics.catalog.featureEligible} of ${metrics.catalog.total} du’as can be featured; ${metrics.catalog.publishedByResearchPipeline} were published through the research pipeline.`, "",
  "## Recommendation engine", "", "| Catalog | Runs | Median | p95 |", "| --- | --- | --- | --- |",
  `| ${r.real.catalogSize} du’as (real) | ${r.real.runs} | ${r.real.medianMs.toFixed(4)} ms | ${r.real.p95Ms.toFixed(4)} ms |`,
  `| ${r.stress.catalogSize} du’as (stress) | ${r.stress.runs} | ${r.stress.medianMs.toFixed(4)} ms | ${r.stress.p95Ms.toFixed(4)} ms |`, "");
if (metrics.coverage) {
  const c = metrics.coverage;
  lines.push("## Tests and coverage", "", `${c.tests?.pass}/${c.tests?.total} tests pass. Lines ${c.linePercent}%, branches ${c.branchPercent}%, functions ${c.functionPercent}%.`, "", c.note, "");
}

const compareFile = option("--compare");
if (compareFile && metrics.bundle) {
  const before = JSON.parse(readFileSync(compareFile, "utf8"));
  const diff = (a, b) => `${b - a >= 0 ? "+" : ""}${kb(b - a)}`;
  if (before.bundle) {
    lines.push(`## Compared with ${compareFile}`, "", "| | Before | After | Change |", "| --- | --- | --- | --- |",
      `| Entry chunk (gzip) | ${kb(before.bundle.entry.gzip)} | ${kb(metrics.bundle.entry.gzip)} | ${diff(before.bundle.entry.gzip, metrics.bundle.entry.gzip)} |`,
      `| All JavaScript (gzip) | ${kb(before.bundle.allJs.gzip)} | ${kb(metrics.bundle.allJs.gzip)} | ${diff(before.bundle.allJs.gzip, metrics.bundle.allJs.gzip)} |`, "");
  }
}
console.log(lines.filter(line => line !== false && line !== null && line !== undefined).join("\n"));
const saveFile = option("--save");
if (saveFile) writeFileSync(saveFile, JSON.stringify(metrics, null, 2));
