"""Persistent, evidence-based metrics for the du'a research pipeline.

The report keeps two kinds of numbers apart:

* Activity metrics are cumulative. They come from rows appended to
  discovery_runs, discovery_events and publication_events, and never go down.
  Running the same batch twice doubles "narrations examined" but not
  "unique references processed".
* State metrics describe the database as it is right now: how many candidates
  have each status, which ones the publisher would export, and so on.

Recording only adds tables. The existing candidates and history tables, the
review rules and the publisher are unchanged. Collecting a report opens the
database read-only, so it can never change the queue or the catalog.
"""
from collections import defaultdict, deque
from contextlib import closing
from datetime import datetime, timezone
import json
import platform
import sqlite3
from time import perf_counter
from uuid import uuid4

from pydantic import ValidationError

from publisher import ELIGIBLE_FOR_PUBLICATION
from records import SourceRecord, possible_variants
from staging import QUEUE_RECORD, transaction

SCHEMA_VERSION = 1
# Providers that read checked-in development data. Everything else is treated
# as a real source, so a future live provider is counted as real-world data.
FIXTURE_PROVIDERS = frozenset({"local-fixture"})
REVIEW_ACTIONS = ("approve", "reject", "request-correction")
ORIGINS = ("fixture", "real")

SCHEMA = (
    """CREATE TABLE IF NOT EXISTS discovery_runs (
        run_id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        data_origin TEXT NOT NULL CHECK(data_origin IN ('fixture','real')),
        batch_offset INTEGER NOT NULL,
        batch_limit INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        duration_seconds REAL,
        status TEXT NOT NULL CHECK(status IN ('running','completed','failed','interrupted')),
        failure TEXT
    )""",
    """CREATE TABLE IF NOT EXISTS discovery_events (
        id INTEGER PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES discovery_runs(run_id),
        position INTEGER NOT NULL,
        source_key TEXT NOT NULL,
        narration_id TEXT,
        outcome TEXT NOT NULL
            CHECK(outcome IN ('extracted','unrelated','retrieve_error','extract_error')),
        extraction_method TEXT,
        staged INTEGER NOT NULL DEFAULT 0,
        repeated INTEGER NOT NULL DEFAULT 0,
        source_changed INTEGER NOT NULL DEFAULT 0,
        duplicate_warning INTEGER NOT NULL DEFAULT 0,
        excerpt_flagged INTEGER NOT NULL DEFAULT 0,
        processing_seconds REAL NOT NULL,
        occurred_at TEXT NOT NULL,
        UNIQUE(run_id, position)
    )""",
    """CREATE TABLE IF NOT EXISTS publication_events (
        id INTEGER PRIMARY KEY,
        occurred_at TEXT NOT NULL,
        exported INTEGER NOT NULL,
        destination TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS discovery_cursors (
        provider TEXT NOT NULL,
        collection TEXT NOT NULL,
        position INTEGER NOT NULL CHECK(position >= 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (provider, collection)
    )""",
    """CREATE TABLE IF NOT EXISTS api_calls (
        id INTEGER PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES discovery_runs(run_id),
        api TEXT NOT NULL,
        narration_id TEXT,
        model_requested TEXT,
        model_served TEXT,
        request_id TEXT,
        outcome TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL,
        pricing_source TEXT,
        occurred_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS evaluation_runs (
        id INTEGER PRIMARY KEY,
        evaluated_at TEXT NOT NULL,
        dataset_name TEXT NOT NULL,
        dataset_kind TEXT NOT NULL CHECK(dataset_kind IN ('fixture','production')),
        dataset_sha256 TEXT NOT NULL,
        extraction_method TEXT NOT NULL,
        item_count INTEGER NOT NULL,
        results TEXT NOT NULL
    )""",
)

