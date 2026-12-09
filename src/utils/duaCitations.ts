type QuranCitation = { kind: "quran"; chapter: number; firstVerse: number; lastVerse: number };
type HadithCitation = { kind: "hadith"; collection: string; number: number; suffix: string };
type DuaCitation = QuranCitation | HadithCitation;

const verseRange = /(\d+)\s*:\s*(\d+)(?:\s*[-–—]\s*(\d+))?/u;
const quranName = /qur['’‘ʿʼ]?an|surah|القرآن/iu;
const quranQuery = new RegExp(`^(?:(?:${quranName.source})\\s+)?${verseRange.source}$`, "iu");

const hadithCollections = [
  ["bukhari", /^(?:sahih )?(?:al )?bukhari$/u],
  ["muslim", /^(?:sahih )?muslim$/u],
  ["tirmidhi", /^(?:jami )?(?:(?:al|at) )?tirmidhi$/u],
  ["ibn-majah", /^(?:sunan )?ibn majah$/u],
  ["abi-dawud", /^(?:sunan )?(?:abi|abu) dawud$/u],
] as const;

function normalizeCitationText(text: string) {
  return text.normalize("NFKC").replace(/[\u0660-\u0669\u06f0-\u06f9]/gu, digit => {
    const code = digit.charCodeAt(0);
    return String(code - (code <= 0x0669 ? 0x0660 : 0x06f0));
  }).trim();
}

function quranCitation(match: RegExpMatchArray): QuranCitation {
  const [, chapter, firstVerse, lastVerse = firstVerse] = match;
  return { kind: "quran", chapter: Number(chapter), firstVerse: Number(firstVerse), lastVerse: Number(lastVerse) };
}

function hadithCitation(text: string): HadithCitation | null {
  const match = text.match(/^(.+?)(?:\s+|\s*[:#]\s*)(\d+)([a-z]?)$/iu);
  if (!match) return null;
  const [, label, number, suffix] = match;
  const name = label.toLowerCase().normalize("NFKD").replace(/\p{Mark}/gu, "")
    .replace(/['’‘ʿʼ]/gu, "").replace(/[-\s]+/gu, " ").trim();
  const collection = hadithCollections.find(([, pattern]) => pattern.test(name));
  return collection ? { kind: "hadith", collection: collection[0], number: Number(number), suffix: suffix.toLowerCase() } : null;
}

export function parseDuaCitationQuery(query: string): DuaCitation | null {
  if (!/[0-9\u0660-\u0669\u06f0-\u06f9\uff10-\uff19]/u.test(query)) return null;
  const text = normalizeCitationText(query);
  const verse = text.match(quranQuery);
  return verse ? quranCitation(verse) : hadithCitation(text);
}

export function indexDuaCitations(reference: string): DuaCitation[] {
  const text = normalizeCitationText(reference);
  if (/^qur['’‘ʿʼ]?an\s*·/iu.test(text)) {
    const verse = text.match(verseRange);
    return verse ? [quranCitation(verse)] : [];
  }
  return text.split("·").flatMap(part => {
    const citation = hadithCitation(part.trim().replace(/^also\s+/iu, ""));
    return citation ? [citation] : [];
  });
}

export function matchesDuaCitation(citation: DuaCitation, query: DuaCitation) {
  if (citation.kind === "quran" && query.kind === "quran") {
    return citation.chapter === query.chapter && query.firstVerse <= query.lastVerse
      && citation.firstVerse <= query.firstVerse && query.lastVerse <= citation.lastVerse;
  }
  if (citation.kind === "hadith" && query.kind === "hadith") {
    return citation.collection === query.collection && citation.number === query.number && citation.suffix === query.suffix;
  }
  return false;
}
