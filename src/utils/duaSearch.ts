import type { Dua } from "../data/duas.ts";
import { duaTopics } from "../data/duaTopics.ts";
import { indexDuaCitations, matchesDuaCitation, parseDuaCitationQuery } from "./duaCitations.ts";
import { cosineSimilarity, type DuaSemanticModel } from "./duaSemantics.ts";

export const maximumQueryLength = 320;
export const semanticFloor = 0.37;
const fillerWords = new Set("a about after all am an and are as at be been before but by can could do does dont dua duas feel feeling for from get give had has have help how i im in into is it its just look looking me my need of on only or our please pray prayer say should so some that the their them there these they this to up us want was we were what when which while who will with would you your".split(" "));
const topics = duaTopics.map(topic => ({ name: topic.name, cues: topic.cues.map(normalize) }));

export type SearchMode = "keyword" | "semantic" | "hybrid";
export interface DuaSearchResult {
  dua: Dua;
  score: number;
  keyword: number;
  theme: number;
  similarity: number | null;
  reason: string;
}

function normalize(text: string) {
  return text.toLowerCase().normalize("NFKD").replace(/\p{Mark}/gu, "")
    .replace(/[أإآٱ]/gu, "ا").replace(/[ى]/gu, "ي").replace(/['’‘ʿʼـ]/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ").trim();
}

function queryParts(query: string) {
  const phrase = normalize(query);
  const terms = [...new Set(phrase.split(" ").filter(term => term && !fillerWords.has(term)))];
  return { phrase, terms };
}

function englishTerms(phrase: string, terms: string[]) {
  return /[^a-z0-9 ]/.test(phrase) ? [] : terms.filter(term => /^[a-z]{3,}$/.test(term));
}

export function canUseSemanticSearch(query: string) {
  const boundedQuery = query.slice(0, maximumQueryLength);
  if (parseDuaCitationQuery(boundedQuery)) return false;
  const { phrase, terms } = queryParts(boundedQuery);
  return englishTerms(phrase, terms).length > 0;
}

function includesWords(text: string, phrase: string) {
  return ` ${text} `.includes(` ${phrase} `);
}

export function createDuaSearcher(library: readonly Dua[]) {
  const entries = library.filter(dua => !dua.personal && dua.url && dua.reference).map(dua => {
    const categories = dua.categories ?? [dua.category];
    const title = normalize(dua.title);
    const citations = indexDuaCitations(dua.reference);
    const headline = normalize([dua.title, dua.prophet, dua.prophetGroup, ...categories, dua.reference].join(" "));
    const text = normalize([dua.arabic, dua.translation, dua.transliteration, dua.context].join(" "));
    return { dua, categories, title, citations, headline, text, words: new Set(`${headline} ${text}`.split(" ")) };
  });
  // Cache vectors for this searcher and model. Query text and vectors remain transient.
  const documentVectors = new WeakMap<DuaSemanticModel, Map<string, Float32Array | null>>();

  return function search(query: string, {
    mode = "hybrid", model, scope,
  }: { mode?: SearchMode; model?: DuaSemanticModel | null; scope?: ReadonlySet<string> } = {}): DuaSearchResult[] {
    const boundedQuery = query.slice(0, maximumQueryLength);
    const citation = parseDuaCitationQuery(boundedQuery);
    if (citation) {
      if (mode === "semantic") return [];
      return entries.filter(entry => (!scope || scope.has(entry.dua.id)) &&
        entry.citations.some(source => matchesDuaCitation(source, citation)))
        .map(({ dua }) => ({
          dua, score: 38, keyword: 38, theme: 0, similarity: null, reason: "Matches the source reference",
        }));
    }
    const { phrase, terms } = queryParts(boundedQuery);
    if (!phrase || !terms.length) return [];

    const matchedTopics = mode === "hybrid" ? topics.filter(topic => topic.cues.some(cue => includesWords(phrase, cue))) : [];
    const semanticTerms = mode !== "keyword" && model ? englishTerms(phrase, terms) : [];
    const queryVector = model && semanticTerms.some(term => model.hasWord(term)) ? model.encode(semanticTerms.join(" ")) : null;
    const vectors = model && queryVector ? documentVectors.get(model) ?? new Map<string, Float32Array | null>() : null;
    if (model && vectors && !documentVectors.has(model)) documentVectors.set(model, vectors);

    const results: DuaSearchResult[] = [];
    for (const { dua, categories, title, headline, text, words } of entries) {
      if (scope && !scope.has(dua.id)) continue;

      let similarity: number | null = null;
      if (queryVector && model && vectors) {
        if (!vectors.has(dua.id)) vectors.set(dua.id, model.document(dua));
        const vector = vectors.get(dua.id);
        if (vector) similarity = cosineSimilarity(queryVector, vector);
      }

      let keyword = 0;
      let reason = "Similar meaning in the catalog";
      let theme = 0;
      if (mode !== "semantic") {
        const exactTitle = includesWords(title, phrase);
        const exact = exactTitle || includesWords(headline, phrase) || includesWords(text, phrase);
        const hits = terms.filter(term => words.has(term));
        const enoughHits = hits.length >= Math.ceil(terms.length / 2);
        const prefix = terms.length === 1 && terms[0].length >= 3 && [...words].some(word => word.startsWith(terms[0]));
        if (exact || enoughHits || prefix) {
          const hitPoints = hits.reduce((total, term) => total + (includesWords(headline, term) ? 5 : 2), 0);
          keyword = (exactTitle ? 40 : exact ? 28 : 0) + Math.min(hitPoints, 20) + (prefix ? 1 : 0);
        }

        let topicName: string | undefined;
        for (const topic of matchedTopics) {
          if (!categories.includes(topic.name)) continue;
          const points = (matchedTopics.length > 1 && topic.name === "Hardship" ? 15 : 24)
            + (topic.name === dua.category ? 4 : 0);
          if (points <= theme) continue;
          theme = points;
          topicName = topic.name;
        }
        if (exact) reason = "Matches the catalog wording";
        else if (topicName) reason = `${topicName} matches your search`;
        else if (keyword) reason = hits.length ? `Matching words: ${hits.slice(0, 3).join(", ")}` : "Matches the start of a catalog word";
      }

      const semanticMatch = similarity !== null && similarity >= semanticFloor;
      if (!keyword && !theme && !semanticMatch) continue;
      const semanticPoints = semanticMatch ? 1 + ((similarity ?? 0) - semanticFloor) * 24 : 0;
      const score = mode === "semantic" ? similarity! : keyword + theme + semanticPoints;
      results.push({ dua, score, keyword, theme, similarity, reason });
    }
    return results.sort((left, right) => right.score - left.score);
  };
}

export function searchDuas(library: readonly Dua[], query: string): Dua[] {
  if (!query.trim()) return [...library];
  return createDuaSearcher(library)(query).map(({ dua }) => dua);
}