DEFINITIONS = {
    "discovery_runs": "Non-dry-run discovery batches started. Dry runs are never recorded.",
    "runs_unfinished": "Runs whose start was recorded but whose end never was: still running, or the process was killed.",
    "runs_interrupted": "Runs stopped by an unexpected exception (for example Ctrl+C). Work examined before the stop is still counted; nothing from the run was staged.",
    "runs_failed": "Runs where the provider could not list narrations, so nothing was examined.",
    "narrations_examined": "One per narration the batch tried to retrieve, across all runs. Re-examining the same narration counts again.",
    "narrations_retrieved": "Examined narrations that were retrieved and passed source validation (examined minus retrieval failures).",
    "source_requests": "HTTP requests made to the narration source (Sunnah.com API). Zero for local files.",
    "claude_requests": "Requests sent to the Claude API, including ones that failed. Each may be billed.",
    "claude_tokens": "Input and output tokens as reported by the API in each response's usage field. Output includes thinking tokens.",
    "claude_estimated_cost_usd": "Sum over priced requests of tokens x the per-million-token price for the model that served the request. Requests with no known price are counted separately, never guessed.",
    "unique_references_processed": "Distinct hadith IDs successfully retrieved across all runs. Repeated runs do not increase it.",
    "candidates_extracted": "Retrieved narrations for which the extractor proposed a supplication, across all runs (includes repeats).",
    "unique_candidates_extracted": "Distinct hadith IDs for which the extractor proposed a supplication.",
    "candidates_staged": "Proposals newly inserted into the review queue. Never more than one per hadith ID.",
    "unrelated": "Retrieved narrations the extractor classified as containing no supplication.",
    "repeated_references": "Proposals skipped because that hadith ID was already in the queue (or earlier in the same batch).",
    "source_changes": "Repeated references whose retrieved Arabic differed from the queued copy. The queued copy is kept.",
    "retrieval_failures": "Narrations that could not be retrieved or failed source validation.",
    "extraction_failures": "Narrations whose extractor output failed validation or altered the source fields.",
    "excerpt_validation_flags": "Staged proposals whose excerpt did not occur exactly once in the source, so they were queued as needs_review.",
    "duplicate_warnings_at_discovery": "Staged proposals that matched existing wording at the moment they were staged.",
    "avg_processing_seconds": "Mean time per examined narration from the start of retrieval to the end of extraction, including retry and rate-limit waits.",
    "narrations_per_minute": "Narrations examined in runs that finished (completed, failed or interrupted) divided by those runs' total wall-clock minutes.",
    "candidates_by_status": "Rows in the candidates table right now, grouped by status. Includes manually imported records, so it is not a count of narrations examined.",
    "review_decisions_total": "History entries with a human action (approve, reject, request-correction). Automatic 'discovered' entries are excluded.",
    "approval_rate": "Candidates now approved / candidates now approved or rejected. Not measurable until at least one is approved or rejected.",
    "correction_rate": "Candidates that ever received request-correction / candidates that received any human decision.",
    "candidates_with_duplicate_warnings": "Candidates whose exact excerpt matches or closely resembles another candidate's, using the same rule the reviewer sees.",
    "eligible_for_publication": "Approved candidates whose latest history entry is an approval of the exact stored payload and which revalidate cleanly: what publish would export now.",
    "excluded_unresolved_review": "Candidates the publisher would skip because review is not finished: pending, needs_review, or approved without a matching latest approval.",
    "last_export_count": "Entries written by the most recent recorded publish command.",
    "catalog_entries": "Entries currently in the catalog file, read without modifying it.",
    "precision": "True positives / (true positives + false positives) on a labeled dataset: of narrations the extractor flagged, the share that truly contain a supplication.",
    "recall": "True positives / (true positives + false negatives): of narrations that truly contain a supplication, the share the extractor flagged.",
    "f1": "Harmonic mean of precision and recall: 2PR / (P + R).",
    "excerpt_exact_accuracy": "Among true positives with labeled excerpts, the share whose proposed excerpt equals an acceptable excerpt character for character (ignoring leading and trailing whitespace).",
    "excerpt_normalized_accuracy": "As above, but comparing Arabic letters only (diacritics and punctuation ignored). A lenient secondary measure; display uses the exact text.",
    "category_precision": "Micro-averaged over true positives with labeled categories: correct predicted topics / all predicted topics.",
    "category_recall": "Micro-averaged: correct predicted topics / all labeled topics.",
}


