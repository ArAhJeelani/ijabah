"""Local terminal dashboard. The OS account and directory ACLs control access."""
import argparse
import json
import logging
from pathlib import Path
import sqlite3
import sys

from discovery import FixtureProvider, run_batch
from evaluation import evaluate, load_dataset, record_evaluation
from metrics import DiscoveryRecorder, collect, record_publication
from publisher import publish
from reports import RENDERERS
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
        selection = input("Candidate number, or Enter to quit: ").strip()
        if not selection:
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
    discover = commands.add_parser("discover", help="Run an offline discovery batch using local fixtures.")
    discover.add_argument("--limit", type=int, default=5, help="Maximum narrations to examine (default: 5).")
    discover.add_argument("--offset", type=int, default=0, help="Number of fixture entries to skip.")
    discover.add_argument("--dry-run", action="store_true", help="Compare candidates without writing the database.")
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
            report = run_batch(args.db, FixtureProvider(), limit=args.limit, offset=args.offset,
                               dry_run=args.dry_run, metrics=DiscoveryRecorder(),
                               progress=lambda message: print(message, file=sys.stderr))
            display(report)
            return int(bool(report["errors"]))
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
                              "reference": record.reference, "status": status}
                             for record, status in queue(db)])
                elif args.command == "publish":
                    exported = publish(db, EXPORT)
                    record_publication(db, exported, EXPORT)
                    print(f"Exported {exported} approved entries.")
    except (ValueError, OSError, EOFError, sqlite3.Error) as error:
        logging.error("%s", error)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
