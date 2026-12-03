import json
from contextlib import closing, redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest

from discovery import PILOT, FixtureProvider, extract, run_batch
from evaluation import (EvaluationDataset, MIN_CATEGORY_ITEMS, evaluate, f1_score, load_dataset,
                        record_evaluation)
import manage
from metrics import DiscoveryRecorder, collect
from publisher import publish
from reports import NOT_MEASURED, render_json, render_markdown, render_text, resume_bullets
from staging import import_file, review, transaction

FIXTURE_DATASET = Path(__file__).with_name("datasets") / "pilot_fixture.json"


class FakeClock:
    """Each call advances by one second, so durations are predictable."""

    def __init__(self):
        self.now = 0.0

    def __call__(self):
        self.now += 1.0
        return self.now


class MetricsTestCase(unittest.TestCase):
    def setUp(self):
        workspace = TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        self.db = self.root / "research.sqlite3"
        self.catalog = self.root / "approvedDuas.ts"
        self.catalog.write_text('import type { Dua } from "./duas";\n\nexport const approvedDuas: Dua[] = [];\n',
                                encoding="utf-8")
        self.rows = json.loads(PILOT.read_text(encoding="utf-8"))

    def discover(self, provider=None, **options):
        options.setdefault("metrics", DiscoveryRecorder())
        return run_batch(self.db, provider or FixtureProvider(), progress=lambda _: None, **options)

    def fixture(self, rows):
        path = self.root / "fixture.json"
        path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
        return FixtureProvider(path)

    def report(self):
        return collect(self.db, self.catalog)

    def query(self, sql):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql).fetchall()


class DiscoveryCounterTests(MetricsTestCase):
    def test_counters_match_the_batch_report(self):
        batch = self.discover(limit=3)
        fixture = self.report()["discovery"]["fixture"]
        self.assertEqual(fixture["runs_total"], 1)
        self.assertEqual(fixture["runs_completed"], 1)
        self.assertEqual(fixture["narrations_examined"], batch["examined"])
        self.assertEqual(fixture["unique_references_processed"], 3)
        self.assertEqual(fixture["candidates_extracted"], 3)
        self.assertEqual(fixture["candidates_staged"], len(batch["candidates"]))
        self.assertEqual(self.report()["discovery"]["real"]["runs_total"], 0)

    def test_repeated_runs_do_not_inflate_unique_counts(self):
        self.discover(limit=3)
        self.discover(limit=3)
        fixture = self.report()["discovery"]["fixture"]
        self.assertEqual(fixture["runs_total"], 2)
        self.assertEqual(fixture["narrations_examined"], 6)
        self.assertEqual(fixture["unique_references_processed"], 3)
        self.assertEqual(fixture["unique_candidates_extracted"], 3)
        self.assertEqual(fixture["candidates_staged"], 3)
        self.assertEqual(fixture["repeated_references"], 3)
        self.assertEqual(self.report()["review"]["candidates_total"], 3)

    def test_duplicates_within_a_batch_and_variant_warnings(self):
        original = self.rows[0]
        variant = dict(original, reference="6306a", source_url="https://sunnah.com/bukhari:6306a")
        self.discover(self.fixture([original, variant, original]))
        events = self.query("SELECT narration_id, staged, repeated, duplicate_warning "
                            "FROM discovery_events ORDER BY position")
        self.assertEqual(events, [("hadith-bukhari-6306", 1, 0, 0),
                                  ("hadith-bukhari-6306a", 1, 0, 1),
                                  ("hadith-bukhari-6306", 0, 1, 0)])
        report = self.report()
        self.assertEqual(report["discovery"]["fixture"]["duplicate_warnings_at_discovery"], 1)
        self.assertEqual(report["review"]["candidates_with_duplicate_warnings"], 2)

    def test_source_change_is_counted_once_per_repeat(self):
        self.discover(self.fixture(self.rows[:1]))
        changed = dict(self.rows[0], source_arabic=self.rows[0]["source_arabic"] + " ")
        self.discover(self.fixture([changed]))
        self.assertEqual(self.report()["discovery"]["fixture"]["source_changes"], 1)

    def test_failures_and_unrelated_narrations_are_classified(self):
        wrong_url = dict(self.rows[0], source_url="https://sunnah.com/bukhari:6369")
        unrelated = dict(self.rows[0], source_arabic="قال الراوي")
        self.discover(self.fixture([wrong_url, unrelated, self.rows[1]]))
        self.discover(FixtureProvider(self.root / "missing.json"))
        fixture = self.report()["discovery"]["fixture"]
        self.assertEqual(fixture["retrieval_failures"], 1)
        self.assertEqual(fixture["unrelated"], 1)
        self.assertEqual(fixture["candidates_staged"], 1)
        self.assertEqual(fixture["runs_failed"], 1)
        self.assertEqual(fixture["narrations_examined"], 3)

    def test_invalid_excerpt_is_a_validation_flag(self):
        def invalid_excerpt(*args):
            return extract(*args).model_copy(update={"excerpt": "اللهم"})

        def invented_reference(*args):
            return extract(*args).model_copy(update={"reference": "123",
                                                     "source_url": "https://sunnah.com/bukhari:123"})

        self.discover(limit=1, extractor=invalid_excerpt)
        self.discover(limit=1, offset=1, extractor=invented_reference)
        fixture = self.report()["discovery"]["fixture"]
        self.assertEqual(fixture["excerpt_validation_flags"], 1)
        self.assertEqual(fixture["extraction_failures"], 1)

    def test_throughput_and_timing_use_the_injected_clocks(self):
        recorder = DiscoveryRecorder(clock=FakeClock())
        self.discover(limit=2, metrics=recorder, clock=FakeClock())
        fixture = self.report()["discovery"]["fixture"]
        self.assertEqual(fixture["avg_processing_seconds"], 1.0)  # one tick per narration
        (duration,) = self.query("SELECT duration_seconds FROM discovery_runs")[0]
        self.assertEqual(duration, 1.0)  # start tick to finish tick
        self.assertEqual(fixture["narrations_per_minute"], 120.0)  # 2 narrations in 1 s

    def test_metrics_survive_a_new_process_and_recorder(self):
        self.discover(limit=2, metrics=DiscoveryRecorder())
        self.discover(limit=2, offset=2, metrics=DiscoveryRecorder())
        self.assertEqual(self.report()["discovery"]["fixture"]["unique_references_processed"], 4)