def utc_now():
    return datetime.now(timezone.utc).isoformat()


# Columns added after the first release. ensure_schema adds them to older
# databases with ALTER TABLE, which keeps every existing row.
ADDED_COLUMNS = {
    "discovery_runs": [("source_requests", "INTEGER NOT NULL DEFAULT 0"),
                       ("collection", "TEXT")],
}


def ensure_schema(db):
    for statement in SCHEMA:
        db.execute(statement)
    for table, columns in ADDED_COLUMNS.items():
        present = {row[1] for row in db.execute(f"PRAGMA table_info({table})")}
        for name, definition in columns:
            if name not in present:
                db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")


def read_cursor(path, provider, collection):
    """Position where the next batch for this source should start (read-only)."""
    if not path.is_file():
        return 0
    with closing(open_read_only(path)) as db:
        if "discovery_cursors" not in tables(db):
            return 0
        row = db.execute("SELECT position FROM discovery_cursors WHERE provider = ? AND collection = ?",
                         (provider, collection)).fetchone()
        return row["position"] if row else 0


def source_requests_today(path, provider, now=None):
    """Requests this provider made since 00:00 UTC, for enforcing a daily quota."""
    if not path.is_file():
        return 0
    day = (now or datetime.now(timezone.utc)).date().isoformat()
    with closing(open_read_only(path)) as db:
        present = tables(db)
        if "discovery_runs" not in present:
            return 0
        columns = {row[1] for row in db.execute("PRAGMA table_info(discovery_runs)")}
        if "source_requests" not in columns:
            return 0
        return db.execute("""SELECT COALESCE(SUM(source_requests), 0) FROM discovery_runs
                             WHERE provider = ? AND substr(started_at, 1, 10) = ?""",
                          (provider, day)).fetchone()[0]


def data_origin(provider):
    return "fixture" if provider in FIXTURE_PROVIDERS else "real"


def ratio(numerator, denominator):
    """None means 'not measurable' and is shown as such, never as 0%."""
    return None if not denominator else numerator / denominator


