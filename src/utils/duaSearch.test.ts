import assert from "node:assert/strict";
import test from "node:test";
import { duas } from "../data/duas.ts";
import { duaTopics, topicDuas } from "../data/duaTopics.ts";
import { searchDuas } from "./duaSearch.ts";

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
