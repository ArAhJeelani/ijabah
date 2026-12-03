"""Local terminal dashboard. The OS account and directory ACLs control access."""
import argparse
import json
import logging
from pathlib import Path
import sqlite3
import sys

from math import ceil
import os

from claude_extractor import DEFAULT_EFFORT, DEFAULT_MODEL, ClaudeExtractor, ClaudeUnavailable, preview
from discovery import FixtureProvider, run_batch
from evaluation import evaluate, load_dataset, record_evaluation
from metrics import DiscoveryRecorder, collect, read_cursor, record_publication, source_requests_today
from publisher import publish
from records import DiscoveryCandidate
from reports import RENDERERS
from sources import LIVE_BATCH_MAX, PAGE_SIZE, SUNNAH_COLLECTIONS, DatasetProvider, SunnahApiProvider
from staging import details, import_file, queue, review, transaction

HERE = Path(__file__).resolve().parent
EXPORT = HERE.parent / "src" / "data" / "approvedDuas.ts"
PROTECTED_SUFFIXES = {".sqlite3", ".ts", ".tsx", ".py", ".json"}


def write_report(text, destination, protected):
    """Write a report file, refusing paths that would overwrite pipeline data or code."""
    target = destination.resolve()
    report_json = target.name.endswith((".report.json", ".metrics.json"))
    risky_type = target.suffix.lower() in PROTECTED_SUFFIXES and not report_json
    if target in {path.resolve() for path in protected} or risky_type:
        raise ValueError("Write reports to a .md, .txt, *.report.json or *.metrics.json file "
                         "outside the database and catalog.")
    target.write_text(text, encoding="utf-8", newline="\n")


def display(value):
    print(json.dumps(value, ensure_ascii=False, indent=2))


def dashboard(path):
    while True:
        with transaction(path) as db:
            records = queue(db)
            for number, (record, status) in enumerate(records, 1):
                print(f"{number}. [{status}] {record.id} · {record.title!r}")
        selection = input("Candidate number, or Enter (or q) to quit: ").strip()
        if selection.lower() in {"", "q", "quit", "exit"}:
            return
        if not selection.isdecimal() or len(selection) > 8 or not 1 <= int(selection) <= len(records):
            print("Select a listed candidate.")
            continue
        candidate_id = records[int(selection) - 1][0].id
        with transaction(path) as db:
            reviewed = details(db, candidate_id)
            display(reviewed)
        action = input("approve / reject / request-correction / Enter to go back: ").strip()
        if action not in {"approve", "reject", "request-correction"}:
            if action:
                print(f"'{action}' is not an option. Type approve, reject or request-correction. Nothing was saved.")
            continue
        if action == "approve" and reviewed["record_type"] == "unverified_discovery":
            print("Import a manually verified source record as a correction before approval.")
            continue
        if action == "approve" and input(
            "Confirm you checked the source, excerpt, context, grading and reuse rights (type yes): "
        ) != "yes":
            continue
        reviewer = input("Reviewer name: ")
        note = input("Decision note: ")
        try:
            with transaction(path) as db:
                current = details(db, candidate_id)
                if current != reviewed:
                    raise ValueError("The candidate or its review context changed. Open it again.")
                review(db, candidate_id, action, reviewer, note)
        except ValueError as error:
            logging.error("%s", error)


def choose_source(args, *, need_key=True):
    """Return (provider, collection, resumable). Makes no network call."""
    if args.source == "fixture":
        if args.collection or args.dataset_file or args.dataset_name:
            raise ValueError("--collection and --dataset-* apply only to live sources.")
        return FixtureProvider(), None, False
    if not 1 <= args.limit <= LIVE_BATCH_MAX:
        raise ValueError(f"Live batches are limited to {LIVE_BATCH_MAX} narrations while the pipeline is new.")
    if args.source == "sunnah-api":
        if not args.collection:
            raise ValueError("Choose --collection bukhari or --collection muslim.")
        key = None if need_key else (os.environ.get("SUNNAH_API_KEY") or "preview-only")
        return SunnahApiProvider(args.collection, api_key=key), args.collection, True
    if not args.dataset_file or not args.dataset_name:
        raise ValueError("--source dataset needs --dataset-file and --dataset-name.")
    return DatasetProvider(args.dataset_file, args.dataset_name), "all", True