class DiscoveryRecorder:
    """Collects one event per examined narration and writes them durably.

    run_batch calls start(), then narration() for each key it examines, then
    either finish() inside the same transaction that stages candidates, or
    abort() if something unexpected stops the batch.
    """

    def __init__(self, clock=perf_counter, now=utc_now, *, collection=None, cursor=False,
                 source_requests=lambda: 0):
        """collection: recorded with the run. cursor: advance the resumable position
        for (provider, collection) when the run finishes. source_requests: a
        callable returning how many requests the provider made."""
        self.clock = clock
        self.now = now
        self.collection = collection
        self.cursor = cursor
        self.source_requests = source_requests
        self.run_id = None
        self.events = []
        self.calls = []

    def start(self, path, provider, offset, limit):
        self.run_id = uuid4().hex
        self.provider = provider
        self.offset = offset
        self.events = []
        self.calls = []
        self.started = self.clock()
        with transaction(path) as db:
            ensure_schema(db)
            db.execute(
                """INSERT INTO discovery_runs (run_id, provider, data_origin, batch_offset,
                   batch_limit, started_at, status, collection) VALUES (?, ?, ?, ?, ?, ?, 'running', ?)""",
                (self.run_id, provider, data_origin(provider), offset, limit, self.now(), self.collection),
            )

    def api_call(self, call):
        """Record one paid API request (used by the Claude extractor)."""
        self.calls.append(dict(call, occurred_at=self.now()))

    def narration(self, key, narration_id, outcome, seconds, method=None):
        self.events.append({
            "position": len(self.events), "source_key": str(key), "narration_id": narration_id,
            "outcome": outcome, "extraction_method": method, "staged": 0, "repeated": 0,
            "source_changed": 0, "duplicate_warning": 0, "excerpt_flagged": 0,
            "processing_seconds": seconds, "occurred_at": self.now(),
        })

    def finish(self, db, report):
        """Call inside the staging transaction so events and candidates commit together."""
        discover_errors = [error["reason"] for error in report["errors"] if error["step"] == "discover"]
        self._resolve(report)
        self._write(db, "failed" if discover_errors else "completed",
                    discover_errors[0] if discover_errors else None)
        if self.cursor and not discover_errors:
            self._advance_cursor(db)

    def _advance_cursor(self, db):
        # Move past every narration that was handled. A retrieval failure at the
        # end of the batch is left in front of the cursor, so the next run retries
        # it; an interrupted run (abort) never moves the cursor at all.
        handled = [int(event["source_key"]) for event in self.events
                   if event["outcome"] != "retrieve_error"]
        if not handled:
            return
        position = max(handled) + 1
        db.execute("""INSERT INTO discovery_cursors (provider, collection, position, updated_at)
                      VALUES (?, ?, ?, ?)
                      ON CONFLICT(provider, collection) DO UPDATE
                      SET position = MAX(position, excluded.position), updated_at = excluded.updated_at""",
                   (self.provider, self.collection or "", position, self.now()))

    def abort(self, path, error):
        """Record an interrupted run. Its staging transaction, if any, rolled back."""
        for event in self.events:
            event.update(staged=0, repeated=0, source_changed=0, duplicate_warning=0, excerpt_flagged=0)
        with transaction(path) as db:
            self._write(db, "interrupted", type(error).__name__)

    def _resolve(self, report):
        # compare_and_stage appends to report["candidates"] or report["repeated"]
        # in the order it sees proposals. A hadith ID is staged at most once
        # (its first occurrence); every other occurrence is a repeat.
        staged = {item["id"]: item for item in report["candidates"]}
        repeats = defaultdict(deque)
        for item in report["repeated"]:
            repeats[item["id"]].append(item["source_changed"])
        for event in self.events:
            if event["outcome"] != "extracted":
                continue
            item = staged.pop(event["narration_id"], None)
            if item is not None:
                event.update(staged=1, duplicate_warning=int(bool(item["possible_duplicates"])),
                             excerpt_flagged=int(item["status"] == "needs_review"))
            else:
                changes = repeats[event["narration_id"]]
                event.update(repeated=1, source_changed=int(changes.popleft() if changes else False))

    def _write(self, db, status, failure):
        ensure_schema(db)
        db.execute(
            """UPDATE discovery_runs SET status = ?, finished_at = ?, duration_seconds = ?,
               failure = ?, source_requests = ? WHERE run_id = ?""",
            (status, self.now(), max(0.0, self.clock() - self.started), failure,
             int(self.source_requests()), self.run_id),
        )
        db.executemany(
            """INSERT INTO api_calls (run_id, api, narration_id, model_requested, model_served,
               request_id, outcome, input_tokens, output_tokens, cache_creation_input_tokens,
               cache_read_input_tokens, cost_usd, pricing_source, occurred_at)
               VALUES (:run_id, 'anthropic', :narration_id, :model_requested, :model_served,
               :request_id, :outcome, :input_tokens, :output_tokens, :cache_creation_input_tokens,
               :cache_read_input_tokens, :cost_usd, :pricing_source, :occurred_at)""",
            [dict(call, run_id=self.run_id) for call in self.calls],
        )
        db.executemany(
            """INSERT INTO discovery_events (run_id, position, source_key, narration_id, outcome,
               extraction_method, staged, repeated, source_changed, duplicate_warning,
               excerpt_flagged, processing_seconds, occurred_at)
               VALUES (:run_id, :position, :source_key, :narration_id, :outcome,
               :extraction_method, :staged, :repeated, :source_changed, :duplicate_warning,
               :excerpt_flagged, :processing_seconds, :occurred_at)""",
            [dict(event, run_id=self.run_id) for event in self.events],
        )