class ReliabilityTests(MetricsTestCase):
    def test_dry_runs_never_change_the_database(self):
        self.discover(limit=2, dry_run=True)
        self.assertFalse(self.db.exists())
        self.discover(limit=2)
        snapshot = self.db.read_bytes()
        self.discover(limit=5, dry_run=True)
        self.assertEqual(self.db.read_bytes(), snapshot)

    def test_existing_behavior_without_a_recorder(self):
        run_batch(self.db, FixtureProvider(self.root / "missing.json"), progress=lambda _: None)
        self.assertFalse(self.db.exists())

    def test_interrupted_run_is_recorded_without_staging(self):
        calls = 0

        def interrupt(*args):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise KeyboardInterrupt
            return extract(*args)

        with self.assertRaises(KeyboardInterrupt):
            self.discover(limit=3, extractor=interrupt)
        fixture = self.report()["discovery"]["fixture"]
        self.assertEqual(fixture["runs_interrupted"], 1)
        self.assertEqual(fixture["narrations_examined"], 1)
        self.assertEqual(fixture["candidates_staged"], 0)
        self.assertEqual(self.report()["review"]["candidates_total"], 0)

    def test_failure_while_staging_rolls_back_and_records_interruption(self):
        class BrokenRecorder(DiscoveryRecorder):
            def finish(self, db, report):
                raise sqlite3.OperationalError("disk I/O error")

        with self.assertRaises(sqlite3.OperationalError):
            self.discover(limit=2, metrics=BrokenRecorder())
        self.assertEqual(self.report()["review"]["candidates_total"], 0)  # staging rolled back
        self.assertEqual(self.report()["discovery"]["fixture"]["runs_interrupted"], 1)

    def test_killed_run_is_reported_as_unfinished(self):
        DiscoveryRecorder().start(self.db, "local-fixture", 0, 5)  # process dies before finish
        report = self.report()
        self.assertEqual(report["discovery"]["fixture"]["runs_unfinished"], 1)
        self.assertTrue(any("never recorded an end" in note for note in report["limitations"]))

    def test_collect_is_read_only_and_supports_old_databases(self):
        with transaction(self.db) as db:  # only the original two tables
            import_file(db, PILOT)
        snapshot = self.db.read_bytes()
        report = self.report()
        self.assertEqual(self.db.read_bytes(), snapshot)
        self.assertEqual(report["discovery"]["fixture"]["runs_total"], 0)
        self.assertEqual(report["review"]["imported_source_records"], 5)
        self.assertIsNone(report["discovery"]["fixture"]["narrations_per_minute"])

    def test_missing_database_is_an_error_not_an_empty_report(self):
        with self.assertRaisesRegex(ValueError, "No research database"):
            self.report()


