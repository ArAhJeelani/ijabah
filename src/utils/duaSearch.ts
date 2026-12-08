import type { Dua } from "../data/duas.ts";
import { duaTopics } from "../data/duaTopics.ts";

const fillerWords = new Set("a am an are about can could dua duas for give help i in is it me my need of on please say should some the to want what which with would".split(" "));

function normalize(text: string) {
  return text.toLowerCase().normalize("NFKD").replace(/\p{Mark}/gu, "")
    .replace(/[أإآٱ]/gu, "ا").replace(/[ى]/gu, "ي").replace(/['’‘ʿʼـ]/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, " ").trim();
}

export function searchDuas(library: readonly Dua[], query: string): Dua[] {
  const phrase = normalize(query);
  if (!phrase) return query.trim() ? [] : [...library];

  const terms = [...new Set(phrase.split(" ").filter(term => !fillerWords.has(term)))];
  const topics = duaTopics.filter(topic => topic.cues.some(cue => ` ${phrase} `.includes(` ${cue} `)));

  return library.map(dua => {
    const categories = dua.categories ?? [dua.category];
    const headline = normalize([dua.title, dua.prophet, dua.prophetGroup, ...categories, dua.reference].join(" "));
    const text = normalize([dua.arabic, dua.translation, dua.transliteration, dua.context].join(" "));
    const words = new Set(`${headline} ${text}`.split(" "));
    const topicMatch = topics.some(topic => (categories as readonly string[]).includes(topic.name));
    const exactMatch = headline.includes(phrase) || text.includes(phrase);
    const hits = terms.filter(term => words.has(term));
    const partial = terms.length === 1 && terms[0].length >= 2 && [...words].some(word => word.startsWith(terms[0]));
    const textMatch = terms.length > 0 && hits.length >= Math.ceil(terms.length / 2);
    const score = (topicMatch ? 24 : 0) + (exactMatch ? 15 : 0) +
      hits.reduce((total, term) => total + (` ${headline} `.includes(` ${term} `) ? 5 : 2), 0) + (partial ? 1 : 0);
    return { dua, score, relevant: topicMatch || exactMatch || textMatch || partial };
  }).filter(result => result.relevant).sort((left, right) => right.score - left.score).map(result => result.dua);
}
