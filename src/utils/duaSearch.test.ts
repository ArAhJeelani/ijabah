import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { duas, publishedDuas } from "../data/duas.ts";
import { duaTopics, topicDuas } from "../data/duaTopics.ts";
import { canUseSemanticSearch, createDuaSearcher, maximumQueryLength, searchDuas } from "./duaSearch.ts";
import { readSemanticModel, semanticAssetPath } from "./duaSemantics.ts";
import { checkEvaluation, measureRanking, summarizeRankings, upgradeEvaluation } from "../../scripts/dua-search-metrics.mjs";
import { finishReview, gradeCards } from "../../scripts/dua-search-review-state.mjs";
import { openFrozenBaseline } from "../../scripts/dua-search-eval-support.mjs";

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

test("standalone Qur’an citations use chapter and verse boundaries, ranges, and decimal digits", () => {
  for (const [query, id] of [
    ["20:114", "knowledge"],
    ["Qur’an ٢٠:١١٤", "knowledge"],
    ["Surah ۲۰:۱۱۴", "knowledge"],
    ["２０：１１４", "knowledge"],
    ["20:26", "quran-20-25-28"],
    ["20:25–28", "quran-20-25-28"],
  ]) {
    const result = search(query);
    assert.deepEqual(result.map(hit => hit.dua.id), [id], query);
    assert.equal(result[0].similarity, null);
  }
  for (const query of ["20:999", "25:28", "155:156", "20:24–26", "20:28–25"]) {
    assert.deepEqual(search(query, { model }), [], query);
  }
});

test("standalone hadith citations require a matching collection, number, and suffix", () => {
  for (const [query, id] of [
    ["Sahih al-Bukhari 6306", "hadith-bukhari-6306"],
    ["Bukhari #٦٣٠٦", "hadith-bukhari-6306"],
    ["Muslim 2721A", "hadith-muslim-2721a"],
    ["Ibn Majah 3523", "hadith-ruqyah-evil-eye-envy"],
    ["Jami‘ at-Tirmidhi 3513", "hadith-laylatul-qadr-afw"],
  ]) {
    assert.deepEqual(search(query, { mode: "keyword" }).map(hit => hit.dua.id), [id], query);
  }
  for (const query of ["Muslim 2721", "Muslim 6306", "Sahih al-Bukhari 99999"]) {
    assert.deepEqual(search(query, { model }), [], query);
  }
});

test("exact citation lookup respects scope and does not consult the semantic model", () => {
  const unused = () => assert.fail("The citation lookup should not use the semantic model");
  const offlineModel = { hasWord: unused, encode: unused, document: unused };
  for (const query of ["Qur’an 20:114", "Sahih al-Bukhari 6306"]) {
    assert.equal(canUseSemanticSearch(query), false);
    assert.equal(search(query, { model: offlineModel }).length, 1);
    assert.deepEqual(search(query, { mode: "semantic", model: offlineModel }), []);
    assert.deepEqual(search(query, { model: offlineModel, scope: new Set() }), []);
  }
  assert.equal(canUseSemanticSearch("I need help with exams"), true);
});

