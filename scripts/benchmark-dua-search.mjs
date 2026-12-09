import { readFile, readdir } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { publishedDuas } from "../src/data/duas.ts";
import { createDuaSearcher } from "../src/utils/duaSearch.ts";
import { readSemanticModel, semanticAssetPath } from "../src/utils/duaSemantics.ts";
import { checkEvaluation, relevanceMetrics } from "./dua-search-metrics.mjs";

const { values: options } = parseArgs({ options: {
  judgments: { type: "string" },
  catalog: { type: "boolean" },
  details: { type: "boolean" },
} });

if (options.catalog) {
  const catalog = publishedDuas.map(({ id, title, translation, context, reference, url }) => ({
    id, title, translation, context, reference, url,
  }));
  writeFileSync(process.stdout.fd, JSON.stringify(catalog, null, 2) + "\n");
  process.exit(0);
}

const evaluations = JSON.parse(await readFile(options.judgments ?? new URL("./dua-search-evaluation.json", import.meta.url), "utf8"));
const labeling = checkEvaluation(evaluations, new Set(publishedDuas.map(dua => dua.id)));
const { queries } = evaluations;
const searchAsset = new URL(`../public${semanticAssetPath}`, import.meta.url);
const coldStarted = performance.now();
const modelFile = await readFile(searchAsset);
const model = readSemanticModel(modelFile.buffer.slice(modelFile.byteOffset, modelFile.byteOffset + modelFile.byteLength));
const modelReadAndDecodeMs = performance.now() - coldStarted;
const modes = ["keyword", "semantic", "hybrid"];
const search = createDuaSearcher(publishedDuas);
const runs = Object.fromEntries(modes.map(mode => [mode, { samples: [], rankings: new Map() }]));
const warmupRounds = 20;
const measuredRounds = 80;

for (let round = -warmupRounds; round < measuredRounds; round++) {
  for (const { id, query } of queries) {
    for (let position = 0; position < modes.length; position++) {
      const mode = modes[(position + Math.abs(round)) % modes.length];
      const started = performance.now();
      const results = search(query, { mode, model });
      const elapsed = performance.now() - started;
      if (round >= 0) runs[mode].samples.push(elapsed);
      if (round === 0) runs[mode].rankings.set(id, results.map(result => result.dua.id));
    }
  }
}

const roundMs = value => Number(value.toFixed(3));
function percentile(sorted, fraction) {
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

const dist = new URL("../dist/", import.meta.url);
const assetDirectory = new URL("assets/", dist);
let bundle = null;
try {
  const files = await readdir(assetDirectory);
  const assets = await Promise.all(files.filter(name => /\.(?:js|css)$/.test(name)).map(async name => {
    const file = await readFile(new URL(name, assetDirectory));
    return { name, bytes: file.length, gzipBytes: gzipSync(file).length };
  }));
  const app = assets.filter(asset => asset.name.startsWith("index-"));
  const worker = await readFile(new URL("sw.js", dist), "utf8");
  bundle = {
    entryJsAndCssBytes: app.reduce((sum, file) => sum + file.bytes, 0),
    entryJsAndCssGzipBytes: app.reduce((sum, file) => sum + file.gzipBytes, 0),
    semanticAssetPrecached: worker.includes(JSON.stringify(semanticAssetPath)),
  };
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const report = {
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  publishedDocuments: publishedDuas.length,
  queryCount: queries.length,
  relevance: labeling.canScore ? { review: evaluations.review } : { status: "awaiting human relevance labels", ...labeling },
  semanticAsset: { bytes: modelFile.length, gzipBytes: gzipSync(modelFile).length, modelReadAndDecodeMs: roundMs(modelReadAndDecodeMs) },
  bundle,
  modes: Object.fromEntries(modes.map(mode => {
    const { samples, rankings } = runs[mode];
    samples.sort((a, b) => a - b);
    return [mode, {
      samples: samples.length,
      latencyMs: { p50: roundMs(percentile(samples, .5)), p95: roundMs(percentile(samples, .95)) },
      paidProviderCostPerQueryUSD: 0,
      relevanceMetrics: labeling.canScore ? relevanceMetrics(queries, rankings) : null,
      ...(options.details ? { results: Object.fromEntries(rankings) } : {}),
    }];
  })),
};
console.log(JSON.stringify(report, null, 2));
