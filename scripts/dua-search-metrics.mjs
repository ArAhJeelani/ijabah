import assert from "node:assert/strict";

export function checkEvaluation(data, publishedIds) {
  assert.equal(data.schemaVersion, 1);
  assert.ok(data.queries.length >= 30, "Provide at least 30 evaluation queries");
  assert.equal(new Set(data.queries.map(({ id }) => id)).size, data.queries.length, "Query IDs must be unique");
  for (const { id, query, relevantIds } of data.queries) {
    assert.ok(id && typeof query === "string" && query.trim(), "Each query needs an ID and text");
    if (relevantIds === null) continue;
    assert.ok(Array.isArray(relevantIds) && relevantIds.every(value => publishedIds.has(value)), `Unknown relevant ID in ${id}`);
    assert.equal(new Set(relevantIds).size, relevantIds.length, `Repeated relevance ID in ${id}`);
  }
  const pending = data.queries.filter(query => query.relevantIds === null).length;
  const reviewed = typeof data.review?.by === "string" && Boolean(data.review.by.trim())
    && /^\d{4}-\d{2}-\d{2}$/.test(data.review.date ?? "");
  return { pending, reviewed, canScore: pending === 0 && reviewed };
}

function average(values) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function relevanceMetrics(judgments, rankings) {
  const recall = [];
  const precision = [];
  const reciprocalRank = [];
  const abstentions = [];
  for (const { id, relevantIds } of judgments) {
    const relevant = new Set(relevantIds);
    const ranked = rankings.get(id);
    const hitsAtFive = ranked.slice(0, 5).filter(result => relevant.has(result)).length;
    precision.push(hitsAtFive / 5);
    const first = ranked.findIndex(result => relevant.has(result));
    reciprocalRank.push(first < 0 ? 0 : 1 / (first + 1));
    if (relevant.size) recall.push(hitsAtFive / relevant.size);
    else abstentions.push(ranked.length === 0 ? 1 : 0);
  }
  return {
    recallAt5: average(recall),
    precisionAt5: average(precision),
    meanReciprocalRank: average(reciprocalRank),
    noRelevantResultAbstention: average(abstentions),
  };
}
