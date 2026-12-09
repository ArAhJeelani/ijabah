import assert from "node:assert/strict";
import test from "node:test";
import { latency, measureSearch } from "../../scripts/dua-search-benchmark.mjs";
import { openEvaluation, openEvaluationSearch, searchModes, selectQueries } from "../../scripts/dua-search-eval-support.mjs";

test("benchmark percentiles use nearest rank without modifying samples", () => {
  const samples = [.9, .3, .1, .7];
  assert.deepEqual(latency(samples), { p50: .3, p95: .9 });
  assert.deepEqual(samples, [.9, .3, .1, .7]);
});

test("warm benchmark repeats development rankings and excludes warm-up samples", async () => {
  const { data } = await openEvaluation();
  const queries = selectQueries(data, "development");
  const { rank } = await openEvaluationSearch();
  const options = { warmupRounds: 1, measuredRounds: 2 };
  const first = measureSearch(rank, queries, options);
  const second = measureSearch(rank, queries, options);
  assert.equal(queries.length, 24);
  for (const mode of searchModes) {
    assert.deepEqual(first[mode].rankings, second[mode].rankings);
    assert.equal(first[mode].rankings.size, 24);
    assert.equal([...first[mode].elapsed.values()].flat().length, 48);
    assert.ok([...first[mode].elapsed.values()].flat().every(ms => Number.isFinite(ms) && ms >= 0));
  }
});