class ReviewAndPublicationTests(MetricsTestCase):
    def test_review_transitions_and_rates(self):
        with transaction(self.db) as db:
            import_file(db, PILOT)
        report = self.report()["review"]
        self.assertIsNone(report["approval_rate"])
        self.assertIsNone(report["correction_rate"])
        ids = [f"hadith-{row['collection']}-{row['reference']}" for row in self.rows]
        corrected = self.root / "corrected.json"
        corrected.write_text(json.dumps([dict(self.rows[2], title="Revised")], ensure_ascii=False),
                             encoding="utf-8")
        with transaction(self.db) as db:
            review(db, ids[0], "approve", "Reviewer", "Checked")
            review(db, ids[1], "reject", "Reviewer", "Not suitable")
            review(db, ids[2], "request-correction", "Reviewer", "Fix title")
            import_file(db, corrected, correction=True)
            review(db, ids[2], "approve", "Reviewer", "Checked again")
            review(db, ids[3], "request-correction", "Reviewer", "Needs work")
        review_state = self.report()["review"]
        self.assertEqual(review_state["candidates_by_status"],
                         {"pending": 1, "needs_review": 1, "approved": 2, "rejected": 1})
        self.assertEqual(review_state["review_decisions_total"], 5)
        self.assertEqual(review_state["decisions_by_action"],
                         {"approve": 2, "reject": 1, "request-correction": 2})
        self.assertAlmostEqual(review_state["approval_rate"], 2 / 3)
        self.assertAlmostEqual(review_state["correction_rate"], 2 / 4)

    def test_eligibility_matches_what_publish_exports(self):
        with transaction(self.db) as db:
            import_file(db, PILOT)
            review(db, "hadith-bukhari-6306", "approve", "Reviewer", "Checked")
            review(db, "hadith-bukhari-6369", "approve", "Reviewer", "Checked")
            review(db, "hadith-muslim-2720", "reject", "Reviewer", "No")
        publication = self.report()["publication"]
        self.assertEqual(publication["eligible_for_publication"], 2)
        self.assertEqual(publication["excluded_unresolved_review"], 2)
        self.assertEqual(publication["excluded_rejected"], 1)
        with transaction(self.db) as db:
            self.assertEqual(publish(db, self.catalog), publication["eligible_for_publication"])
        self.assertEqual(self.report()["publication"]["catalog_entries"], 2)

    def test_stale_approval_counts_as_unresolved(self):
        with transaction(self.db) as db:
            import_file(db, self.file_with(self.rows[:1]))
            review(db, "hadith-bukhari-6306", "approve", "Reviewer", "Checked")
            db.execute("UPDATE candidates SET payload = replace(payload, 'Sayyid', 'Changed')")
        publication = self.report()["publication"]
        self.assertEqual(publication["eligible_for_publication"], 0)
        self.assertEqual(publication["approved_without_matching_approval"], 1)
        self.assertEqual(publication["excluded_unresolved_review"], 1)

    def file_with(self, rows):
        path = self.root / "rows.json"
        path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
        return path