test("equal ranking scores preserve catalog order", () => {
  const tied = { ...publishedDuas[0], title: "Tied search fixture" };
  const ids = ["second-alphabetically", "first-alphabetically"];
  const searchTies = createDuaSearcher(ids.map(id => ({ ...tied, id })));
  for (const mode of ["keyword", "hybrid"] as const) {
    const results = searchTies(tied.title, { mode });
    assert.deepEqual(results.map(result => result.dua.id), ids);
    assert.equal(results[0].score, results[1].score);
  }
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

const reviewer = { by: "Test fixture", date: "2026-01-01" };
const fixture = JSON.parse(readFileSync(new URL("../../scripts/dua-search-evaluation.json", import.meta.url), "utf8"));

test("evaluation queries have fixed folds and an unlabeled frozen baseline", async () => {
  checkEvaluation(fixture, new Set(publishedDuas.map(dua => dua.id)));
  assert.equal(fixture.queries.filter(query => query.split === "development").length, 24);
  assert.equal(fixture.queries.filter(query => query.split === "holdout").length, 12);
  assert.ok((await openFrozenBaseline(fixture.queries)).rankings);
  const changedQuery = { ...fixture.queries[0], query: "a different prompt" };
  assert.equal((await openFrozenBaseline([changedQuery])).rankings, null);
});

test("graded relevance distinguishes result order and handles queries with no relevant cards", () => {
  const queries = [
    { id: "ranked", grades: { a: 2, b: 1, c: 0, d: 2 }, review: reviewer },
    { id: "none", grades: { a: 0, b: 0, c: 0, d: 0 }, review: reviewer },
  ];
  const rankings = new Map([["ranked", ["c", "b", "a"]], ["none", []]]);
  const result = summarizeRankings(queries, rankings, 4);
  const ideal = 3 + 3 / Math.log2(3) + 1 / Math.log2(4);
  const observed = 1 / Math.log2(3) + 3 / Math.log2(4);
  assert.deepEqual(result.relevanceMetrics, {
    precisionAt5: .2, recallAt5: 2 / 3, meanReciprocalRank: .25, ndcgAt5: observed / ideal, noRelevantResultAbstention: 1,
  });
  assert.deepEqual(result.coverage, { queriesWithResults: 1, queryRate: .5, distinctCatalogItemsAt5: 3, catalogRateAt5: .75 });
  assert.deepEqual(measureRanking(queries[0], rankings.get("ranked")!, 4)?.missedRelevantAt5, ["d"]);
  assert.equal(measureRanking(queries[1], ["c"], 4)?.abstainedWhenNoneRelevant, false);
  assert.equal(measureRanking(queries[1], [], 4)?.ndcgAt5, null);
});

test("unfinished profiles never score and incomplete splits emit coverage only", () => {
  const partial = { id: "partial", grades: { a: 2 }, review: null };
  const complete = { id: "complete", grades: { a: 2, b: 0 }, review: reviewer };
  const result = summarizeRankings([partial, complete], new Map([["partial", ["a"]], ["complete", ["a"]]]), 2);
  assert.equal(measureRanking(partial, ["a"], 2), null);
  assert.equal(measureRanking({ ...partial, review: reviewer }, ["a"], 2), null);
  assert.equal(result.relevanceMetrics, null);
  assert.equal(result.reviewedQueries, 1);
  assert.equal(result.coverage.queryRate, 1);
});

test("bulk irrelevance requires an explicit finish after grading the visible pool", () => {
  const original = { grades: {}, review: null };
  const ids = new Set(["a", "b", "c", "d"]);
  const graded = gradeCards(gradeCards(original, ["a"], 1), ["b"], 2);
  assert.throws(() => finishReview(graded, ids, ["a", "b"], reviewer));
  assert.throws(() => finishReview(graded, ids, ["a", "b", "c"], reviewer, true));
  const finished = finishReview(graded, ids, ["a", "b"], reviewer, true);
  assert.deepEqual(finished, { grades: { a: 1, b: 2, c: 0, d: 0 }, review: reviewer });
  assert.deepEqual(gradeCards(finished, ["a"], null), { grades: { b: 2, c: 0, d: 0 }, review: null });
  assert.deepEqual(original.grades, {});
});

test("legacy binary review imports preserve confirmed labels and leave drafts incomplete", () => {
  const old = { schemaVersion: 1, review: reviewer, queries: [{ id: "q02", relevantIds: ["a"] }] };
  const split = new Map([["q02", "holdout"]]);
  const ids = new Set(["a", "b"]);
  const migrated = upgradeEvaluation(old, ids, split).queries[0];
  assert.deepEqual({ ...migrated.grades }, { a: 2, b: 0 });
  assert.equal(migrated.split, "holdout");
  assert.deepEqual({ ...upgradeEvaluation({ ...old, review: null }, ids, split).queries[0].grades }, { a: 2 });
});
