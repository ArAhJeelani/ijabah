import assert from "node:assert/strict";

export const evaluationSplits = ["development", "holdout"];
export const grades = { 0: "irrelevant", 1: "partially relevant", 2: "relevant" };
export const rankingCutoff = 5;
export const positiveGrade = 1;

function hasReviewer(review) {
  if (typeof review?.by !== "string" || !review.by.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(review.date ?? "")) return false;
  const date = new Date(`${review.date}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === review.date;
}

export function isReviewed(query, catalogSize) {
  return Object.keys(query.grades).length === catalogSize && hasReviewer(query.review);
}

export function upgradeEvaluation(data, publishedIds, knownSplits) {
  if (data.schemaVersion !== 1) return data;
  return {
    schemaVersion: 2,
    queries: data.queries.map(({ relevantIds, ...query }) => {
      const scores = Object.create(null);
      let review = null;
      if (relevantIds !== null) {
        assert.ok(Array.isArray(relevantIds), `Missing legacy relevance list in ${query.id}`);
        assert.equal(new Set(relevantIds).size, relevantIds.length, `Duplicate relevance ID in ${query.id}`);
        for (const id of relevantIds) assert.ok(publishedIds.has(id), `Unknown legacy relevance ID ${id}`);
        // The legacy workflow instructed reviewers to list every relevant card.
        if (hasReviewer(data.review)) {
          for (const id of publishedIds) scores[id] = 0;
          review = data.review;
        }
        for (const id of relevantIds) scores[id] = 2;
      }
      return { ...query, split: knownSplits.get(query.id) ?? "development", grades: scores, review };
    }),
  };
}

export function checkEvaluation(data, publishedIds) {
  assert.equal(data.schemaVersion, 2);
  assert.ok(Array.isArray(data.queries) && data.queries.length >= 30, "Provide at least 30 evaluation queries");
  assert.equal(new Set(data.queries.map(({ id }) => id)).size, data.queries.length, "Query IDs must be unique");
  for (const { id, query, split, grades: labels, review } of data.queries) {
    assert.ok(typeof id === "string" && id.trim() && typeof query === "string" && query.trim(), "Each query needs an ID and text");
    assert.ok(evaluationSplits.includes(split), `Unknown split in ${id}`);
    assert.ok(labels && typeof labels === "object" && !Array.isArray(labels), `Missing grades in ${id}`);
    for (const [duaId, grade] of Object.entries(labels)) {
      assert.ok(publishedIds.has(duaId), `Unknown catalog ID ${duaId} in ${id}`);
      assert.ok(grade === 0 || grade === 1 || grade === 2, `Invalid grade for ${duaId} in ${id}`);
    }
    assert.ok(review === null || hasReviewer(review), `Invalid reviewer or date in ${id}`);
  }
}

const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const discountedGain = (values) => values.reduce((sum, grade, index) => sum + (2 ** grade - 1) / Math.log2(index + 2), 0);

export function measureRanking(query, rankedIds, catalogSize) {
  assert.ok(Array.isArray(rankedIds) && new Set(rankedIds).size === rankedIds.length,
    `Missing ranking or duplicate result IDs for ${query.id}`);
  if (!isReviewed(query, catalogSize)) return null;
  assert.ok(rankedIds.every(id => Object.hasOwn(query.grades, id)), `Unknown ranked ID for ${query.id}`);
  const top = rankedIds.slice(0, rankingCutoff);
  const isPositive = id => query.grades[id] >= positiveGrade;
  const positive = Object.keys(query.grades).filter(isPositive);
  const hits = top.filter(isPositive).length;
  const first = rankedIds.findIndex(isPositive);
  const idealDcg = discountedGain(Object.values(query.grades).sort((a, b) => b - a).slice(0, rankingCutoff));
  return {
    relevantCatalogCount: positive.length,
    hitsAt5: hits,
    precisionAt5: hits / rankingCutoff,
    recallAt5: positive.length ? hits / positive.length : null,
    reciprocalRank: first === -1 ? 0 : 1 / (first + 1),
    ndcgAt5: idealDcg ? discountedGain(top.map(id => query.grades[id])) / idealDcg : null,
    abstainedWhenNoneRelevant: positive.length ? null : rankedIds.length === 0,
    missedRelevantAt5: positive.filter(id => !top.includes(id)),
  };
}

export function summarizeRankings(queries, rankings, catalogSize) {
  const rows = queries.map(query => {
    const rankedIds = rankings.get(query.id);
    return { rankedIds, metrics: measureRanking(query, rankedIds, catalogSize) };
  });
  const judged = rows.flatMap(({ metrics }) => metrics ? [metrics] : []);
  const topFive = new Set(rows.flatMap(({ rankedIds }) => rankedIds.slice(0, rankingCutoff)));
  const totalHits = judged.reduce((sum, row) => sum + row.hitsAt5, 0);
  const metricMean = name => average(judged.map(row => row[name]).filter(value => value !== null));
  return {
    coverage: {
      queriesWithResults: rows.filter(({ rankedIds }) => rankedIds.length > 0).length,
      queryRate: average(rows.map(({ rankedIds }) => Number(rankedIds.length > 0))),
      distinctCatalogItemsAt5: topFive.size,
      catalogRateAt5: catalogSize ? topFive.size / catalogSize : null,
    },
    reviewedQueries: judged.length,
    relevanceMetrics: judged.length === rows.length && rows.length ? {
      precisionAt5: totalHits / (rankingCutoff * judged.length),
      recallAt5: metricMean("recallAt5"),
      meanReciprocalRank: metricMean("reciprocalRank"),
      ndcgAt5: metricMean("ndcgAt5"),
      noRelevantResultAbstention: metricMean("abstainedWhenNoneRelevant"),
    } : null,
  };
}

export function comparePrecision(before, after) {
  if (before === null || after === null) return null;
  const change = after - before;
  return {
    before,
    after,
    percentagePointChange: change * 100,
    relativePercentageChange: before === 0 ? null : change / before * 100,
  };
}