class EvaluationTests(MetricsTestCase):
    def dataset(self, items, kind="fixture"):
        return EvaluationDataset.model_validate({
            "name": "test", "kind": kind, "labeling": "Synthetic labels for unit tests.", "items": items})

    def item(self, row, contains=True, **changes):
        item = {"narration_id": f"hadith-{row['collection']}-{row['reference']}",
                "collection": row["collection"], "reference": row["reference"],
                "source_url": row["source_url"], "source_arabic": row["source_arabic"],
                "contains_supplication": contains}
        if contains:
            item["acceptable_excerpts"] = [row["excerpt"]]
        return dict(item, **changes)

    def test_confusion_matrix_precision_recall_f1(self):
        no_invocation = dict(self.rows[2], source_arabic="قال الراوي حديثا")
        results = evaluate(self.dataset([
            self.item(self.rows[0]),                          # TP
            self.item(self.rows[1], contains=False),          # FP: labeled negative, extractor fires
            self.item(no_invocation, acceptable_excerpts=[]),  # FN: labeled positive, no proposal
            self.item(dict(self.rows[3], source_arabic="حديث بلا دعاء"), contains=False),  # TN
        ]))
        self.assertEqual((results["true_positives"], results["false_positives"],
                          results["false_negatives"], results["true_negatives"]), (1, 1, 1, 1))
        self.assertEqual(results["precision"], 0.5)
        self.assertEqual(results["recall"], 0.5)
        self.assertEqual(results["f1"], 0.5)
        self.assertEqual(results["false_positive_ids"], ["hadith-bukhari-6369"])

    def test_zero_denominators_are_not_measured(self):
        negative = dict(self.rows[0], source_arabic="حديث بلا دعاء")
        results = evaluate(self.dataset([self.item(negative, contains=False)]))
        self.assertIsNone(results["precision"])  # no positive predictions
        self.assertIsNone(results["recall"])     # no labeled positives
        self.assertIsNone(results["f1"])
        self.assertIsNone(results["excerpt_exact_accuracy"])
        self.assertIsNone(results["category_precision"])
        self.assertEqual(f1_score(0.0, 0.0), 0.0)

    def test_excerpt_matching_is_exact_with_a_lenient_secondary(self):
        def stripped_marks(*args):
            candidate = extract(*args)
            return candidate.model_copy(update={"excerpt": "اللهم"})

        results = evaluate(self.dataset([self.item(self.rows[0])]), extractor=stripped_marks)
        self.assertEqual(results["excerpt_exact_accuracy"], 0.0)
        self.assertEqual(results["excerpt_mismatch_ids"], ["hadith-bukhari-6306"])

    def test_extractor_crash_counts_as_a_miss(self):
        def crash(*args):
            raise RuntimeError("boom")

        results = evaluate(self.dataset([self.item(self.rows[0])]), extractor=crash)
        self.assertEqual(results["false_negatives"], 1)
        self.assertEqual(results["extractor_errors"], [{"id": "hadith-bukhari-6306", "error": "RuntimeError"}])

    def test_category_metrics_need_enough_labels(self):
        few = evaluate(self.dataset([self.item(self.rows[0], categories=["Forgiveness"])]))
        self.assertIsNone(few["category_precision"])
        self.assertIn(str(MIN_CATEGORY_ITEMS), few["category_note"])
        dataset, _ = load_dataset(FIXTURE_DATASET)
        full = evaluate(dataset)
        self.assertEqual(full["category_items_scored"], 5)
        self.assertIsNotNone(full["category_precision"])

    def test_invalid_labels_are_rejected(self):
        for changes in ({"acceptable_excerpts": ["not in the source"]},
                        {"narration_id": "hadith-bukhari-1"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.dataset([self.item(self.rows[0], **changes)])
        with self.assertRaises(ValueError):
            self.dataset([self.item(self.rows[0], contains=False, categories=["Forgiveness"])])
        with self.assertRaises(ValueError):
            self.dataset([self.item(self.rows[0]), self.item(self.rows[0])])

    def test_approval_is_not_used_as_accuracy(self):
        with transaction(self.db) as db:
            import_file(db, PILOT)
            for row in self.rows:
                review(db, f"hadith-{row['collection']}-{row['reference']}", "approve", "R", "ok")
        evaluation = self.report()["evaluation"]
        self.assertEqual(evaluation, {"fixture": None, "production": None})


class ReportTests(MetricsTestCase):
    def run_cli(self, *args):
        out, err = StringIO(), StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = manage.main(["--db", str(self.db), *args])
        return code, out.getvalue(), err.getvalue()

    def test_cli_formats_and_privacy(self):
        with transaction(self.db) as db:
            import_file(db, PILOT)
            review(db, "hadith-bukhari-6306", "reject", "Private Reviewer Name", "Secret note text")
        self.run_cli("discover", "--limit", "2")
        code, text, _ = self.run_cli("metrics", "--catalog", str(self.catalog))
        self.assertEqual(code, 0)
        self.assertIn("Development fixture", text)
        code, raw, _ = self.run_cli("metrics", "--format", "json", "--catalog", str(self.catalog))
        report = json.loads(raw)
        self.assertEqual(report["discovery"]["fixture"]["narrations_examined"], 2)
        code, markdown, _ = self.run_cli("metrics", "--format", "markdown", "--catalog", str(self.catalog))
        self.assertIn("## Verified Engineering Metrics", markdown)
        for output in (text, raw, markdown):
            self.assertNotIn("Private Reviewer Name", output)
            self.assertNotIn("Secret note text", output)
            self.assertNotIn(str(self.root), output)  # no absolute paths

    def test_unmeasured_values_are_never_shown_as_numbers(self):
        with transaction(self.db) as db:
            import_file(db, PILOT)
        report = self.report()
        markdown = render_markdown(report)
        self.assertIn(f"**{NOT_MEASURED}.**", markdown)
        self.assertIn("None yet.", markdown)  # no verified real-world metrics
        bullets = resume_bullets(report)
        self.assertEqual(len(bullets), 2)
        self.assertTrue(all("not yet measured" in bullet for bullet in bullets))
        self.assertIn("[P% precision: not yet measured]", bullets[1])

    def test_fixture_numbers_stay_out_of_verified_metrics(self):
        self.discover(limit=5)
        dataset, sha256 = load_dataset(FIXTURE_DATASET)
        with transaction(self.db) as db:
            record_evaluation(db, dataset, sha256, evaluate(dataset))
        markdown = render_markdown(self.report())
        verified = markdown.split("## Verified Engineering Metrics", 1)[1].split("**Development fixtures", 1)[0]
        self.assertIn("None yet.", verified)
        self.assertIn("5 fixture narrations examined", markdown)
        self.assertIn("Fixture evaluation: precision", markdown)

    def test_real_provider_data_appears_in_verified_metrics(self):
        class RealishProvider(FixtureProvider):
            name = "test-live-provider"

        self.discover(RealishProvider(), limit=3)
        report = self.report()
        self.assertEqual(report["discovery"]["real"]["narrations_examined"], 3)
        markdown = render_markdown(report)
        self.assertIn("3 narrations examined across 1 discovery runs", markdown)
        self.assertIn("processed 3 hadith narrations, extracted 3 candidate", resume_bullets(report)[0])

    def test_text_and_json_renderers_handle_an_empty_database(self):
        with transaction(self.db):
            pass
        report = self.report()
        self.assertIn("No runs recorded", render_text(report))
        self.assertEqual(json.loads(render_json(report))["review"]["candidates_total"], 0)

    def test_output_never_overwrites_database_or_catalog(self):
        with transaction(self.db) as db:
            import_file(db, PILOT)
        database, catalog = self.db.read_bytes(), self.catalog.read_bytes()
        for target in (self.db, self.catalog, self.root / "other.sqlite3", self.root / "x.ts"):
            with self.subTest(target=target.name):
                code, _, _ = self.run_cli("metrics", "--catalog", str(self.catalog), "--output", str(target))
                self.assertEqual(code, 1)
        self.assertEqual((self.db.read_bytes(), self.catalog.read_bytes()), (database, catalog))
        code, _, _ = self.run_cli("metrics", "--format", "markdown", "--catalog", str(self.catalog),
                                  "--output", str(self.root / "report.md"))
        self.assertEqual(code, 0)
        self.assertIn("Verified Engineering Metrics", (self.root / "report.md").read_text(encoding="utf-8"))

    def test_evaluate_command_records_and_dry_run_flag(self):
        with transaction(self.db):
            pass
        code, raw, _ = self.run_cli("evaluate", "--dataset", str(FIXTURE_DATASET), "--no-record")
        self.assertEqual(code, 0)
        self.assertFalse(json.loads(raw)["recorded"])
        self.assertIsNone(self.report()["evaluation"]["fixture"])
        self.run_cli("evaluate", "--dataset", str(FIXTURE_DATASET))
        stored = self.report()["evaluation"]["fixture"]
        self.assertEqual(stored["item_count"], 5)
        self.assertEqual(len(stored["dataset_sha256"]), 64)

    def test_publish_command_is_recorded(self):
        with transaction(self.db) as db:
            import_file(db, PILOT)
            review(db, "hadith-bukhari-6306", "approve", "Reviewer", "Checked")
        original = manage.EXPORT
        manage.EXPORT = self.catalog
        try:
            code, out, _ = self.run_cli("publish")
        finally:
            manage.EXPORT = original
        self.assertEqual((code, out.strip()), (0, "Exported 1 approved entries."))
        publication = self.report()["publication"]
        self.assertEqual((publication["publish_runs"], publication["last_export_count"]), (1, 1))


if __name__ == "__main__":
    unittest.main()
