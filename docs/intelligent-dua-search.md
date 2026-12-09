# Ijabah intelligent du’a search

Open **Search** from the main navigation or open Discover and describe a situation. Search also accepts Arabic wording, transliteration, and references such as `20:114`. Results show the original source link and a short explanation of the match. The cards use the same Save and Schedule actions as the rest of Discover.

## What changed

Discover already ranked keywords and topic cues, supported category filters, and rendered sourced cards. My Du’as has a separate search for the user’s own library. Today’s personalization ranks featured du’as using saved items, explicit interests, and optional reading history. Supabase handles account and sync features. Intelligent Discover search reuses the catalog, themes, and organizer controls. It runs independently of personalization and Supabase.

- [`src/data/duas.ts`](../src/data/duas.ts) exposes the published, sourced catalog for retrieval. Discover retains the composed community supplication in browsing. Search indexes the 66 sourced entries and does not load personal du’as, the private verification catalog, or pending research records.
- [`src/utils/duaSearch.ts`](../src/utils/duaSearch.ts) prepares the lexical index once and exposes keyword, semantic, and hybrid modes. Discover uses hybrid. Until the semantic asset loads, the same function returns word and topic matches. It falls back to those matches if the asset is unavailable.
- [`src/utils/duaSemantics.ts`](../src/utils/duaSemantics.ts) loads one static model asset. It uses only published English titles, meanings, and context already displayed on the cards to form document embeddings. The Arabic, transliteration, and references remain available to lexical retrieval. Search text is processed in memory on the device. The browser caches the downloaded model and the searcher caches published vectors for that model.
- [`scripts/build-dua-index.mjs`](../scripts/build-dua-index.mjs) quantizes the pinned 64-dimensional Potion weights to four bits per coordinate with a scale per token. It generates the indexed document vectors locally and puts both the model and the catalog vectors in the same file. A changed public record falls back to local embedding until the index is regenerated. The service worker precaches the model with the production app. [Model card](https://huggingface.co/minishlab/potion-base-2M/tree/389b9f6)

The model first needs to be downloaded. An installed PWA with its precache populated can retrieve related English meanings offline, even on the first search. The app limits input to 320 characters. Short, unfamiliar, and ambiguous queries can have sparse or empty results. The semantic encoder is English-oriented. Arabic and numeric references use lexical retrieval.

## How ranking works

1. The keyword pass normalizes case, diacritics, and punctuation. It looks for full phrases, term overlap, and prefixes. Title matches carry more weight than hits in body text. Chapter-and-verse syntax restricts results to matching catalog references.
2. The topic pass matches phrases from [`duaTopics.ts`](../src/data/duaTopics.ts) and checks each card’s category tags. A match in a card’s primary category gets four extra points. When several themes match, general Hardship receives fewer points so a specific topic such as Knowledge can lead for a query about exam worry.
3. The semantic pass encodes the English content words and compares the query vector with each document vector. A cosine of at least `0.37` qualifies for semantic retrieval. The hybrid score adds a bounded bonus for qualifying vectors to the word and topic scores. A result can enter the list on semantic evidence alone. The threshold and weights are initial rules pending human relevance evaluation.

For example, “I’m worried about my exams” triggers Knowledge and Hardship. The first result asks for increased knowledge. “Unburdened by guilt and remorse” exercises the semantic pass without a lexical match. Relevance explanations describe the evidence the ranking used. The result objects reference the original catalog entries, so a query cannot cause the system to compose an Arabic supplication, translation, source, or religious ruling.

## Run the evaluation

```powershell
npm.cmd run build
node --experimental-strip-types scripts/benchmark-dua-search.mjs
node --experimental-strip-types scripts/benchmark-dua-search.mjs --details
node --experimental-strip-types scripts/benchmark-dua-search.mjs --catalog
```

The fixture in [`scripts/dua-search-evaluation.json`](../scripts/dua-search-evaluation.json) contains 36 authored prompts across natural language, paraphrases, lookups, multi-intent, ambiguity, typos, and coverage checks. The expected results still require human review. To label them, copy the fixture and compare each query against the published catalog from `--catalog`. Set each `relevantIds` to all IDs a user would reasonably find helpful. Use an empty array only when you have reviewed the query and found no relevant entry. Leave uncertain judgments as `null`. Fill in `review` with the human reviewer’s `by` name and `date` in `YYYY-MM-DD` format. Run the benchmark with `--judgments <path-to-reviewed-copy.json>`.

The benchmark leaves relevance metrics blank until all judgments and the reviewer are present. It reports warm p50 and p95 engine latency for all three modes and estimates gzip byte counts for the built artifacts. It also shows the per-query result IDs with `--details`. These timings exclude browser rendering, network transfer, and first-time PWA installation.

### Measured results

Windows ARM64, Node 26.13.1, 66 published entries, 36 queries, and 2,880 timed searches per mode.

| Retrieval mode | p50 | p95 | Paid API cost per query |
| --- | ---: | ---: | ---: |
| Keyword | 0.138 ms | 0.188 ms | $0 |
| Semantic | 0.035 ms | 0.051 ms | $0 |
| Hybrid | 0.196 ms | 0.245 ms | $0 |

Reading the model from disk and decoding it took 24.3 ms in this run. Local model packaging and indexing took 338.9 ms, including 8.2 ms to embed the catalog, with $0 in API charges. These are development-machine measurements.

The main production JavaScript and CSS grew by 7,567 bytes raw and 2,736 bytes gzip against the pre-feature build. The separate semantic asset adds 1,360,612 bytes to the offline precache and compresses to 1,051,151 bytes with gzip. Warm searches reuse the model in memory.

Recall@5, precision@5, and mean reciprocal rank are pending human review of all 36 prompts.

All 140 automated tests and 18 Chromium checks passed. The browser checks covered keyboard entry from the main navigation, source links, Save and Schedule, category narrowing and recovery, mobile layout, word and topic fallback on a model load failure, and semantic retrieval on the first offline search. TypeScript and the production build passed. Vite retained its existing large-entry-chunk warning.

## Generate the index locally

The checked-in index works without downloading any tools or contacting a model provider at runtime. To regenerate it after editing the published catalog, download `tokenizer.json` and `model.safetensors` from the pinned model revision into a local folder and run:

```powershell
node --experimental-strip-types scripts/build-dua-index.mjs 'C:\path\to\potion-389b9f6'
```

The script verifies both SHA-256 hashes and reports catalog embedding time, total generation time, and provider cost. Normal search and evaluation require no key. [Pinned model files](https://huggingface.co/minishlab/potion-base-2M/tree/389b9f6)

## Learn from the code

**Embeddings and vectors.** An embedding represents text as a list of numbers. `createDuaEncoder` splits words into known tokens or smaller WordPiece tokens. It looks up each token’s learned 64 numbers, pools them by addition, and divides by the vector length. Text with similar learned patterns can end up pointing in similar directions.

**Cosine similarity.** Cosine measures how closely the vectors point in the same direction. With unit-length vectors, `cosineSimilarity` can use a dot product. `1` means the vectors point in the same direction, `0` means perpendicular, and `-1` means opposite. A score is a ranking signal. It does not certify that two du’as mean the same thing.

**Keyword, semantic, and hybrid retrieval.** A verse number is strongest as an exact lookup. A phrase about guilt can match prayers for forgiveness even without the word “forgive.” Hybrid ranking combines these signals and respects the catalog’s topics. Retrieval selects records that already exist. Text generation would produce a new sequence of words, which this search never asks a model to do.

**Recall, precision, and reciprocal rank.** Suppose a reviewer marks four entries relevant and three appear in the first five results. Recall@5 is `3/4` and precision@5 is `3/5`. If the first relevant entry is second, reciprocal rank is `1/2`. The harness averages per-query scores, excludes queries with no relevant entries from recall, and separately reports how often those queries return nothing.

**When to use pgvector.** A linear scan of 66 vectors is inexpensive and works during a loss of connectivity. Consider a vector index in PostgreSQL if measured corpus size, query volume, update frequency, or database-side access filters make the local scan and distribution of the index impractical. Compare exact scans with HNSW or IVFFlat for latency and recall using human-reviewed queries before changing the architecture. [pgvector documentation](https://github.com/pgvector/pgvector)

**Exercise.** Copy the evaluation fixture and add a prompt that says “I fell behind on my classwork.” Leave its `relevantIds` as `null`. Run the benchmark with `--judgments <your-copy.json> --details`. Add `classwork` to the Knowledge cues, then rerun the same command. Compare the three rankings for your prompt and explain which mode picked up the new cue.
