import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpus, release, version } from "node:os";
import { gzipSync } from "node:zlib";
import { maximumQueryLength, semanticFloor } from "../src/utils/duaSearch.ts";
import { documentText, embeddingDimensions } from "../src/utils/duaSemantics.ts";
import { searchModes } from "./dua-search-eval-support.mjs";

export const benchmarkRounds = { warmupRounds: 20, measuredRounds: 80 };

export function measureSearch(rank, queries, { warmupRounds = 20, measuredRounds = 80 } = {}) {
  assert.ok(Number.isInteger(warmupRounds) && warmupRounds >= 0, "Warm-up rounds must be nonnegative");
  assert.ok(Number.isInteger(measuredRounds) && measuredRounds > 0, "Measured rounds must be positive");
  const runs = Object.fromEntries(searchModes.map(mode => [mode, {
    elapsed: new Map(queries.map(({ id }) => [id, []])), rankings: new Map(),
  }]));
  for (let round = -warmupRounds; round < measuredRounds; round++) {
    for (const { id, query } of queries) {
      for (let position = 0; position < searchModes.length; position++) {
        const mode = searchModes[(position + Math.abs(round)) % searchModes.length];
        const started = performance.now();
        const results = rank(query, mode);
        const elapsed = performance.now() - started;
        if (round >= 0) runs[mode].elapsed.get(id).push(elapsed);
        if (round === 0) runs[mode].rankings.set(id, results.map(({ dua }) => dua.id));
      }
    }
  }
  return runs;
}

export function roundMs(value) {
  return Number(value.toFixed(3));
}

export function latency(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = fraction => sorted.length
    ? roundMs(sorted[Math.ceil(sorted.length * fraction) - 1])
    : null;
  return { p50: percentile(.5), p95: percentile(.95) };
}

export function describeEnvironment() {
  const processors = cpus();
  return {
    node: process.version,
    v8: process.versions.v8,
    platform: `${process.platform}-${process.arch}`,
    osRelease: release(),
    osVersion: version(),
    cpu: processors[0]?.model ?? null,
    logicalProcessors: processors.length,
  };
}

export function describeRetrieval() {
  return {
    maximumQueryLength,
    embeddingDimensions,
    semanticCosineFloor: semanticFloor,
    model: "Potion Base 2M, revision 389b9f6, four-bit weights",
    modes: {
      keyword: "Lexical matching only",
      semantic: "Cosine similarity only",
      hybrid: "Lexical and topic points plus a cosine-based bonus",
    },
    scope: "Entire published catalog",
    paidProviderCostPerQueryUSD: 0,
  };
}

export function describeSemanticAsset(file) {
  const headerBytes = file.readUInt32LE(0);
  const { vocabulary, documents } = JSON.parse(file.toString("utf8", 4, 4 + headerBytes));
  const documentVectorBytes = documents.length * embeddingDimensions * Float32Array.BYTES_PER_ELEMENT;
  return {
    bytes: file.length,
    gzipBytes: gzipSync(file).length,
    sha256: createHash("sha256").update(file).digest("hex"),
    vocabularySize: vocabulary.length,
    indexedDocuments: documents.length,
    documentVectorBytes,
    modelAndMetadataBytes: file.length - documentVectorBytes,
  };
}

export function measureIndex(model, catalog) {
  const lookupStarted = performance.now();
  const indexedVectors = catalog.map(dua => model.document(dua));
  const catalogVectorLookupMs = roundMs(performance.now() - lookupStarted);
  const embeddingStarted = performance.now();
  const embeddedVectors = catalog.map(dua => model.encode(documentText(dua)));
  return {
    catalogVectorLookupMs,
    catalogReembeddingMs: roundMs(performance.now() - embeddingStarted),
    availableVectors: indexedVectors.filter(Boolean).length,
    reembeddedVectors: embeddedVectors.filter(Boolean).length,
  };
}
