# Phase 11 search quality evaluation

**Pending human evaluation.** The published corpus contains 66 sourced du’as. Human review is complete for 0 of 24 development queries and 0 of 12 held-out queries. Precision@5, Recall@5, MRR, nDCG@5, and the absolute and relative quality improvements are unavailable. The final held-out evaluation will run after review and development selection.

## Start human review

From the Ijabah project folder in PowerShell, replace `Your initials` with the reviewer name or initials you want recorded.

```powershell
npm.cmd run search:review -- --reviewer "Your initials" --split development
```

The development queue starts with the union of the frozen keyword, semantic, and hybrid top fives, displayed in catalog order. Each du’a appears once for grading even when multiple methods retrieved it. The terminal shows the query, title, Arabic, English meaning, source, and source link. Type `rankings` to see the three lists if you need them. The queue then proceeds through the remaining published catalog.

The CLI saves each change to `scripts/dua-search-judgments.local.json` and reopens at the first unfinished query. The file is git-ignored. Use `--judgments path` with the review, benchmark, and evaluation commands to work on another copy. Preserve the local judgment file as the record of your review. The tracked fixture defines the original wording and split. [Query fixture](../scripts/dua-search-evaluation.json)

| Command | Action |
| --- | --- |
| `r`, `p`, `i` | Mark the displayed card relevant, partially relevant, or irrelevant and advance. |
| `r 3, 12` | Grade specific catalog cards together. This also works with `p` and `i`. |
| `view 3`, `card next`, `card prev` | Read the full sourced card or browse the queue without grading. |
| `find words`, `catalog`, `catalog ungraded` | Find candidates and remaining ungraded cards across the full catalog. |
| `catalog outside`, `catalog missing` | In development, find cards outside the top-five pool or absent from all three baseline results at any rank. |
| `clear 3`, `p 3` | Clear or change a grade. A change reopens a finished query until you confirm it again. |
| `finish` | Confirm a query when all cards have grades. |
| `finish rest-irrelevant` | After inspecting the ungraded remainder, explicitly grade it irrelevant and finish. Grade each development pool candidate first. |
| `status`, `goto qNN`, `quit` | Check finished and draft queries, revisit a query in the selected split, or exit. |

Grade a card **relevant** when its words or published context directly address the query. Grade it **partially relevant** when it offers related support while leaving an important part of the request unanswered. Grade it **irrelevant** when the connection would be too weak or misleading. A missed du’a can still be relevant. Human judgments on these omissions are essential for measuring recall.

## Measure and select on development

```powershell
npm.cmd run search:benchmark -- --details
npm.cmd run search:evaluate -- --split development --details
```

These commands retrieve the 24 development prompts. Compare each method with the frozen baseline rankings using the same assessments. Until the split is complete, the reports show coverage, latency, and progress. Aggregate relevance metrics remain unavailable. [Frozen ranks](../scripts/dua-search-baseline.json)

Once development labels are complete, group the missed relevant IDs and misplaced partials by failure type. Inspect normalization and token overlap on English, Arabic, and mixed-language queries. Check whether synonyms and broad topic cues help or displace specific matches. For long prompts, inspect which terms carry the intent. For zero-keyword queries, inspect semantic-only successes and false positives. Citation correctness has separate tests against published metadata.

Compare the current additive score, a calibrated lexical and cosine blend, and rank fusion using development results if the reviewed errors justify those experiments. Choose by development Precision@5, use nDCG@5 to check whether the more useful cards rise to the top, and check Recall@5, p50, p95, and bundle size before freezing. **Weights** determine how strongly each signal moves a card. A higher topic weight could lift Knowledge cards for an exam query and also push stronger wording matches down. Human judgments reveal which effect dominates.

The **development set** is the practice set for selecting those rules. The **held-out set** tests the frozen choice on independent prompts. Adjusting the rules after seeing held-out results is **overfitting** the evaluation. A later round needs a fresh held-out sample.

## Freeze and report held-out results

Run these commands after selecting the ranking configuration on development. Held-out review presents the complete catalog in catalog order, with search results hidden.

```powershell
npm.cmd run search:evaluate -- --freeze test-results/dua-search-frozen.json
npm.cmd run search:review -- --reviewer "Your initials" --split holdout
npm.cmd run search:evaluate -- --split holdout --frozen test-results/dua-search-frozen.json
```

The freeze binds the ranking implementation, catalog, model asset, query plan, baseline, and development judgments. Final evaluation requires all held-out judgments and matching frozen inputs. It ranks each held-out query once per mode. The local receipt guards against repeat scoring and holds the final report. Keep the receipt, freeze, judgment file, and implementation together for reproducibility. If a production change is proposed after viewing the final evidence, evaluate it on a new holdout.

## Read the metrics

- **Precision@5** counts relevant and partially relevant results in the first five positions and always divides by five. Three hits among four returned items gives `3/5 = 60%`.
- **Recall@5** divides those hits by all positive grades in the catalog. If the reviewer finds four useful du’as and the top five contains three, recall is `3/4 = 75%`. An omitted card still contributes to the denominator.
- **Mean Reciprocal Rank** averages the reciprocal of the first positive result’s rank. The first positive result at rank two contributes `1/2`. A query without a positive hit contributes zero.
- **nDCG@5** rewards strong judgments and early ranks. Relevant, partially relevant, and irrelevant have gains of 3, 1, and 0. Gains are discounted by `log₂(rank + 1)` and divided by the ideal order for that query. Swapping a direct answer ahead of a partial match can raise nDCG while leaving precision unchanged.
- **Query coverage** counts queries returning at least one result. **Catalog coverage at five** counts distinct du’as appearing in the top five across prompts. Coverage describes reach. Relevance grades determine quality.