def discover_preview(args):
    provider, collection, resumable = choose_source(args, need_key=False)
    offset = args.offset if args.offset is not None else (
        read_cursor(args.db, provider.name, collection) if resumable else 0)
    live = args.source == "sunnah-api"
    claude = args.extractor == "claude"
    plan = {
        "preview": True,
        "this_preview_made_network_calls": False,
        "a_real_run_would": {
            "source": provider.name, "collection": collection, "start_position": offset,
            "examine_at_most": args.limit,
            "call_sunnah_api": live,
            "max_sunnah_requests": (ceil(args.limit / PAGE_SIZE) + 1) * 3 if live else 0,
            "call_claude_api": claude,
            "incur_charges": claude,
            "write_database": not args.dry_run,
        },
        "credentials": {
            "SUNNAH_API_KEY": bool(os.environ.get("SUNNAH_API_KEY", "").strip()) if live else "not needed",
            "ANTHROPIC_API_KEY": bool(os.environ.get("ANTHROPIC_API_KEY", "").strip()) if claude else "not needed",
        },
    }
    if claude:
        plan["claude"] = preview(args.claude_model, args.claude_effort, args.limit)
        plan["claude"]["approval_flag_given"] = args.approve_claude_charges
    display(plan)
    return 0


def discover_command(args):
    if args.extractor == "claude" and args.dry_run:
        raise ValueError("A dry run never calls paid APIs. Use --preview to see what a Claude run would do.")
    if args.preview:
        return discover_preview(args)
    if args.extractor == "claude" and not args.approve_claude_charges:
        raise ValueError("Claude extraction makes a paid API request per narration. Run with --preview "
                         "to see the model and worst-case cost, then add --approve-claude-charges.")
    provider, collection, resumable = choose_source(args)
    offset = args.offset if args.offset is not None else (
        read_cursor(args.db, provider.name, collection) if resumable else 0)
    daily = os.environ.get("SUNNAH_DAILY_REQUEST_LIMIT")
    if args.source == "sunnah-api" and daily:
        used, worst = source_requests_today(args.db, provider.name), (ceil(args.limit / PAGE_SIZE) + 1) * 3
        if used + worst > int(daily):
            raise ValueError(f"Today's Sunnah.com request budget ({daily}) could be exceeded "
                             f"({used} used). Try again tomorrow or raise SUNNAH_DAILY_REQUEST_LIMIT.")
    recorder = DiscoveryRecorder(collection=collection, cursor=resumable,
                                 source_requests=lambda: getattr(provider, "requests_made", 0))
    options = {}
    if args.extractor == "claude":
        options["extractor"] = ClaudeExtractor(model=args.claude_model, effort=args.claude_effort,
                                               on_call=recorder.api_call)
    progress = lambda message: print(message, file=sys.stderr)  # noqa: E731
    try:
        report = run_batch(args.db, provider, limit=args.limit, offset=offset, dry_run=args.dry_run,
                           metrics=recorder, progress=progress, **options)
    finally:
        summarize_claude(recorder.calls)
    if resumable and not args.dry_run:
        report["next_start_position"] = read_cursor(args.db, provider.name, collection)
    display(report)
    return int(bool(report["errors"]))