def record_publication(db, exported, destination):
    ensure_schema(db)
    db.execute("INSERT INTO publication_events (occurred_at, exported, destination) VALUES (?, ?, ?)",
               (utc_now(), exported, destination.name))


# ---------------------------------------------------------------- collection


def open_read_only(path):
    if not path.is_file():
        raise ValueError(f"No research database named {path.name}. Run import or discover first.")
    db = sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    return db


def tables(db):
    return {row["name"] for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def discovery_metrics(db, present):
    empty = {
        "runs_total": 0, "runs_completed": 0, "runs_failed": 0, "runs_interrupted": 0,
        "runs_unfinished": 0, "source_requests": 0, "narrations_examined": 0,
        "narrations_retrieved": 0, "unique_references_processed": 0,
        "candidates_extracted": 0, "unique_candidates_extracted": 0, "candidates_staged": 0,
        "unrelated": 0, "repeated_references": 0, "source_changes": 0, "retrieval_failures": 0,
        "extraction_failures": 0, "excerpt_validation_flags": 0,
        "duplicate_warnings_at_discovery": 0, "avg_processing_seconds": None,
        "measured_run_seconds": 0.0, "narrations_per_minute": None, "providers": [],
        "first_run_at": None, "last_run_at": None,
    }
    result = {origin: dict(empty, providers=[]) for origin in ORIGINS}
    if "discovery_runs" not in present:
        return result
    for row in db.execute("""SELECT data_origin, status, COUNT(*) AS runs FROM discovery_runs
                             GROUP BY data_origin, status"""):
        metrics = result[row["data_origin"]]
        metrics["runs_total"] += row["runs"]
        key = "runs_unfinished" if row["status"] == "running" else f"runs_{row['status']}"
        metrics[key] += row["runs"]
    for row in db.execute("""SELECT data_origin, GROUP_CONCAT(DISTINCT provider) AS providers,
                             MIN(started_at) AS first, MAX(started_at) AS last
                             FROM discovery_runs GROUP BY data_origin"""):
        result[row["data_origin"]].update(providers=sorted(row["providers"].split(",")),
                                          first_run_at=row["first"], last_run_at=row["last"])
    for row in db.execute("""
        SELECT r.data_origin AS origin,
               COUNT(*) AS examined,
               COUNT(DISTINCT e.narration_id) AS unique_refs,
               SUM(e.outcome = 'extracted') AS extracted,
               COUNT(DISTINCT CASE WHEN e.outcome = 'extracted' THEN e.narration_id END) AS unique_extracted,
               SUM(e.staged) AS staged, SUM(e.outcome = 'unrelated') AS unrelated,
               SUM(e.repeated) AS repeated, SUM(e.source_changed) AS changed,
               SUM(e.outcome = 'retrieve_error') AS retrieve_errors,
               SUM(e.outcome = 'extract_error') AS extract_errors,
               SUM(e.excerpt_flagged) AS flagged, SUM(e.duplicate_warning) AS duplicates,
               AVG(e.processing_seconds) AS average
        FROM discovery_events e JOIN discovery_runs r ON r.run_id = e.run_id
        GROUP BY r.data_origin"""):
        result[row["origin"]].update(
            narrations_examined=row["examined"],
            narrations_retrieved=row["examined"] - row["retrieve_errors"],
            unique_references_processed=row["unique_refs"],
            candidates_extracted=row["extracted"], unique_candidates_extracted=row["unique_extracted"],
            candidates_staged=row["staged"], unrelated=row["unrelated"],
            repeated_references=row["repeated"], source_changes=row["changed"],
            retrieval_failures=row["retrieve_errors"], extraction_failures=row["extract_errors"],
            excerpt_validation_flags=row["flagged"], duplicate_warnings_at_discovery=row["duplicates"],
            avg_processing_seconds=row["average"],
        )
    for row in db.execute("""
        SELECT r.data_origin AS origin, SUM(r.duration_seconds) AS seconds,
               SUM((SELECT COUNT(*) FROM discovery_events e WHERE e.run_id = r.run_id)) AS examined
        FROM discovery_runs r WHERE r.duration_seconds IS NOT NULL GROUP BY r.data_origin"""):
        seconds = row["seconds"] or 0.0
        result[row["origin"]].update(measured_run_seconds=seconds,
                                     narrations_per_minute=ratio(row["examined"] or 0, seconds / 60))
    if "source_requests" in {row[1] for row in db.execute("PRAGMA table_info(discovery_runs)")}:
        for row in db.execute("""SELECT data_origin, SUM(source_requests) AS n FROM discovery_runs
                                 GROUP BY data_origin"""):
            result[row["data_origin"]]["source_requests"] = row["n"] or 0
    return result


def api_metrics(db, present):
    """Paid Claude API usage, split by whether the run read fixture or real data."""
    empty = {"requests": 0, "outcomes": {}, "input_tokens": 0, "output_tokens": 0,
             "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0,
             "estimated_cost_usd": None, "unpriced_requests": 0, "models": [], "pricing_sources": []}
    result = {origin: dict(empty, outcomes={}, models=[], pricing_sources=[]) for origin in ORIGINS}
    if "api_calls" not in present:
        return result
    for row in db.execute("""
        SELECT r.data_origin AS origin, COUNT(*) AS requests,
               SUM(a.input_tokens) AS input, SUM(a.output_tokens) AS output,
               SUM(a.cache_creation_input_tokens) AS cache_write,
               SUM(a.cache_read_input_tokens) AS cache_read,
               SUM(a.cost_usd) AS cost,
               SUM(a.cost_usd IS NULL AND a.outcome != 'api_error') AS unpriced,
               GROUP_CONCAT(DISTINCT a.model_served) AS models,
               GROUP_CONCAT(DISTINCT a.pricing_source) AS sources
        FROM api_calls a JOIN discovery_runs r ON r.run_id = a.run_id
        GROUP BY r.data_origin"""):
        result[row["origin"]].update(
            requests=row["requests"], input_tokens=row["input"], output_tokens=row["output"],
            cache_creation_input_tokens=row["cache_write"], cache_read_input_tokens=row["cache_read"],
            estimated_cost_usd=row["cost"], unpriced_requests=row["unpriced"],
            models=sorted((row["models"] or "").split(",")) if row["models"] else [],
            pricing_sources=sorted((row["sources"] or "").split(",")) if row["sources"] else [],
        )
    for row in db.execute("""SELECT r.data_origin AS origin, a.outcome, COUNT(*) AS n
                             FROM api_calls a JOIN discovery_runs r ON r.run_id = a.run_id
                             GROUP BY r.data_origin, a.outcome"""):
        result[row["origin"]]["outcomes"][row["outcome"]] = row["n"]
    return result


def review_metrics(db):
    statuses = {"pending": 0, "needs_review": 0, "approved": 0, "rejected": 0}
    records, unparseable, discovered = [], 0, 0
    for row in db.execute("SELECT payload, status FROM candidates ORDER BY id"):
        statuses[row["status"]] += 1
        try:
            record = QUEUE_RECORD.validate_json(row["payload"])
        except ValidationError:
            unparseable += 1
            continue
        records.append(record)
        discovered += not isinstance(record, SourceRecord)
    decisions = {action: 0 for action in REVIEW_ACTIONS}
    marks = ",".join("?" * len(REVIEW_ACTIONS))
    for row in db.execute(f"SELECT action, COUNT(*) AS n FROM history WHERE action IN ({marks}) GROUP BY action",
                          REVIEW_ACTIONS):
        decisions[row["action"]] = row["n"]
    decided = db.execute(f"SELECT COUNT(DISTINCT candidate_id) FROM history WHERE action IN ({marks})",
                         REVIEW_ACTIONS).fetchone()[0]
    corrected = db.execute("""SELECT COUNT(DISTINCT candidate_id) FROM history
                              WHERE action = 'request-correction'""").fetchone()[0]
    with_duplicates = sum(1 for record in records if possible_variants(record, records))
    return {
        "candidates_total": sum(statuses.values()),
        "candidates_by_status": statuses,
        "discovery_candidates": discovered,
        "imported_source_records": len(records) - discovered,
        "unparseable_records": unparseable,
        "review_decisions_total": sum(decisions.values()),
        "decisions_by_action": decisions,
        "candidates_with_decisions": decided,
        "approval_rate": ratio(statuses["approved"], statuses["approved"] + statuses["rejected"]),
        "correction_rate": ratio(corrected, decided),
        "candidates_with_duplicate_warnings": with_duplicates,
    }


def catalog_entries(catalog):
    """Count entries in the generated catalog without writing to it."""
    try:
        text = catalog.read_text(encoding="utf-8")
        return len(json.loads(text.split("Dua[] = ", 1)[1].strip().removesuffix(";")))
    except (OSError, IndexError, ValueError):
        return None


def publication_metrics(db, present, review, catalog):
    eligible = blocked = 0
    rows = db.execute(ELIGIBLE_FOR_PUBLICATION).fetchall()
    for row in rows:
        try:
            record = SourceRecord.model_validate_json(row["payload"])
        except ValidationError:
            blocked += 1
            continue
        if record.uncertainties:
            blocked += 1
        else:
            eligible += 1
    statuses = review["candidates_by_status"]
    stale = statuses["approved"] - len(rows)
    result = {
        "eligible_for_publication": eligible,
        "approved_status_total": statuses["approved"],
        "approved_without_matching_approval": stale,
        "approved_with_invalid_payload": blocked,
        "excluded_unresolved_review": statuses["pending"] + statuses["needs_review"] + stale + blocked,
        "excluded_rejected": statuses["rejected"],
        "publish_runs": 0, "last_published_at": None, "last_export_count": None,
        "catalog_file": catalog.name, "catalog_entries": catalog_entries(catalog),
    }
    if "publication_events" in present:
        result["publish_runs"] = db.execute("SELECT COUNT(*) FROM publication_events").fetchone()[0]
        last = db.execute("SELECT occurred_at, exported FROM publication_events ORDER BY id DESC LIMIT 1").fetchone()
        if last:
            result.update(last_published_at=last["occurred_at"], last_export_count=last["exported"])
    return result


def evaluation_metrics(db, present):
    latest = {"fixture": None, "production": None}
    if "evaluation_runs" not in present:
        return latest
    for kind in latest:
        row = db.execute("""SELECT * FROM evaluation_runs WHERE dataset_kind = ?
                            ORDER BY id DESC LIMIT 1""", (kind,)).fetchone()
        if row:
            latest[kind] = {
                "evaluated_at": row["evaluated_at"], "dataset_name": row["dataset_name"],
                "dataset_sha256": row["dataset_sha256"], "extraction_method": row["extraction_method"],
                "item_count": row["item_count"], **json.loads(row["results"]),
            }
    return latest


def activity_period(db, present):
    queries =["SELECT occurred_at AS t FROM history"]
    if "discovery_runs" in present:
        queries.append("SELECT started_at FROM discovery_runs")
        queries.append("SELECT finished_at FROM discovery_runs WHERE finished_at IS NOT NULL")
    if "publication_events" in present:
        queries.append("SELECT occurred_at FROM publication_events")
    if "evaluation_runs" in present:
        queries.append("SELECT evaluated_at FROM evaluation_runs")
    stamps = []
    for (value,) in db.execute(" UNION ALL ".join(queries)):
        try:
            stamps.append(datetime.fromisoformat(value))
        except (TypeError, ValueError):
            continue
    if not stamps:
        return {"start": None, "end": None}
    return {"start": min(stamps).isoformat(), "end": max(stamps).isoformat()}


def limitations(discovery, review, evaluation, api=None):
    notes = []
    api = api or {}
    claude_requests = sum(api.get(origin, {}).get("requests", 0) for origin in ORIGINS)
    if claude_requests:
        notes.append("Claude proposals are AI-generated and unverified until a reviewer checks them; "
                     "a staged Claude candidate is not evidence of a correct extraction.")
        unpriced = sum(api[origin]["unpriced_requests"] for origin in ORIGINS)
        notes.append("Claude costs are estimates from the token counts the API reported and the listed "
                     "or configured prices; your Anthropic invoice is authoritative."
                     + (f" {unpriced} request(s) had no known price and are excluded." if unpriced else ""))
    real, fixture = discovery["real"], discovery["fixture"]
    if not real["runs_total"]:
        notes.append("No real-world discovery runs are recorded. Every discovery number comes from "
                     "the local development fixture and says nothing about performance on live sources.")
    if fixture["runs_total"]:
        notes.append("Fixture throughput measures local file reads and CPU only. It excludes network "
                     "latency and rate limits, so it overstates real-world speed.")
    if evaluation["production"] is None:
        notes.append("Extraction accuracy on real-world data is not measured. Label a sample of real "
                     "narrations and run `evaluate` with a production dataset.")
    elif evaluation["production"]["item_count"] < 30:
        notes.append("The production evaluation set has fewer than 30 narrations; treat its "
                     "percentages as rough estimates.")
    if evaluation["fixture"] is not None:
        notes.append("The fixture evaluation reuses narrations the extractor was developed against. "
                     "It checks that scoring works; it is not an independent accuracy estimate.")
    unfinished = sum(discovery[origin]["runs_unfinished"] for origin in ORIGINS)
    if unfinished:
        notes.append(f"{unfinished} discovery run(s) never recorded an end. They were killed or are "
                     "still running; their narrations are not counted.")
    if review["imported_source_records"]:
        notes.append("Manually imported records appear in review and publication totals but not in "
                     "discovery totals, because no discovery run examined them.")
    if review["approval_rate"] is None:
        notes.append("Approval rate is not measurable until a candidate is approved or rejected.")
    notes.append("Discovery events are recorded from the moment this metrics system was added; "
                 "earlier runs were never stored and cannot be reconstructed.")
    return notes


def collect(path, catalog, now=utc_now):
    """Build the full report from the database (read-only) and the catalog file."""
    with closing(open_read_only(path)) as db:
        present = tables(db)
        if "candidates" not in present:
            raise ValueError(f"{path.name} is not a research staging database.")
        discovery = discovery_metrics(db, present)
        api = api_metrics(db, present)
        review = review_metrics(db)
        publication = publication_metrics(db, present, review, catalog)
        evaluation = evaluation_metrics(db, present)
        period = activity_period(db, present)
    origins = [origin for origin in ORIGINS if discovery[origin]["runs_total"]]
    return {
        "report": {
            "title": "Ijabah research pipeline metrics",
            "schema_version": SCHEMA_VERSION,
            "generated_at": now(),
            "period": period,
        },
        "environment": {
            "database": path.name,
            "catalog": catalog.name,
            "discovery_data_origins": origins,
            "python": platform.python_version(),
            "platform": platform.system(),
        },
        "discovery": discovery,
        "claude_api": api,
        "review": review,
        "publication": publication,
        "evaluation": evaluation,
        "definitions": DEFINITIONS,
        "limitations": limitations(discovery, review, evaluation, api),
    }