A completed query with zero positive judgments contributes zero to Precision@5 and MRR. Recall and nDCG are undefined for that query and excluded from their respective averages. An abstention metric records how often the engine returned nothing on such queries. The final report compares the frozen keyword baseline to the final hybrid result and also shows pre- and post-change scores for each mode. Percentage-point gain is `100 × (hybrid − keyword)`. Relative gain is `100 × (hybrid − keyword) / keyword` and is undefined when keyword precision is zero.

## Reproduced pre-change baseline

The original harness at commit `36aeb9aae301c940186d9f9e4475fcdbf6176b6f` ran with `node --experimental-strip-types scripts/benchmark-dua-search.mjs --split all`. This initial reproduction recorded latency, aggregate coverage, and exact agreement with the frozen rankings. The current benchmark accepts the development split only. The new candidate has yet to run on held-out queries.

| Mode | Median | p95 | Queries with results | Distinct du’as in top fives |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 0.143 ms | 0.203 ms | 15/36 | 27/66 |
| Semantic | 0.036 ms | 0.068 ms | 17/36 | 36/66 |
| Hybrid | 0.201 ms | 0.288 ms | 26/36 | 49/66 |

On the original harness restricted to development, p50 and p95 were 0.144 and 0.220 ms for keyword, 0.037 and 0.072 ms for semantic, and 0.202 and 0.312 ms for hybrid. Query coverage was 10/24, 13/24, and 19/24, respectively. The previous documented all-query hybrid result was 0.226 ms median and 0.375 ms p95. Runtime variation between runs is expected.

**Benchmark environment.** Windows 11 Home build 10.0.26200, ARM64 Snapdragon X X126100 with 8 logical processors, Node v26.13.1, V8 14.6.202.34-node.40. Each mode runs on all 66 published documents without a scope filter. The harness warms up for 20 rounds and times 80 rounds at rotated mode order, yielding 2,880 samples per mode for 36 queries or 1,920 for 24. It uses `performance.now()` around synchronous retrieval and nearest-rank percentiles over the pooled samples. Browser rendering, network, initial asset loading, and index setup sit outside warm query timing.

**Retrieval configuration.** The keyword engine normalizes text and scores exact phrases, term hits, and prefixes. It gives exact titles 40 points, other exact wording 28, term hits up to 20, and prefixes up to one. Hybrid combines those with up to 28 topic points and a bonus of `1 + 24 × (cosine − 0.37)` for cosine at or above 0.37. Semantic-only retrieval sorts by qualifying cosine. Queries are capped at 320 characters, and ordinary equal scores retain catalog order. All modes run locally with zero paid API cost.

**Implementation change.** Structured, standalone Qur’an and hadith references now use the published chapter, verse range, collection, number, and suffix as applicable. For example, `20:26` can retrieve a card sourced to `20:25–28`, while `25:28` cannot match that same card. Tests also cover Arabic-Indic digits, aliases, and unknown citations. This is a source-lookup correctness fix. All 24 development result lists still match the frozen baseline in each mode.

## Phase 11 development benchmark

After the citation fix, the warm benchmark used 1,920 measurements per mode. Final held-out quality and final frozen-configuration latency are pending.

| Mode | Median | p95 | Queries with results | Changed development rankings |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 0.153 ms | 0.352 ms | 10/24 | 0 |
| Semantic | 0.041 ms | 0.125 ms | 13/24 | 0 |
| Hybrid | 0.218 ms | 0.493 ms | 19/24 | 0 |

**Model and index size.** The pinned Potion Base 2M asset contains 29,528 token rows with four-bit weights and 66 float32 document vectors of 64 dimensions. The file is 1,360,612 bytes total, including 16,896 bytes of document vectors, and compresses to 1,051,151 gzip bytes. Its checksum matches the frozen baseline. The production entry JavaScript and CSS total 964,758 bytes, or 279,747 bytes with gzip.

**Index setup.** In this run the model took 22.087 ms to read and decode, and the lexical index took 14.858 ms to build. Looking up the 66 stored document vectors took 0.256 ms. Re-embedding the 66 entries with the decoded quantized model took 3.233 ms. These one-time measurements exclude model quantization.

**Verification.** The production build, TypeScript check, and 165 automated tests passed. A headless Chromium smoke test checked that the production service worker cached the model, the first offline semantic search returned a sourced card, an Arabic-Indic citation returned the correct verse range, and a wrong chapter returned no matches.

## Resume evidence and limitations

| Required evidence | Status |
| --- | --- |
| Frozen keyword Precision@5 on holdout | Pending human evaluation |
| Final hybrid Precision@5 on holdout | Pending human evaluation |
| Absolute and relative Precision@5 improvement | Pending human evaluation |
| Recall@5, MRR, nDCG@5 | Pending human evaluation |
| Warm hybrid median and p95 | Pre-change 36-query baseline 0.201 ms and 0.288 ms. Current 24-query development run 0.218 ms and 0.493 ms. Final values pending. |
| Evaluation corpus and independently reviewed queries | 66 sourced du’as. 0/24 development and 0/12 holdout reviewed. |
| Implementation version | Baseline commit above. Current evaluation implementation SHA-256 `aee9977981146598f65d70f83225716ebcb16409cae5163a4740308182657e45`. The final report records the version frozen after development. |
| Resume bullet | Pending human evaluation |

The 12-query holdout is a small sample of written prompts. One additional hit changes macro Precision@5 by 1.67 percentage points. A single reviewer can apply grades consistently across methods, with limited evidence about how other people would judge the same cards. The local warm timings apply to this machine, model, and corpus. The model is English-oriented, so Arabic and mixed-language quality needs separate attention. The final report can substantiate the requested resume claim only if the measured hybrid precision beats the frozen keyword baseline and the measured warm median is below 1 ms.
