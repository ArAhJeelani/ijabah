# Ijabah du’a research pilot

The five records in [pilot.json](pilot.json) are a manually checked pilot. Each includes the Arabic narration and its selected excerpt, reference, context, verification date, topics and a draft original English rendering. The Arabic transcription omits web formatting marks and uses visible quotation delimiters. Compare the excerpt and its surrounding words with the linked source before approval.

| Candidate | Topics | Source |
| --- | --- | --- |
| Sayyid al-Istighfar | Forgiveness, Gratitude | [Sahih al-Bukhari 6306](https://sunnah.com/bukhari:6306) |
| Refuge from worry and grief | Anxiety and hardship, Protection | [Sahih al-Bukhari 6369](https://sunnah.com/bukhari:6369) |
| For faith, worldly life and the Hereafter | This life and the Hereafter, Wellbeing | [Sahih Muslim 2720](https://sunnah.com/muslim:2720) |
| For guidance and piety | Guidance, Wellbeing | [Sahih Muslim 2721a](https://sunnah.com/muslim:2721a) |
| Refuge from knowledge that brings no benefit | Knowledge, Protection | [Sahih Muslim 2722](https://sunnah.com/muslim:2722) |

## How the pieces fit

1. **Research and retrieve.** Run the offline discovery batch below or look up a narration on Sunnah.com and record the Arabic, ID, URL and verification date in a local import file after checking the source. Start with Bukhari and Muslim. For manual Riyad as-Salihin imports, supply a direct underlying Bukhari or Muslim link and check that it supports the wording and attribution.
2. **Extract and validate.** `records.py` uses Pydantic, a Python validation library, to check the structure. It looks for the editor’s proposed excerpt as one exact span in the narration, so accent marks and punctuation inside that span survive unchanged. It checks URL and ID consistency. It cannot decide whether a valid-looking reference or editor’s interpretation is accurate. A human checks the actual source, the context, the English wording and reuse rights.
3. **Categorize and compare.** The editor selects one or more topics from a fixed list. The first topic is the card label, and all topics are searchable. Comparison ignores diacritics and punctuation solely to flag similar wording. The original narrations and their IDs stay separate.
4. **Review.** `staging.py` stores records and decision history in SQLite, a single local database file. The terminal dashboard in `manage.py` shows the evidence and accepts Approve, Reject and Request Correction. It runs under a trusted reviewer’s OS account. Keep the database and checkout writable only by authorized operators, and use `--db` before the subcommand to point to a private nonsynced location if needed. There is no public review route.
5. **Publish.** `publisher.py` revalidates approved records and matches each approval to the exact reviewed payload before atomically replacing `src/data/approvedDuas.ts`. The app includes this generated catalog in Discover, My Du’as and calendar scheduling through the existing library. The publisher reads only the staging database. Personal du’as and schedules live in browser storage.

The pilot records cite collection membership as evidence of provenance. Their individual grade and grading authority fields are blank because no separate grade is claimed. If a named grading source reports a dispute, preserve that flag and explain it for the reviewer. Treat English renderings as drafts until a human checks them. An imported translation from another source requires attribution and a defensible reuse basis.

## Run the discovery agent

After installing the requirements using the commands below, run the following from the repository root. The demo database keeps the fixture exercise separate from the primary review queue, which may already contain these references.

```powershell
research/.venv/Scripts/python.exe -X utf8 research/manage.py --db research/demo.sqlite3 discover --limit 5 --dry-run
research/.venv/Scripts/python.exe -X utf8 research/manage.py --db research/demo.sqlite3 discover --limit 5
research/.venv/Scripts/python.exe -X utf8 research/manage.py --db research/demo.sqlite3 show hadith-bukhari-6306
research/.venv/Scripts/python.exe -X utf8 research/manage.py --db research/demo.sqlite3 dashboard
```

The fixture provider reads only the source fields of the checked-in Bukhari and Muslim pilot narrations. The extractor looks for a quoted Arabic invocation and copies a contiguous span exactly. It uses keyword cues for the title, topics, and a draft English explanation. The queue shows that explanation as unverified, along with the full source passage, selected excerpt, direct link, retrieval timestamp, extraction method and uncertainties. A missing or ambiguous exact excerpt is flagged for correction. Narrations without the invocation cue are skipped. This initial rule can miss supplications with different wording or quoting conventions.

The default batch examines up to five narrations. Use `--limit` to change the batch size and `--offset` to start later in the fixture. The report lists proposed or staged candidates, repeated references, unrelated results and errors. Repeated references are skipped and changed source wording is reported without overwriting the queued record. Similar Arabic across different references produces a warning, and both narrations remain visible. A dry run compares against the chosen database without creating or changing it. A source failure is reported with a nonzero exit status, and valid candidates retrieved before an error can still be staged.

In the dashboard, open the candidate, follow its source URL and compare the entire passage, exact excerpt, speaker, context and any duplicate warnings. Reject it or request correction with a reviewer name and note. To bring a candidate forward, request correction if its status is pending, then prepare a reviewed JSON array using the fields in `pilot.json` as a template. Keep the same collection and reference. Supply the actual date you verified the source, the exact confirmed excerpt, title, context and at least one confirmed category. If including an English translation, supply its attribution and reuse basis. Leave discovery-only fields out of the reviewed file. Import it using `manage.py --db research/demo.sqlite3 import reviewed.json --correction` and reopen the dashboard to record a separate approval. For real review, use the actual private database path in place of the demo path. Discovery candidates have no verification date, and the publisher accepts only the reviewed record with an explicit matching approval.

## Live discovery

Discovery has three sources and two extractors.

| `--source` | What it reads | Network | Counted as |
| --- | --- | --- | --- |
| `fixture` (default) | the checked-in pilot | none | development fixture |
| `sunnah-api` | the official Sunnah.com API ([sources.py](sources.py)) | `api.sunnah.com` | real-world |
| `dataset` | a local JSON file you are licensed to use, such as an offline export from Sunnah.com | none | real-world |

| `--extractor` | How it proposes a supplication | Cost |
| --- | --- | --- |
| `rules` (default) | quoted-invocation keyword rule | free |
| `claude` | Claude reads the narration and returns structured JSON ([claude_extractor.py](claude_extractor.py)) | one paid API request per narration |

### Sunnah.com access and reuse

The API is documented in the official OpenAPI spec (`spec.v1.yml` in the [sunnah-com/api](https://github.com/sunnah-com/api) repository).

- **Base URL and key.** The base URL is `https://api.sunnah.com/v1/`. The key goes in the `X-API-Key` header.
- **Getting a key.** Keys are granted by opening a "Request for API access" issue on that repository. The request asks for your purpose and your expected requests per second and per day, and each key gets its own limits.
- **Endpoint.** The provider calls only the documented `GET /hadiths?collection=…&limit=…&page=…` endpoint, which returns narrations in a stable order (`englishURN`). It never scrapes web pages.
- **Reuse terms are not published.** Neither the spec nor the repository states terms for storing or republishing the text, and the repository has no license. Ask about storage, display and redistribution of the Arabic in your access request, and keep their reply.
- **Licensed datasets.** If Sunnah.com offers you an offline export instead, convert it to the `pilot.json` source-field format (`collection`, `reference`, `source_url`, `source_arabic`) and use `--source dataset`.

What the provider stores, and how it protects the source and your quota:

- **Stored text.** It saves the Arabic body with HTML tags removed. No character inside the text is changed, which matches the pilot convention. It also saves the canonical `https://sunnah.com/{collection}:{number}` URL, the reference and the retrieval time.
- **Request pacing.** Requests are at least `SUNNAH_MIN_INTERVAL_SECONDS` apart (default 1 second), with a 15-second timeout.
- **Retries.** Timeouts, 5xx errors and 429 responses are retried at most three times. A `Retry-After` longer than 30 seconds defers the batch instead.
- **Daily budget.** `SUNNAH_DAILY_REQUEST_LIMIT` (optional) refuses a run that could exceed your daily allowance.
- **Batch size.** Live batches are capped at 5 narrations.
- **Resuming.** A cursor per source and collection, stored in `discovery_cursors`, makes each run resume where the last one stopped. An interrupted run never moves the cursor. Pass `--offset N` to re-examine from a chosen position; repeated references are skipped.

### Claude-assisted extraction

The extractor sends only the narration's collection, reference and Arabic text. It sends no user data, reviewer names or notes.

It asks for JSON matching a fixed schema (`output_config.format`) and validates the reply again with Pydantic (`ClaudeProposal`). The schema has no field for the source text, reference or URL. Those are copied from the retrieved narration by code, so Claude cannot change them.

How each kind of reply is handled:

- **Excerpt not found exactly once.** The candidate is staged as `needs_review` with Claude's text left unchanged and a note explaining why.
- **Malformed reply, refusal or truncated reply.** The narration is recorded as an extraction failure, and its token cost is still recorded.
- **Authentication, model or network errors.** The batch stops and is recorded as interrupted. Nothing is staged and the cursor does not move.

Model and cost settings:

- **Model.** Set it with `--claude-model` or `IJABAH_CLAUDE_MODEL` (default `claude-opus-5-5`). Effort is set with `--claude-effort` or `IJABAH_CLAUDE_EFFORT` (default `medium`).
- **Refusal fallback.** Requests opt into server-side refusal fallback (`fallbacks="default"`). The model that actually answered is recorded and priced.
- **Pricing.** Prices come from Anthropic's pricing page, checked 2026-12-02 (see `PRICES_USD_PER_MTOK`). Override them with `IJABAH_CLAUDE_PRICE_INPUT` and `IJABAH_CLAUDE_PRICE_OUTPUT` (USD per million tokens). A model with no known price is reported as unpriced, never guessed.

Every Claude candidate is an unverified discovery. Approving it still requires importing a manually verified record as a correction, then a separate human approval. `publish` is unchanged.

### Safety switches

- **`--preview`** prints the source, start position, the most requests each API could receive, whether a real run would incur charges, and which keys are set. It makes no network call and writes nothing.
- **`--extractor claude` needs `--approve-claude-charges`.** Without it, the command stops before any request.
- **`--dry-run` cannot be combined with Claude.** A dry run writes nothing, so its spending would go unrecorded.
- **Credentials come only from environment variables:** `SUNNAH_API_KEY` and `ANTHROPIC_API_KEY`. Never put them in files inside the repository.

## Metrics and evaluation

The metrics system measures what the pipeline has actually done. It never estimates a number. A value with no evidence behind it is shown as **Not measured**.

### Collect metrics

Recording is automatic.

- `discover` (without `--dry-run`) writes one row to `discovery_runs` per batch and one row to `discovery_events` per narration it examined. These rows are committed in the same transaction as the staged candidates, so a crash never leaves events for candidates that were not staged, or the reverse.
- `publish` writes one row to `publication_events`.
- `evaluate` writes one row to `evaluation_runs` unless you pass `--no-record`.
- `--dry-run` discovery and `metrics` never write anything.

These tables are added beside `candidates` and `history`. The existing tables, review rules and publisher are unchanged. Older databases keep working, and runs from before metrics existed were never stored, so they are not counted.

### Generate a report

```powershell
research/.venv/Scripts/python.exe -X utf8 research/manage.py metrics
research/.venv/Scripts/python.exe -X utf8 research/manage.py metrics --format json
research/.venv/Scripts/python.exe -X utf8 research/manage.py metrics --format markdown --output research/metrics-report.md
```

`metrics` opens the database read-only and counts entries in the catalog file without writing to it. `--output` refuses to write over the database, the catalog, or any `.sqlite3`, `.ts`, `.py` or plain `.json` file. Use a `.md`, `.txt`, `*.report.json` or `*.metrics.json` name. Reports contain counts only: no reviewer names, decision notes, payloads or absolute paths.

### Run an evaluation

```powershell
research/.venv/Scripts/python.exe -X utf8 research/manage.py evaluate --dataset research/datasets/pilot_fixture.json
```

An evaluation dataset is a JSON file with `name`, `kind` (`fixture` or `production`), `labeling` (how the labels were made) and `items`. Each item holds a narration's ID, collection, reference, URL and full Arabic text. It also holds `contains_supplication` and, for positives, `acceptable_excerpts` (exact spans that must appear once in the Arabic) and optionally `categories`. See the docstring in [evaluation.py](evaluation.py) for the full shape.

The extractor runs fresh on every item and is compared with the labels. Approval status, passing validation, or the absence of an exception are never treated as evidence of accuracy.

[datasets/pilot_fixture.json](datasets/pilot_fixture.json) reuses the five pilot labels. The extractor was written against those same narrations, and the set has no negative examples, so its results check the scoring code and are never reported as real-world accuracy.

To measure real accuracy, label a sample of real narrations that the extractor was **not** developed on. Include ones without supplications, so precision is meaningful. Set `"kind": "production"`.

### What the metrics mean

Every metric has a one-sentence definition in the Markdown report and in `metrics.DEFINITIONS`. The most important distinctions:

| Kind | Examples | Source | Behavior |
| --- | --- | --- | --- |
| Cumulative activity | narrations examined, failures, throughput | `discovery_events`, `discovery_runs` | Only increases. Re-running a batch counts again. |
| Unique activity | unique references processed, unique candidates extracted | `COUNT(DISTINCT narration_id)` | Repeated runs do not inflate it. |
| Current state | pending, approved, eligible for publication | `candidates`, `history` | Can go up or down as reviewers act. Includes manually imported records. |
| Accuracy | precision, recall, F1, excerpt accuracy | `evaluation_runs` | Only from a labeled dataset. |

- **Narrations examined vs candidates in the database.** Five narrations examined twice is 10 examined, 5 unique, and 5 candidates. Manually imported records are candidates that no discovery run examined.
- **Precision** = TP / (TP + FP). Of the narrations the extractor flagged, this is the share that really contain a supplication.
- **Recall** = TP / (TP + FN). Of the real supplications, this is the share it found.
- **F1** is their harmonic mean.
- **Excerpt exact accuracy** requires a character-for-character match with an acceptable excerpt, because the app shows the exact Arabic. A letters-only match (diacritics ignored) is reported as a separate, lenient figure.
- **Category precision and recall** are micro-averaged and appear only after 5 or more true positives have topic labels.
- A division by zero is shown as **Not measured**, never as 0% or 100%.
- Results from fewer than 30 narrations are flagged as a small sample.
- **Throughput** is narrations examined divided by the wall-clock minutes of finished runs. It includes retry and rate-limit waits.
- **Average processing time** is measured per narration, from retrieval through extraction.
- **Runs.** A *failed* run could not list narrations. An *interrupted* run hit an unexpected exception, such as Ctrl+C; its examined narrations are counted, and nothing it found was staged. An *unfinished* run has a recorded start but no end, because the process was killed.

### Fixture data vs real-world data

Discovery runs from the `local-fixture` provider are labeled **Development fixture (not real-world)** everywhere. Any other provider is reported under **Real-world sources**. Fixture throughput reflects local disk and CPU speed, not network retrieval.

The **Verified Engineering Metrics** section and the resume bullet templates use only real-world discovery runs, `production` evaluations and the published catalog. Until those exist, they show bracketed placeholders such as `[N real narrations: not yet measured]`.

### Verify the numbers yourself

Every count can be checked with plain SQL. Use `sqlite3 research/staging.sqlite3` or Python's `sqlite3` module.

```sql
SELECT COUNT(*), COUNT(DISTINCT narration_id) FROM discovery_events;    -- examined, unique
SELECT outcome, COUNT(*) FROM discovery_events GROUP BY outcome;         -- extraction outcomes
SELECT status, COUNT(*) FROM candidates GROUP BY status;                 -- review state
SELECT action, COUNT(*) FROM history GROUP BY action;                    -- decisions
```

For an evaluation, `evaluate` prints the IDs of every false positive, false negative and excerpt mismatch. Open those narrations and confirm each classification by hand.

## Run from the `ijabah` directory

```powershell
python -m venv research/.venv
research/.venv/Scripts/python.exe -m pip install -r research/requirements.txt
research/.venv/Scripts/python.exe research/manage.py import research/pilot.json
research/.venv/Scripts/python.exe research/manage.py list
research/.venv/Scripts/python.exe research/manage.py show hadith-muslim-2721a
research/.venv/Scripts/python.exe research/manage.py dashboard
research/.venv/Scripts/python.exe -m unittest discover -s research -v
```

On macOS or Linux, use `research/.venv/bin/python` in place of the Windows interpreter path. On terminals that require it for Arabic display, enable Python UTF-8 mode with `-X utf8` before the script name.

Importing the same file twice should show five added on the first run and five unchanged on the second. Use the dashboard to view each record and record a decision. To revise a candidate, request correction, edit a copy of the record, then run `python research/manage.py import corrected.json --correction`. The corrected version requires a new approval. An approval includes a reviewer name, a note and confirmation that the source, excerpt, context, grade and reuse rights were checked.

After real approval, run `python research/manage.py publish` using the environment above. Run the normal frontend dev or build command. Confirm an approved entry appears in Discover, matches both assigned categories, links to its original hadith and can be saved and scheduled. A published build contains the exported entries, so rebuild and redeploy after adding or withdrawing approval. The tests exercise all five through an isolated export using fixture decisions. The supplied catalog starts empty and the real review queue remains pending.

## WSL / Linux command reference

The virtual environment in `research/.venv` was created under WSL. Run these from the `ijabah` directory inside WSL (`cd "/mnt/c/Users/<you>/OneDrive/Documents/ChatGPT/One Dua Away/ijabah"`).

```bash
PY="research/.venv/bin/python -X utf8"
M="$PY research/manage.py"

# 1. Test everything offline (mocked APIs, no charges)
$PY -m unittest discover -s research -v

# Credentials for this shell session only (never commit them)
export SUNNAH_API_KEY='…'          # from your Sunnah.com access request
export ANTHROPIC_API_KEY='…'       # only for --extractor claude

# 2. Small live batch, free rule-based extraction
$M discover --source sunnah-api --collection bukhari --preview
$M discover --source sunnah-api --collection bukhari --limit 5

# 3. Live batch with Claude (paid): preview first, then approve the charges
$M discover --source sunnah-api --collection muslim --extractor claude --preview
$M discover --source sunnah-api --collection muslim --extractor claude --approve-claude-charges

# 4. View newly discovered candidates
$M list --discovered --status pending
$M show hadith-muslim-2722

# 5. Human review
$M dashboard

# 6. Metrics report
$M metrics
$M metrics --format markdown --output research/metrics-report.md

# 7. Publish only verified, approved records
$M publish
```

Discovery, review and metrics tables share `research/staging.sqlite3` by default. Use `--db PATH` (before the subcommand) to practise on a separate database.
