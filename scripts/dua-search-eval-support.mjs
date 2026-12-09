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
const catalogHash = createHash("sha256").update(JSON.stringify(publishedDuas)).digest("hex");
const readJson = text => JSON.parse(text.replace(/^\uFEFF/, ""));

export async function openEvaluation(path = defaultJudgments) {
  const original = await readFile(path, "utf8");
  let data = readJson(original);
  if (data.schemaVersion === 1) {
    const fixture = readJson(await readFile(defaultJudgments, "utf8"));
    data = upgradeEvaluation(data, publishedIds, new Map(fixture.queries.map(({ id, split }) => [id, split])));
  }
  checkEvaluation(data, publishedIds);
  return { data, original };
}

export function selectQueries(evaluation, split) {
  if (![...evaluationSplits, "all"].includes(split)) throw new Error("Use --split development, holdout, or all.");
  const queries = evaluation.queries.filter(query => split === "all" || query.split === split);
  if (!queries.length) throw new Error(`No evaluation queries in the ${split} split.`);
  return queries;
}

export async function openEvaluationSearch() {
  const started = performance.now();
  const file = await readFile(new URL(`../public${semanticAssetPath}`, import.meta.url));
  const model = readSemanticModel(Uint8Array.from(file).buffer);
  const modelReadAndDecodeMs = performance.now() - started;
  const search = createDuaSearcher(publishedDuas);
  return {
    file,
    modelReadAndDecodeMs,
    rank: (query, mode) => search(query, { mode, model }),
  };
}

export async function openFrozenBaseline(queries) {
  const file = readJson(await readFile(new URL("./dua-search-baseline.json", import.meta.url), "utf8"));
  const byId = new Map(file.queries.map(query => [query.id, query]));
  if (file.schemaVersion !== 1 || file.catalogHash !== catalogHash || queries.some(query => byId.get(query.id)?.query !== query.query)) {
    return { file, rankings: null, status: "The catalog or query wording differs from the frozen baseline." };
  }
  const rankings = Object.fromEntries(searchModes.map(mode => [mode, new Map(queries.map(query => [query.id, byId.get(query.id).rankings[mode]]))]));
  return { file, rankings, status: "Phase 8 rankings match this catalog and query set." };
}
