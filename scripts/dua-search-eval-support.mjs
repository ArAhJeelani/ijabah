import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { publishedDuas } from "../src/data/duas.ts";
import { createDuaSearcher } from "../src/utils/duaSearch.ts";
import { readSemanticModel, semanticAssetPath } from "../src/utils/duaSemantics.ts";
import { checkEvaluation, evaluationSplits, upgradeEvaluation } from "./dua-search-metrics.mjs";

export { publishedDuas, semanticAssetPath };
export const searchModes = ["keyword", "semantic", "hybrid"];
export const publishedIds = new Set(publishedDuas.map(dua => dua.id));
export const defaultJudgments = fileURLToPath(new URL("./dua-search-evaluation.json", import.meta.url));
export const localJudgments = fileURLToPath(new URL("./dua-search-judgments.local.json", import.meta.url));
export const sha256 = input => createHash("sha256").update(input).digest("hex");
export const catalogHash = sha256(JSON.stringify(publishedDuas));
const canonicalQueryPlanSha256 = "c048474494f488bfbd9ac9eeef1b3d1dd60e8460d486044faed6c5a45c1b57e0";
const readJson = text => JSON.parse(text.replace(/^\uFEFF/, ""));

export function parseJudgments(text) {
  const data = readJson(text);
  // JSON.parse accepts duplicate object keys and keeps only the last value.
  const objects = [];
  for (const [token, key, colon] of text.matchAll(/[{}]|("(?:[^"\\]|\\.)*")\s*(:)?/gs)) {
    if (token === "{") objects.push(new Set());
    else if (token === "}") objects.pop();
    else if (colon) {
      const name = JSON.parse(key);
      const keys = objects.at(-1);
      if (keys.has(name)) throw new Error(`Duplicate judgment file field: ${name}.`);
      keys.add(name);
    }
  }
  return data;
}

export function queryPlan(queries) {
  return queries.map(({ id, group, split, query }) => [id, group, split, query]);
}

export function checkQueryPlan(queries) {
  if (sha256(JSON.stringify(queryPlan(queries))) !== canonicalQueryPlanSha256) {
    throw new Error("Judgment files must preserve the original query IDs, groups, splits, wording and order.");
  }
}

export async function openEvaluation(path) {
  const fixture = await readFile(defaultJudgments, "utf8");
  let selectedPath = path ?? localJudgments;
  let original;
  try {
    original = selectedPath === defaultJudgments ? fixture : await readFile(selectedPath, "utf8");
  } catch (error) {
    if (path !== undefined || error.code !== "ENOENT") throw error;
    selectedPath = defaultJudgments;
    original = fixture;
  }
  const canonical = parseJudgments(fixture);
  checkQueryPlan(canonical.queries);
  let data = original === fixture ? canonical : parseJudgments(original);
  if (data.schemaVersion === 1) {
    data = upgradeEvaluation(data, publishedIds, new Map(canonical.queries.map(({ id, split }) => [id, split])));
  }
  checkEvaluation(data, publishedIds);
  if (data !== canonical) checkQueryPlan(data.queries);
  return { data, original, path: selectedPath };
}

export function selectQueries(evaluation, split) {
  if (!evaluationSplits.includes(split)) throw new Error("Use --split development or holdout.");
  const queries = evaluation.queries.filter(query => query.split === split);
  if (!queries.length) throw new Error(`No evaluation queries in the ${split} split.`);
  return queries;
}

export async function openEvaluationSearch() {
  const started = performance.now();
  const file = await readFile(new URL(`../public${semanticAssetPath}`, import.meta.url));
  const model = readSemanticModel(Uint8Array.from(file).buffer);
  const modelReadAndDecodeMs = performance.now() - started;
  const indexStarted = performance.now();
  const search = createDuaSearcher(publishedDuas);
  return {
    file,
    model,
    modelReadAndDecodeMs,
    indexBuildMs: performance.now() - indexStarted,
    rank: (query, mode) => search(query, { mode, model }),
  };
}

export async function openFrozenBaseline(queries) {
  const original = await readFile(new URL("./dua-search-baseline.json", import.meta.url));
  const file = readJson(original.toString("utf8"));
  const byId = new Map(file.queries.map(query => [query.id, query]));
  if (file.schemaVersion !== 1 || file.catalogHash !== catalogHash || queries.some(query => byId.get(query.id)?.query !== query.query)) {
    return { file, rankings: null, status: "The catalog or query wording differs from the frozen baseline." };
  }
  const rankings = Object.fromEntries(searchModes.map(mode => [mode, new Map(queries.map(query => [query.id, byId.get(query.id).rankings[mode]]))]));
  return { file, rankings, sha256: sha256(original), status: "Phase 8 rankings match this catalog and query set." };
}
