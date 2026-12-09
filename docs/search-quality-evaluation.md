# Phase 9 search quality evaluation

## Review the 36 queries

Run this from the Ijabah project folder in PowerShell. Replace `Your initials` with the name or initials you want recorded with the review.

```powershell
npm.cmd run search:review -- --reviewer "Your initials"
```

The reviewer displays one query and the top five results from keyword, semantic, and hybrid retrieval. Each result has a catalog number, title, source reference, and direct link. The same catalog number refers to the same du’a across all three lists. A grade is saved immediately to [`scripts/dua-search-evaluation.json`](../scripts/dua-search-evaluation.json), and reopening starts at the first unfinished query in the selected split.

| Command | Action |
| --- | --- |
| `r 3, 12` | Mark catalog entries 3 and 12 relevant. |
| `p 3` / `i 3` | Mark an entry partially relevant or irrelevant. |
| `view 3` | Read the entry’s Arabic, English meaning, source, and context. |
| `catalog outside` | List entries outside the combined top-five results. |
| `catalog missing` | List entries that none of the three methods retrieved at any rank. |
| `catalog ungraded` / `find words` | Find remaining or potentially relevant entries in the full catalog. |
| `finish` | Confirm the query once all catalog entries have a grade. |
| `finish rest-irrelevant` | After inspecting the ungraded remainder, explicitly mark it irrelevant and finish. Every displayed top-five result must already have a grade. |
| `show` / `status` / `goto qNN` / `quit` | Reopen the rankings, see progress, jump to a query, or exit. |

Mark an entry **relevant** when its words or published context directly address the searcher’s situation. Use **partially relevant** when it offers related support but leaves an important part of the request unanswered. Mark it **irrelevant** when the connection would be too weak or misleading for the searcher. Use your judgment about the query and the source card. Search rank, category, and cosine score provide no labels. Use the full catalog to identify relevant entries the lists missed, so recall measures omissions as well as successes.

The dataset has **24 development queries** and **12 held-out queries**, selected before labeling. Tune with the development set. Have a reviewer complete the held-out set independently, freeze the ranking changes, and then use that set for final validation. Repeatedly changing the system in response to held-out scores turns those prompts into another development set. For a second round of tuning, collect a fresh held-out sample.

```powershell
npm.cmd run search:benchmark -- --split development --details
npm.cmd run search:review -- --reviewer "Your initials" --split holdout
npm.cmd run search:benchmark -- --split holdout --details
```

`--judgments path` lets either command use a separate copy. The benchmark can also read the previous binary-label format. A completed legacy binary review maps its marked entries to grade 2 and the rest to grade 0. Draft labels remain unfinished.

## What the result means

- **Precision@5** divides the number of relevant or partially relevant returns by five, even when fewer than five results appear. **Recall@5** divides that same hit count by the number of relevant or partially relevant entries in the entire catalog. If the query has four positive grades and hybrid returns three in the top five, precision is `3/5` and recall is `3/4`.
- **Mean Reciprocal Rank (MRR)** averages `1 ÷ rank of the first positive result` across queries. A first hit at rank 2 contributes `0.5`. Retrieving no positive result contributes zero.
- **nDCG@5** measures the graded usefulness and ordering of the first five results. An entry graded 2 earns gain 3, grade 1 earns gain 1, and grade 0 earns none. Lower ranks receive less credit. The score is divided by the ideal ranking for that query. Putting a directly relevant du’a ahead of a partial match can improve nDCG even when precision and recall stay the same.
- **Coverage** is available before labeling. Query coverage counts prompts with at least one result. Catalog coverage at five counts the distinct catalog entries appearing anywhere in a method’s top-five lists, divided by 66. Neither tells you whether the returned du’as address the query.
- For a finished query with zero positive grades, recall and nDCG are undefined and omitted from their averages. Precision and reciprocal rank are zero. A separate abstention rate reports how often the system correctly returned nothing on those queries.

`--details` gives the result IDs, per-query p50 and p95, and current and baseline metrics for each finished query. Aggregate quality metrics are blank until the entire selected split is reviewed. The frozen Phase 8 rankings compare against the same judgments when the catalog and query wording match. Each mode uses the same warmup and timed queries in rotating order. The timing excludes model startup, rendering, and transfer.

## What the search engine does today

Ijabah’s [encoder](../src/utils/duaSemantics.ts) uses **pretrained static embeddings** from Potion Base 2M. MinishLab describes the weights as distilled from BGE Base English v1.5, trained with Tokenlearn and reduced with PCA. Ijabah loads those existing weights. Its [index builder](../scripts/build-dua-index.mjs) verifies the model files, quantizes 29,528 token rows to four-bit coordinates with one scale per row, and builds one document vector from each published English title, translation, and context. [Potion Base 2M model card](https://huggingface.co/minishlab/potion-base-2M)

At search time, the encoder looks up WordPiece token vectors, sums their 64 coordinates, and normalizes the result to unit length. The coordinates are learned features rather than named topics or probabilities. The searcher passes eligible English query terms to this encoder, compares unit vectors by dot product, and qualifies matches at a cosine of `0.37` or higher. It blends this bounded score with lexical points and a primary-category boost. Semantic search describes using meaning signals to retrieve items. A pretrained embedding model is one way to supply those signals. The topic cues also express meaning, through hand-written rules.

The audit found these behaviors in the development queries. These are retrieval observations. A reviewer still needs to judge usefulness.

| Case | Observation |
| --- | --- |
| Exact `20:114` and the Arabic wording “رَبِّ زِدْنِي عِلْمًا” | Keyword and hybrid each returned the same single catalog record, `knowledge`. The semantic path is English-oriented and returned nothing for either query. |
| “I want to feel unburdened by guilt and remorse” | Keyword returned zero. Semantic and hybrid returned nine each and put the same card first. |
| Exam worry and the patience prompt | Hybrid returned 18 and 14 respectively. The exam query matched both Knowledge and Hardship. A card’s highest matching theme score is used. |
| An ill parent and worry in the same prompt | Hybrid returned 25 results and had 16 adjacent equal-score positions. The current stable sort preserves catalog order on equal scores. The review can reveal whether those ties bury useful results. |
| The 291-character school-and-family prompt | Keyword returned zero, semantic returned 37, and hybrid returned 43. Longer input is capped at 320 characters. The human review will show how much of the broad result set helps. |

## Phase 9 baseline measurement

Windows ARM64 with Node 26.13.1, 2,880 warmed samples per mode, across all 36 prompts. The current rankings matched the frozen Phase 8 rankings for every query and mode. The offline index is byte-for-byte identical at **1,360,612 bytes**. The entry JavaScript and CSS are also the same size as the Phase 8 build.

| Mode | p50 | p95 | Queries with results | Distinct du’as in top fives |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 0.160 ms | 0.270 ms | 15/36 | 27/66 |
| Semantic | 0.041 ms | 0.087 ms | 17/36 | 36/66 |
| Hybrid | 0.226 ms | 0.375 ms | 26/36 | 49/66 |

Search ran locally with $0 in API charges. Timing variations across runs do not imply a ranking speed change. All 36 queries were unreviewed for this run, so precision, recall, MRR, and nDCG were unscored. Ranking changes should follow the human review, with before-and-after results compared on identical labels and the held-out set reserved for final validation.

Verification passed for 144 automated tests, 18 Chromium checks, TypeScript, and the production build. The review CLI was exercised against a disposable copy of the dataset to check saving, resuming a partial review, and rejecting premature completion.
