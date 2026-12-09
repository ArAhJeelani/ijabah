import assert from "node:assert/strict";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  checkQueryPlan, defaultJudgments, openEvaluation, parseJudgments, selectQueries,
} from "../../scripts/dua-search-eval-support.mjs";
import {
  evaluationFingerprint, freezeEvaluation, requireFreeze, saveFinalEvaluation,
} from "../../scripts/dua-search-freeze.mjs";
import { comparePrecision, measureRanking, summarizeRankings, upgradeEvaluation } from "../../scripts/dua-search-metrics.mjs";
import { evaluate } from "../../scripts/evaluate-dua-search.mjs";

const reviewer = { by: "Synthetic test fixture", date: "2026-01-01" };

test("binary precision keeps five slots and recall includes partial hits and relevant omissions", () => {
  const query = { id: "fixture", grades: { direct: 2, partial: 1, offTopic: 0, omitted: 2 }, review: reviewer };
  const ranking = ["offTopic", "partial"];
  const metrics = measureRanking(query, ranking, 4)!;
  assert.equal(metrics.precisionAt5, .2);
  assert.equal(metrics.recallAt5, 1 / 3);
  assert.equal(metrics.reciprocalRank, .5);
  assert.deepEqual(metrics.missedRelevantAt5, ["direct", "omitted"]);
  assert.ok(measureRanking(query, ["direct", "partial"], 4)!.ndcgAt5! >
    measureRanking(query, ["partial", "direct"], 4)!.ndcgAt5!);
  assert.throws(() => measureRanking(query, ["partial", "partial"], 4), /duplicate result IDs/);
  assert.throws(() => measureRanking(query, ["unknown"], 4), /Unknown ranked ID/);
});

test("precision change reports percentage points and relative gain separately", () => {
  const gain = comparePrecision(.48, .76)!;
  assert.ok(Math.abs(gain.percentagePointChange - 28) < 1e-9);
  assert.ok(Math.abs(gain.relativePercentageChange! - 58.333333333333) < 1e-9);
  assert.deepEqual(comparePrecision(0, .2), { before: 0, after: .2, percentagePointChange: 20, relativePercentageChange: null });
  assert.equal(comparePrecision(null, .2), null);
});

test("equal hit totals produce exactly equal precision despite different per-query distributions", () => {
  const queries = ["one", "two", "three"].map(id => ({ id, grades: { a: 2, b: 1, c: 1 }, review: reviewer }));
  const dispersed = new Map(queries.map(({ id }) => [id, ["a"]]));
  const concentrated = new Map([["one", ["a", "b", "c"]], ["two", []], ["three", []]]);
  const before = summarizeRankings(queries, concentrated, 3).relevanceMetrics!.precisionAt5;
  const after = summarizeRankings(queries, dispersed, 3).relevanceMetrics!.precisionAt5;
  assert.equal(before, .2);
  assert.equal(after, before);
  assert.equal(comparePrecision(before, after)!.percentagePointChange, 0);
});

test("judgment input rejects duplicate grade keys and allows the same card in separate queries", () => {
  assert.throws(() => parseJudgments('{"grades":{"x":0,"\\u0078":2}}'), /Duplicate judgment file field: x/);
  assert.deepEqual(parseJudgments('{"queries":[{"grades":{"x":0}},{"grades":{"x":2}}]}'),
    { queries: [{ grades: { x: 0 } }, { grades: { x: 2 } }] });
  assert.throws(() => upgradeEvaluation(
    { schemaVersion: 1, review: reviewer, queries: [{ id: "fixture", relevantIds: ["x", "x"] }] },
    new Set(["x"]), new Map(),
  ), /Duplicate relevance ID/);
});

