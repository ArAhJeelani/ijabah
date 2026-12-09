import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { catalogHash, queryPlan, sha256 } from "./dua-search-eval-support.mjs";

const freezeVersion = 1;
const implementationFiles = [
  "../src/data/duaTopics.ts",
  "../src/utils/duaCitations.ts",
  "../src/utils/duaSearch.ts",
  "../src/utils/duaSemantics.ts",
  "./dua-search-benchmark.mjs",
  "./dua-search-eval-support.mjs",
  "./dua-search-freeze.mjs",
  "./dua-search-metrics.mjs",
  "./evaluate-dua-search.mjs",
];

const json = value => JSON.stringify(value, null, 2) + "\n";

export function judgmentsFingerprint(queries) {
  return sha256(JSON.stringify(queries.map(query => [
    query.id,
    Object.entries(query.grades).sort(([left], [right]) => left.localeCompare(right, "en")),
    query.review?.by,
    query.review?.date,
  ])));
}

export async function evaluationFingerprint(allQueries, development, baselineSha256, semanticAsset) {
  const hashes = await Promise.all(implementationFiles.map(async name => [
    name, sha256(await readFile(new URL(name, import.meta.url))),
  ]));
  return {
    implementationSha256: sha256(JSON.stringify(hashes)),
    catalogSha256: catalogHash,
    semanticAssetSha256: sha256(semanticAsset),
    baselineSha256,
    queryPlanSha256: sha256(JSON.stringify(queryPlan(allQueries))),
    developmentJudgmentsSha256: judgmentsFingerprint(development),
    node: process.version,
    icu: process.versions.icu,
  };
}

async function createFile(path, value, alreadyExists) {
  try {
    await writeFile(path, json(value), { flag: "wx" });
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(alreadyExists);
    throw error;
  }
}

export async function freezeEvaluation(path, fingerprint) {
  const manifest = { schemaVersion: freezeVersion, frozenAt: new Date().toISOString(), fingerprint };
  await mkdir(dirname(path), { recursive: true });
  await createFile(path, manifest, `A freeze already exists at ${path}.`);
  return manifest;
}

export async function requireFreeze(path, fingerprint) {
  const manifest = JSON.parse(await readFile(path, "utf8"));
  const changed = Object.keys(fingerprint).filter(key => manifest?.fingerprint?.[key] !== fingerprint[key]);
  if (manifest?.schemaVersion !== freezeVersion || changed.length) {
    throw new Error(`The current evaluation differs from the freeze${changed.length ? `: ${changed.join(", ")}` : ""}.`);
  }
  return manifest;
}

export async function saveFinalEvaluation(reportPath, manifest, evaluate) {
  const started = { status: "started", startedAt: new Date().toISOString(), freeze: manifest };
  await mkdir(dirname(reportPath), { recursive: true });
  await createFile(reportPath, started, `Final evaluation was already started for this freeze. See ${reportPath}.`);

  // A failed run leaves its receipt so the held-out set cannot be queried again by retrying.
  const report = { ...started, ...await evaluate(), completedAt: new Date().toISOString() };
  const staged = `${reportPath}.${randomUUID()}.tmp`;
  try {
    await createFile(staged, report, `A staged report already exists at ${staged}.`);
    await rename(staged, reportPath);
  } finally {
    await rm(staged, { force: true });
  }
  return report;
}