def summarize_claude(calls):
    if not calls:
        return
    cost = [call["cost_usd"] for call in calls if call["cost_usd"] is not None]
    print(f"Claude: {len(calls)} request(s), {sum(c['input_tokens'] for c in calls):,} input and "
          f"{sum(c['output_tokens'] for c in calls):,} output tokens, estimated "
          f"${sum(cost):.4f}" + ("" if len(cost) == len(calls) else " (some requests unpriced)") + ".",
          file=sys.stderr)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", type=Path, default=HERE / "staging.sqlite3")
    commands = parser.add_subparsers(dest="command", required=True)
    ingest = commands.add_parser("import")
    ingest.add_argument("file", type=Path)
    ingest.add_argument("--correction", action="store_true")
    show = commands.add_parser("show")
    show.add_argument("id")
    commands.add_parser("list")
    commands.add_parser("dashboard")
    commands.add_parser("publish")
    listing = commands.choices["list"]
    listing.add_argument("--status", choices=["pending", "needs_review", "approved", "rejected"])
    listing.add_argument("--discovered", action="store_true", help="Only unverified discovery candidates.")
    discover = commands.add_parser("discover", help="Find candidate supplications and stage them for review.")
    discover.add_argument("--source", choices=["fixture", "sunnah-api", "dataset"], default="fixture",
                          help="fixture: checked-in pilot (default, offline). sunnah-api: official API, "
                               "needs SUNNAH_API_KEY. dataset: a local file you are licensed to use.")
    discover.add_argument("--collection", choices=SUNNAH_COLLECTIONS, help="Collection for --source sunnah-api.")
    discover.add_argument("--dataset-file", type=Path, help="JSON file for --source dataset.")
    discover.add_argument("--dataset-name", help="Short label for --source dataset, e.g. sunnah-export-2026.")
    discover.add_argument("--limit", type=int, default=5, help=f"Maximum narrations to examine (default 5; "
                                                              f"live sources at most {LIVE_BATCH_MAX}).")
    discover.add_argument("--offset", type=int, help="Start position. Live sources resume from the saved "
                                                     "cursor when omitted; the fixture starts at 0.")
    discover.add_argument("--dry-run", action="store_true",
                          help="Retrieve and extract without writing the database. Not allowed with Claude.")
    discover.add_argument("--preview", action="store_true",
                          help="Show what a run would do, including any network calls and charges, "
                               "without making any network call or writing anything.")
    discover.add_argument("--extractor", choices=["rules", "claude"], default="rules",
                          help="rules: free keyword rules (default). claude: paid Claude API call per narration.")
    discover.add_argument("--claude-model", help=f"Claude model ID (default IJABAH_CLAUDE_MODEL or {DEFAULT_MODEL}).")
    discover.add_argument("--claude-effort", choices=["low", "medium", "high", "xhigh", "max"],
                          help=f"Claude effort (default IJABAH_CLAUDE_EFFORT or {DEFAULT_EFFORT}).")
    discover.add_argument("--approve-claude-charges", action="store_true",
                          help="Required with --extractor claude: confirms you accept paid API usage.")
    metrics = commands.add_parser("metrics", help="Report discovery, review, publication and accuracy metrics (read-only).")
    metrics.add_argument("--format", choices=sorted(RENDERERS), default="text")
    metrics.add_argument("--output", type=Path, help="Also write the report to this .md, .txt or *.report.json file.")
    metrics.add_argument("--catalog", type=Path, default=EXPORT, help="Catalog file to count (read-only).")
    assess = commands.add_parser("evaluate", help="Score the extractor against a manually labeled dataset.")
    assess.add_argument("--dataset", type=Path, required=True)
    assess.add_argument("--no-record", action="store_true", help="Print results without storing them.")
    args = parser.parse_args(argv)
    try:
        if args.command == "publish" and not args.db.is_file():
            raise ValueError("Import the source records before publishing.")
        if args.command == "discover":
            return discover_command(args)
        if args.command == "metrics":
            text = RENDERERS[args.format](collect(args.db, args.catalog))
            if args.output:
                write_report(text, args.output, (args.db, args.catalog, EXPORT))
                print(f"Wrote {args.format} report to {args.output.name}.", file=sys.stderr)
            sys.stdout.write(text)
            return 0
        if args.command == "evaluate":
            dataset, sha256 = load_dataset(args.dataset)
            results = evaluate(dataset)
            if not args.no_record:
                with transaction(args.db) as db:
                    record_evaluation(db, dataset, sha256, results)
            display({"dataset": dataset.name, "kind": dataset.kind, "sha256": sha256,
                     "recorded": not args.no_record, **results})
            return 0
        if args.command == "dashboard":
            dashboard(args.db)
        else:
            with transaction(args.db) as db:
                if args.command == "import":
                    display(import_file(db, args.file, correction=args.correction))
                elif args.command == "show":
                    display(details(db, args.id))
                elif args.command == "list":
                    display([{"id": record.id, "title": record.title,
                              "reference": record.reference, "status": status,
                              "record_type": "unverified_discovery" if discovered
                              else "reviewable_source_record",
                              **({"extraction_method": record.extraction_method,
                                  "retrieved_at": record.retrieved_at.isoformat()} if discovered else {})}
                             for record, status in queue(db)
                             for discovered in [isinstance(record, DiscoveryCandidate)]
                             if (not args.status or status == args.status)
                             and (not args.discovered or discovered)])
                elif args.command == "publish":
                    exported = publish(db, EXPORT)
                    record_publication(db, exported, EXPORT)
                    print(f"Exported {exported} approved entries.")
    except (ValueError, OSError, EOFError, sqlite3.Error, ClaudeUnavailable) as error:
        logging.error("%s", error)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