test("development evaluation exposes no holdout prompts and refuses a mixed split", async () => {
  const { data } = await openEvaluation(defaultJudgments);
  const development = selectQueries(data, "development");
  const holdout = selectQueries(data, "holdout");
  assert.equal(development.length, 24);
  assert.equal(holdout.length, 12);
  assert.throws(() => selectQueries(data, "all"), /development or holdout/);
  assert.doesNotThrow(() => checkQueryPlan(data.queries));
  assert.throws(() => checkQueryPlan([
    { ...data.queries[0], split: "holdout" }, ...data.queries.slice(1),
  ]), /preserve the original/);
  assert.throws(() => checkQueryPlan(data.queries.slice().reverse()), /preserve the original/);
  await assert.rejects(evaluate(["--split", "holdout"]), /requires --frozen/);

  const report = await evaluate(["--split", "development", "--judgments", defaultJudgments, "--details"]);
  assert.equal(report.status, "pending human evaluation");
  for (const mode of Object.values(report.modes!)) {
    assert.equal(mode.relevanceMetrics, null);
    assert.deepEqual(mode.perQuery.map(({ id }) => id), development.map(({ id }) => id));
  }
  assert.ok(holdout.every(({ query }) => !JSON.stringify(report).includes(query)));
});

test("freeze identity locks the ranker, model, queries and development grades independently of holdout review", async () => {
  const development = [{ id: "dev", group: "fixture", split: "development", query: "dev prompt", grades: { sample: 1 }, review: reviewer }];
  const holdout = { id: "held", group: "fixture", split: "holdout", query: "held prompt", grades: {}, review: null };
  const model = Buffer.from("synthetic model");
  const first = await evaluationFingerprint([...development, holdout], development, "baseline", model);
  const assessed = await evaluationFingerprint([
    ...development, { ...holdout, grades: { sample: 2 }, review: reviewer },
  ], development, "baseline", model);
  assert.deepEqual(assessed, first);

  const gradeChange = [{ ...development[0], grades: { sample: 2 } }];
  const revised = await evaluationFingerprint([...gradeChange, holdout], gradeChange, "baseline", model);
  assert.notEqual(revised.developmentJudgmentsSha256, first.developmentJudgmentsSha256);
  assert.equal(revised.queryPlanSha256, first.queryPlanSha256);
});

test("a changed freeze is rejected and only one writer may claim a final report", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ijabah-search-evaluation-"));
  t.after(() => rm(directory, { recursive: true }));
  const fingerprint = { candidate: "one" };
  const freezePath = join(directory, "freeze.json");
  const reportPath = join(directory, "heldout.json");
  const reviewPath = join(directory, "reviewer's labels.json");
  await copyFile(defaultJudgments, reviewPath);
  const pending = await evaluate(["--freeze", freezePath, "--judgments", reviewPath]);
  assert.equal(pending.status, "pending human evaluation");
  assert.ok(pending.labelingCommand?.includes(`--judgments '${reviewPath.replaceAll("'", "''")}'`));
  await assert.rejects(readFile(freezePath, "utf8"), { code: "ENOENT" });
  const manifest = await freezeEvaluation(freezePath, fingerprint);
  assert.deepEqual(await requireFreeze(freezePath, fingerprint), manifest);
  await assert.rejects(requireFreeze(freezePath, { candidate: "two" }), /candidate/);
  await assert.rejects(freezeEvaluation(freezePath, fingerprint), /already exists/);

  let calls = 0;
  const run = () => saveFinalEvaluation(reportPath, manifest, () => {
    calls++;
    return { status: "evaluated" };
  });
  const outcomes = await Promise.allSettled([run(), run()]);
  assert.equal(outcomes.filter(outcome => outcome.status === "fulfilled").length, 1);
  assert.equal(calls, 1);
  assert.equal(JSON.parse(await readFile(reportPath, "utf8")).status, "evaluated");
});

test("a failure after claiming a final pass does not allow held-out ranking to run again", async t => {
  const directory = await mkdtemp(join(tmpdir(), "ijabah-search-evaluation-"));
  t.after(() => rm(directory, { recursive: true }));
  const reportPath = join(directory, "heldout.json");
  await assert.rejects(saveFinalEvaluation(reportPath, {}, () => { throw new Error("test interruption"); }), /test interruption/);
  await assert.rejects(saveFinalEvaluation(reportPath, {}, () => assert.fail("held-out run repeated")), /already started/);
  assert.equal(JSON.parse(await readFile(reportPath, "utf8")).status, "started");
});
