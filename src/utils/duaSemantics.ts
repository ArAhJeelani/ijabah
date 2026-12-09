import type { Dua } from "../data/duas.ts";

export const semanticAssetPath = "/assets/dua-search-potion-v1.bin";
export const embeddingDimensions = 64;
const packedRowSize = embeddingDimensions / 2;

interface ModelMetadata {
  version: number;
  vocabulary: string[];
  documents: [id: string, fingerprint: number][];
}

export interface DuaSemanticModel {
  hasWord(word: string): boolean;
  encode(text: string): Float32Array | null;
  document(dua: Dua): Float32Array | null;
}

export function documentText(dua: Dua) {
  return [dua.title, dua.translation, dua.context].join("\n");
}

// Detect edits to published text since the static index was built.
export function documentFingerprint(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function cosineSimilarity(left: Float32Array, right: Float32Array) {
  // The encoder and the stored document vectors already have unit length.
  let dot = 0;
  for (let i = 0; i < embeddingDimensions; i++) dot += left[i] * right[i];
  return Math.min(1, Math.max(-1, dot));
}

function wordPieces(word: string, ids: ReadonlyMap<string, number>) {
  if (word.length > 100) return [];
  const exact = ids.get(word);
  if (exact !== undefined) return [exact];

  const pieces: number[] = [];
  let start = 0;
  while (start < word.length) {
    let end = word.length;
    let id: number | undefined;
    while (end > start) {
      id = ids.get((start ? "##" : "") + word.slice(start, end));
      if (id !== undefined) break;
      end--;
    }
    if (id === undefined) return [];
    pieces.push(id);
    start = end;
  }
  return pieces;
}

export function createDuaEncoder(
  vocabulary: readonly string[],
  scales: Float32Array,
  packedWeights: Uint8Array,
) {
  const ids = new Map(vocabulary.map((word, id) => [word, id]));
  return {
    hasWord: (word: string) => ids.has(word),
    encode(text: string) {
      const words = text.toLowerCase().normalize("NFKD").replace(/\p{Mark}/gu, "").match(/[a-z0-9]+/g) ?? [];
      const vector = new Float32Array(embeddingDimensions);
      for (const word of words) {
        for (const token of wordPieces(word, ids)) {
          const scale = scales[token];
          const row = token * packedRowSize;
          for (let column = 0; column < packedRowSize; column++) {
            const pair = packedWeights[row + column];
            vector[column * 2] += ((pair & 15) - 7) * scale;
            vector[column * 2 + 1] += ((pair >> 4) - 7) * scale;
          }
        }
      }
      const norm = Math.hypot(...vector);
      if (!norm) return null;
      return vector.map(value => value / norm);
    },
  };
}

export function readSemanticModel(buffer: ArrayBuffer): DuaSemanticModel {
  const bytes = new DataView(buffer);
  const headerLength = bytes.getUint32(0, true);
  const { version, vocabulary, documents } = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength)),
  ) as ModelMetadata;
  const scalesOffset = Math.ceil((4 + headerLength) / 4) * 4;
  const packedOffset = scalesOffset + vocabulary.length * 4;
  const documentsOffset = packedOffset + vocabulary.length * packedRowSize;
  if (version !== 1 || !vocabulary.length || documentsOffset + documents.length * embeddingDimensions * 4 !== buffer.byteLength) {
    throw new Error("Unexpected du’a search model format");
  }
  const encoder = createDuaEncoder(
    vocabulary,
    new Float32Array(buffer, scalesOffset, vocabulary.length),
    new Uint8Array(buffer, packedOffset, vocabulary.length * packedRowSize),
  );
  const index = new Map(documents.map(([id, fingerprint], i) => [id, {
    fingerprint,
    vector: new Float32Array(buffer, documentsOffset + i * embeddingDimensions * 4, embeddingDimensions),
  }]));
  return {
    ...encoder,
    document(dua) {
      if (dua.personal || !dua.url) return null;
      const text = documentText(dua);
      const indexed = index.get(dua.id);
      return indexed?.fingerprint === documentFingerprint(text) ? indexed.vector : encoder.encode(text);
    },
  };
}

let modelRequest: Promise<DuaSemanticModel> | undefined;

export function loadDuaSemantics() {
  modelRequest ??= fetch(semanticAssetPath).then(response => {
    if (!response.ok) throw new Error("Du’a search model unavailable");
    return response.arrayBuffer();
  }).then(readSemanticModel).catch(error => {
    modelRequest = undefined;
    throw error;
  });
  return modelRequest;
}
