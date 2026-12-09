import { writeFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import {
  benchmarkRounds, describeEnvironment, describeRetrieval, describeSemanticAsset, latency, measureIndex, measureSearch, roundMs,
} from "./dua-search-benchmark.mjs";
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
  if (options.split !== "development") {
    throw new Error("The benchmark uses development queries only. Use search:evaluate for the frozen held-out evaluation.");
  }
  const { data } = await openEvaluation(options.judgments);
  const queries = selectQueries(data, options.split);
  const [baseline, bundle] = await Promise.all([openFrozenBaseline(queries), readBundle()]);
  const { file, model, modelReadAndDecodeMs, indexBuildMs, rank } = await openEvaluationSearch();
  const runs = measureSearch(rank, queries, benchmarkRounds);
  const semanticAsset = describeSemanticAsset(file);

  const reviewedQueries = queries.filter(query => isReviewed(query, publishedDuas.length)).length;
  return {
    environment: describeEnvironment(),
    retrieval: describeRetrieval(),
    measurement: {
      ...benchmarkRounds,
      clock: "performance.now() around each synchronous rank call",
      percentiles: "Nearest rank from the pooled warm calls per mode",
      methodOrder: "Rotated each round",
    },
    publishedDocuments: publishedDuas.length,
    split: options.split,
    queryCount: queries.length,
    relevance: { reviewedQueries, pendingQueries: queries.length - reviewedQueries },
    baseline: baseline.status,
    semanticAsset: {
      ...semanticAsset,
      bytesDeltaFromBaseline: file.length - baseline.file.semanticAssetBytes,
      sameAssetAsBaseline: semanticAsset.sha256 === baseline.file.semanticAssetSha256,
    },
    indexSetup: {
      modelReadAndDecodeMs: roundMs(modelReadAndDecodeMs),
      lexicalIndexBuildMs: roundMs(indexBuildMs),
      ...measureIndex(model, publishedDuas),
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
