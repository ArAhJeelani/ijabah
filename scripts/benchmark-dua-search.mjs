import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { isReviewed, measureRanking, summarizeRankings } from "./dua-search-metrics.mjs";
import {
  openEvaluation, openEvaluationSearch, openFrozenBaseline, publishedDuas, searchModes, selectQueries, semanticAssetPath,
} from "./dua-search-eval-support.mjs";

const { values: options } = parseArgs({ options: {
  judgments: { type: "string" },
  split: { type: "string", default: "development" },
  catalog: { type: "boolean" },
  details: { type: "boolean" },
} });

if (options.catalog) {
  const catalog = publishedDuas.map(({ id, title, translation, context, reference, url }) => ({ id, title, translation, context, reference, url }));
  writeFileSync(process.stdout.fd, JSON.stringify(catalog, null, 2) + "\n");
} else {
  console.log(JSON.stringify(await benchmark(), null, 2));
}

async function benchmark() {
  const { data } = await openEvaluation(options.judgments);
  const queries = selectQueries(data, options.split);
  const [baseline, { file, modelReadAndDecodeMs, rank }, bundle] = await Promise.all([
    openFrozenBaseline(queries), openEvaluationSearch(), readBundle(),
  ]);
  const runs = Object.fromEntries(searchModes.map(mode => [mode, {
    elapsed: new Map(queries.map(query => [query.id, []])), rankings: new Map(),
  }]));
  const warmupRounds = 20;
  const measuredRounds = 80;
  for (let round = -warmupRounds; round < measuredRounds; round++) {
    for (const { id, query } of queries) {
      for (let position = 0; position < searchModes.length; position++) {
        const mode = searchModes[(position + Math.abs(round)) % searchModes.length];
        const started = performance.now();
        const results = rank(query, mode);
        const elapsed = performance.now() - started;
        if (round >= 0) runs[mode].elapsed.get(id).push(elapsed);
        if (round === 0) runs[mode].rankings.set(id, results.map(result => result.dua.id));
      }
    }
  }

  const reviewedQueries = queries.filter(query => isReviewed(query, publishedDuas.length)).length;
  return {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    publishedDocuments: publishedDuas.length,
    split: options.split,
    queryCount: queries.length,
    relevance: { reviewedQueries, pendingQueries: queries.length - reviewedQueries },
    baseline: baseline.status,
    semanticAsset: {
      bytes: file.length,
      gzipBytes: gzipSync(file).length,
      bytesDeltaFromBaseline: file.length - baseline.file.semanticAssetBytes,
      sameAssetAsBaseline: createHash("sha256").update(file).digest("hex") === baseline.file.semanticAssetSha256,
      modelReadAndDecodeMs: roundMs(modelReadAndDecodeMs),
    },
    bundle,
    ...(options.details ? { queries: queries.map(({ id, query, split, group }) => ({ id, query, split, group })) } : {}),
    modes: Object.fromEntries(searchModes.map(mode => {
      const { elapsed, rankings } = runs[mode];
      const samples = [...elapsed.values()].flat();
      const current = summarizeRankings(queries, rankings, publishedDuas.length);
      const beforeRanks = baseline.rankings?.[mode];
      const before = beforeRanks ? summarizeRankings(queries, beforeRanks, publishedDuas.length) : null;
      const delta = current.relevanceMetrics && before?.relevanceMetrics
        ? difference(current.relevanceMetrics, before.relevanceMetrics) : null;
      return [mode, {
        samples: samples.length,
        latencyMs: latency(samples),
        paidProviderCostPerQueryUSD: 0,
        ...current,
        baseline: before && {
          ...before,
          changedRankings: queries.filter(({ id }) => JSON.stringify(rankings.get(id)) !== JSON.stringify(beforeRanks.get(id))).length,
          relevanceDelta: delta,
        },
        ...(options.details ? {
          results: Object.fromEntries(rankings),
          perQuery: Object.fromEntries(queries.map(query => [query.id, {
            returned: rankings.get(query.id).length,
            latencyMs: latency(elapsed.get(query.id)),
            relevance: measureRanking(query, rankings.get(query.id), publishedDuas.length),
            baselineRelevance: beforeRanks ? measureRanking(query, beforeRanks.get(query.id), publishedDuas.length) : null,
          }])),
        } : {}),
      }];
    })),
  };
}

function difference(after, before) {
  return Object.fromEntries(Object.entries(after).map(([name, value]) => [name,
    value === null || before[name] === null ? null : value - before[name],
  ]));
}

function roundMs(value) { return Number(value.toFixed(3)); }
function latency(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = fraction => roundMs(sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]);
  return { p50: percentile(.5), p95: percentile(.95) };
}

async function readBundle() {
  const dist = new URL("../dist/", import.meta.url);
  const assetDirectory = new URL("assets/", dist);
  try {
    const files = await readdir(assetDirectory);
    const app = await Promise.all(files.filter(name => /^index-.*\.(?:js|css)$/.test(name)).map(async name => {
      const file = await readFile(new URL(name, assetDirectory));
      return { bytes: file.length, gzipBytes: gzipSync(file).length };
    }));
    const worker = await readFile(new URL("sw.js", dist), "utf8");
    return {
      entryJsAndCssBytes: app.reduce((sum, file) => sum + file.bytes, 0),
      entryJsAndCssGzipBytes: app.reduce((sum, file) => sum + file.gzipBytes, 0),
      semanticAssetPrecached: worker.includes(JSON.stringify(semanticAssetPath)),
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}
