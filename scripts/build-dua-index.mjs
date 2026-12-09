import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { publishedDuas } from "../src/data/duas.ts";
import {
  createDuaEncoder, documentFingerprint, documentText, embeddingDimensions, semanticAssetPath,
} from "../src/utils/duaSemantics.ts";

// Free model files from minishlab/potion-base-2M at revision 389b9f6.
const sourceHashes = {
  "tokenizer.json": "e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50",
  "model.safetensors": "f95ffde02ad06f63ae38eb9d400038cd5ccaf8411ec3cb650c6025113f96cbb8",
};
const modelDirectory = process.argv[2];
if (!modelDirectory) throw new Error("Pass a directory containing the pinned tokenizer.json and model.safetensors.");

const started = performance.now();
const [tokenizerFile, weightsFile] = await Promise.all(Object.entries(sourceHashes).map(async ([name, hash]) => {
  const file = await readFile(join(modelDirectory, name));
  assert.equal(createHash("sha256").update(file).digest("hex"), hash, `${name} does not match the pinned revision`);
  return file;
}));

const { model } = JSON.parse(tokenizerFile);
assert.equal(model.type, "WordPiece");
assert.equal(model.continuing_subword_prefix, "##");
const vocabulary = [];
for (const [word, id] of Object.entries(model.vocab)) vocabulary[id] = word;
const vocabularySize = vocabulary.length;
assert.equal(Object.keys(model.vocab).length, vocabularySize);

const headerEnd = 8 + Number(weightsFile.readBigUInt64LE(0));
const { embeddings } = JSON.parse(weightsFile.toString("utf8", 8, headerEnd));
assert.equal(embeddings.dtype, "F32");
assert.deepEqual(embeddings.shape, [vocabularySize, embeddingDimensions]);
assert.deepEqual(embeddings.data_offsets, [0, vocabularySize * embeddingDimensions * 4]);

const scales = new Float32Array(vocabularySize);
const packedWeights = new Uint8Array(vocabularySize * embeddingDimensions / 2);
for (let row = 0; row < vocabularySize; row++) {
  const rowOffset = headerEnd + row * embeddingDimensions * 4;
  const values = Array.from({ length: embeddingDimensions }, (_, column) => weightsFile.readFloatLE(rowOffset + column * 4));
  scales[row] = Math.max(...values.map(Math.abs)) / 7;
  const quantized = values.map(value => scales[row] ? Math.round(value / scales[row]) + 7 : 7);
  for (let column = 0; column < embeddingDimensions; column += 2) {
    packedWeights[(row * embeddingDimensions + column) / 2] = quantized[column] | (quantized[column + 1] << 4);
  }
}

const encoder = createDuaEncoder(vocabulary, scales, packedWeights);
const embeddingStarted = performance.now();
const records = publishedDuas.map(dua => {
  assert.ok(dua.url && dua.reference && !dua.personal, `Published source metadata required for ${dua.id}`);
  const text = documentText(dua);
  const vector = encoder.encode(text);
  assert.ok(vector, `No embedding for ${dua.id}`);
  return { id: dua.id, fingerprint: documentFingerprint(text), vector };
});
const embeddingMs = performance.now() - embeddingStarted;
const header = Buffer.from(JSON.stringify({
  version: 1,
  vocabulary,
  documents: records.map(({ id, fingerprint }) => [id, fingerprint]),
}));
const prefix = Buffer.alloc(Math.ceil((4 + header.length) / 4) * 4);
prefix.writeUInt32LE(header.length);
header.copy(prefix, 4);

function floatBytes(values) {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => bytes.writeFloatLE(value, index * 4));
  return bytes;
}

const index = Buffer.concat([prefix, floatBytes(scales), packedWeights, ...records.map(({ vector }) => floatBytes(vector))]);
const output = new URL(`../public${semanticAssetPath}`, import.meta.url);
await writeFile(output, index);
console.log(JSON.stringify({
  documents: records.length, vocabularySize, dimensions: embeddingDimensions, bytes: index.length,
  catalogEmbeddingMs: Number(embeddingMs.toFixed(2)), totalGenerationMs: Number((performance.now() - started).toFixed(2)),
  paidProviderCostUSD: 0,
}, null, 2));
