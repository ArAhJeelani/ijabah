import assert from "node:assert/strict";
import test from "node:test";
import { buildReviewQueue, gradeCards } from "../../scripts/dua-search-review-state.mjs";

test("the three development lists share a single grade per catalog card", () => {
  const catalog = ["a", "b", "c", "d", "e", "f", "g", "h"].map(id => ({ id }));
  const { pool, queue } = buildReviewQueue(catalog, {
    keyword: ["d", "e", "f", "g", "h", "a"],
    semantic: ["c", "d", "f"],
    hybrid: ["d", "g", "h"],
  });
  assert.deepEqual([...pool].sort(), ["c", "d", "e", "f", "g", "h"]);
  assert.deepEqual(queue.map(dua => dua.id), ["c", "d", "e", "f", "g", "h", "a", "b"]);
  assert.deepEqual(buildReviewQueue(catalog, null), { pool: new Set(), queue: catalog });
});

test("duplicate grades preserve completion and a substantive correction reopens review", () => {
  const review = { by: "Test reviewer", date: "2026-01-01" };
  const query = { grades: { a: 2, b: 1 }, review };
  assert.equal(gradeCards(query, ["a", "a"], 2), query);
  assert.deepEqual(gradeCards(query, ["a", "a"], 0), { grades: { a: 0, b: 1 }, review: null });
  assert.equal(gradeCards(query, ["c"], null), query);
});
