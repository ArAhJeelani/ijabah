import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { duas, publishedDuas } from "../data/duas.ts";
import { duaTopics, topicDuas } from "../data/duaTopics.ts";
import { createDuaSearcher, maximumQueryLength, searchDuas } from "./duaSearch.ts";
import { readSemanticModel, semanticAssetPath } from "./duaSemantics.ts";
import { checkEvaluation, relevanceMetrics } from "../../scripts/dua-search-metrics.mjs";

const bytes = readFileSync(new URL(`../../public${semanticAssetPath}`, import.meta.url));
const model = readSemanticModel(Uint8Array.from(bytes).buffer);
const search = createDuaSearcher(publishedDuas);

test("school and exam requests rank knowledge du’as first", () => {
  for (const query of ["I need help with school", "I have exams this week", "duas for studying"]) {
    const results = searchDuas(duas, query);
    assert.ok(results.length >= 3);
    assert.ok(results.slice(0, 3).every(dua => (dua.categories ?? [dua.category]).includes("Knowledge")));
    assert.ok(results.slice(0, 3).some(dua => dua.id === "knowledge"));
  }
});

test("Arabic, transliteration, references, and direct titles remain searchable", () => {
  for (const query of ["رب زدني علما", "rabbi zidni ilma", "20:114", "A heart open to learning"]) {
    assert.equal(searchDuas(duas, query)[0]?.id, "knowledge", query);
  }
});

test("search respects its catalog scope and handles blanks and unrelated terms", () => {
  const knowledge = duaTopics.find(topic => topic.slug === "knowledge")!;
  const library = topicDuas(duas, knowledge);
  assert.deepEqual(searchDuas(library, " "), library);
  assert.equal(searchDuas(library, "xyzzy").length, 0);
  assert.ok(searchDuas(library, "school").every(dua => library.includes(dua)));
});

test("hybrid mode can retrieve a published card without a keyword or category match", () => {
  const query = "unburdened by guilt and remorse";
  assert.deepEqual(search(query, { mode: "keyword", model }), []);
  const semantic = search(query, { mode: "semantic", model });
  const hybrid = search(query, { model });
  assert.ok(semantic.length > 0);
  assert.deepEqual(hybrid.map(result => result.dua), semantic.map(result => result.dua));
  for (const result of hybrid) {
    assert.ok(publishedDuas.includes(result.dua));
    assert.equal(result.keyword, 0);
    assert.equal(result.theme, 0);
    assert.equal(result.reason, "Similar meaning in the catalog");
  }
});

test("an exam cue can coexist with worry and keeps study as the strongest match", () => {
  const first = search("I'm worried about my exams", { model })[0];
  assert.equal(first.dua.id, "knowledge");
  assert.equal(first.reason, "Knowledge matches your search");
  assert.equal(search("I want to make dua for my parents", { model })[0].dua.id, "quran-17-24");
});

test("a chapter and verse lookup returns exact citations and bypasses the English model", () => {
  const result = search("20:114", { model });
  assert.deepEqual(result.map(hit => hit.dua.id), ["knowledge"]);
  assert.equal(result[0].similarity, null);
  assert.deepEqual(search("20:999", { model }), []);
});

test("private and unsourced cards are excluded even when supplied to the searcher", () => {
  const privateDua = { ...publishedDuas[0], id: "private-example", personal: true, title: "Private only" };
  const withOtherCards = createDuaSearcher([...duas, privateDua]);
  assert.equal(model.document(privateDua), null);
  assert.deepEqual(withOtherCards("Private only", { mode: "keyword", model }), []);
  const scope = new Set(["knowledge", "private-example", "community-ummah"]);
  assert.deepEqual(withOtherCards("learning", { model, scope }).map(result => result.dua.id), ["knowledge"]);
  assert.deepEqual(withOtherCards("oppression", { model, scope: new Set(["community-ummah"]) }), []);
});

test("a long query is bounded and obvious unrelated searches can return nothing", () => {
  const query = "exams " + "xyzzy ".repeat(maximumQueryLength);
  assert.deepEqual(search(query, { model }), search(query.slice(0, maximumQueryLength), { model }));
  for (const unrelated of ["xyzzy frobnicator", "chocolate cake recipe", "", "...", "I need help"]) {
    assert.deepEqual(search(unrelated, { model }), [], unrelated);
  }
  assert.ok(search("light", { model }).length > 0);
});

test("the binary asset has usable unit vectors and rejects a truncated file", () => {
  for (const dua of publishedDuas) {
    const vector = model.document(dua);
    assert.equal(vector?.length, 64);
    assert.ok(Math.abs(Math.hypot(...vector!) - 1) < .0001, dua.id);
  }
  assert.throws(() => readSemanticModel(Uint8Array.from(bytes.subarray(0, -1)).buffer));
});

test("relevance scoring requires human-reviewed labels and uses the specified denominators", () => {
  const judgments = JSON.parse(readFileSync(new URL("../../scripts/dua-search-evaluation.json", import.meta.url), "utf8"));
  const gate = checkEvaluation(judgments, new Set(publishedDuas.map(dua => dua.id)));
  assert.ok(gate.canScore || gate.pending > 0 || !gate.reviewed);
  assert.equal(checkEvaluation({ ...judgments, review: null }, new Set(publishedDuas.map(dua => dua.id))).canScore, false);

  assert.deepEqual(relevanceMetrics([
    { id: "demo", relevantIds: ["a", "b"] },
    { id: "none", relevantIds: [] },
  ], new Map([["demo", ["c", "a", "b"]], ["none", []]])), {
    precisionAt5: .2, recallAt5: 1, meanReciprocalRank: .25, noRelevantResultAbstention: 1,
  });
});
