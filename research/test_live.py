"""Live-source and Claude extraction tests. Every external API is mocked: no network, no charges."""
from contextlib import closing, redirect_stderr, redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlparse

from claude_extractor import (MAX_OUTPUT_TOKENS, OUTPUT_SCHEMA, ClaudeExtractor, ClaudeUnavailable,
                              estimate_cost)
from discovery import PILOT, SourceRequests, run_batch
import manage
from metrics import DiscoveryRecorder, collect, read_cursor
from publisher import publish
from sources import PAGE_SIZE, DatasetProvider, SunnahApiProvider, narration_from_api, strip_markup
from staging import details, review, transaction

PILOT_ROWS = json.loads(PILOT.read_text(encoding="utf-8"))
BUKHARI = [row for row in PILOT_ROWS if row["collection"] == "bukhari"]


def api_hadith(number, arabic, collection="bukhari"):
    """One Hadith object shaped like the official OpenAPI spec (spec.v1.yml)."""
    return {"collection": collection, "bookNumber": "80", "chapterId": "1", "hadithNumber": number,
            "hadith": [{"lang": "en", "chapterNumber": "1", "chapterTitle": "", "urn": 1,
                        "body": "<p>English text</p>", "grades": []},
                       {"lang": "ar", "chapterNumber": "1", "chapterTitle": "", "urn": 2,
                        "body": f"<p>{arabic}</p>", "grades": []}]}


def collection_rows(extra=6):
    """Two real pilot narrations followed by synthetic narrations without an invocation."""
    rows = [api_hadith(row["reference"], row["source_arabic"]) for row in BUKHARI]
    rows += [api_hadith(str(7000 + index), f"حَدَّثَنَا فُلَانٌ قَالَ حَدِيثٌ رَقْمُ {index}") for index in range(extra)]
    return rows


class FakeSunnah:
    """Stands in for api.sunnah.com. Optional scripted responses are returned first."""

    def __init__(self, rows, scripted=()):
        self.rows = rows
        self.scripted = list(scripted)
        self.calls = []

    def __call__(self, url, headers, timeout):
        self.calls.append({"url": url, "headers": headers, "timeout": timeout})
        if self.scripted:
            return self.scripted.pop(0)
        query = parse_qs(urlparse(url).query)
        page, limit = int(query["page"][0]), int(query["limit"][0])
        chunk = self.rows[(page - 1) * limit:page * limit]
        more = page * limit < len(self.rows)
        body = {"data": chunk, "total": len(self.rows), "limit": limit,
                "previous": page - 1 or None, "next": page + 1 if more else None}
        return 200, {}, json.dumps(body, ensure_ascii=False).encode("utf-8")


class FakeTime:
    def __init__(self):
        self.now = 0.0
        self.waits = []

    def clock(self):
        return self.now

    def wait(self, seconds):
        self.waits.append(seconds)
        self.now += seconds


def claude_reply(payload, *, stop_reason="end_turn", model="claude-opus-5-5", input_tokens=1000, output_tokens=500):
    text = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
    return SimpleNamespace(
        model=model, stop_reason=stop_reason, _request_id="req_test",
        content=[SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text=text)],
        usage=SimpleNamespace(input_tokens=input_tokens, output_tokens=output_tokens,
                              cache_creation_input_tokens=0, cache_read_input_tokens=0))


class FakeClaude:
    """Mimics client.beta.messages.create. Replies are consumed in order; an
    Exception instance in the list is raised instead."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.requests = []
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self.create))
        self.messages = SimpleNamespace(create=self.create)

    def create(self, **params):
        self.requests.append(params)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply


def proposal(excerpt="", contains=True, **changes):
    value = {"contains_supplication": contains, "excerpt": excerpt,
             "title": "Seeking forgiveness" if contains else "", "categories": ["Forgiveness"] if contains else [],
             "unverified_english_explanation": "Asks for forgiveness." if contains else "",
             "uncertainties": []}
    return dict(value, **changes)


SAYYID = BUKHARI[0]["excerpt"]  # the manually checked excerpt for Bukhari 6306
NO_DUA = proposal(contains=False)


class LiveTestCase(unittest.TestCase):
    def setUp(self):
        workspace = TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name)
        self.db = self.root / "research.sqlite3"
        self.catalog = self.root / "approvedDuas.ts"
        self.catalog.write_text("export const approvedDuas: Dua[] = [];\n", encoding="utf-8")
        self.time = FakeTime()

    def provider(self, rows=None, scripted=(), collection="bukhari"):
        self.api = FakeSunnah(rows if rows is not None else collection_rows(), scripted)
        return SunnahApiProvider(collection, api_key="test-key-123", fetch=self.api, request_interval=1.0,
                                 wait=self.time.wait, clock=self.time.clock)

    def run_live(self, provider, *, limit=5, offset=None, extractor=None, recorder=None):
        recorder = recorder or DiscoveryRecorder(collection=provider.collection, cursor=True,
                                                 source_requests=lambda: provider.requests_made)
        start = offset if offset is not None else read_cursor(self.db, provider.name, provider.collection)
        options = {"extractor": extractor} if extractor else {}
        report = run_batch(self.db, provider, limit=limit, offset=start, progress=lambda _: None,
                           metrics=recorder, requests=SourceRequests(provider.min_interval, self.time.wait,
                                                                     self.time.clock), **options)
        return report, recorder

    def claude(self, replies, recorder=None):
        self.fake_claude = FakeClaude(replies)
        return ClaudeExtractor(self.fake_claude, model="claude-opus-5-5", effort="low",
                               on_call=recorder.api_call if recorder else None)

    def report(self):
        return collect(self.db, self.catalog)

    def rows(self, sql):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(sql).fetchall()


class SourceParsingTests(LiveTestCase):
    def test_documented_response_is_parsed_and_markup_removed(self):
        provider = self.provider()
        keys = provider.discover(0, 3)
        self.assertEqual(keys, ["0", "1", "2"])
        narration = provider.retrieve("0")
        self.assertEqual(narration.id, "hadith-bukhari-6306")
        self.assertEqual(narration.source_url, "https://sunnah.com/bukhari:6306")
        self.assertEqual(narration.source_arabic, BUKHARI[0]["source_arabic"])  # every character kept
        request = self.api.calls[0]
        self.assertTrue(request["url"].startswith("https://api.sunnah.com/v1/hadiths?"))
        self.assertEqual(parse_qs(urlparse(request["url"]).query),
                         {"collection": ["bukhari"], "limit": [str(PAGE_SIZE)], "page": ["1"]})
        self.assertEqual(request["headers"]["X-API-Key"], "test-key-123")
        self.assertGreater(request["timeout"], 0)

    def test_pagination_crosses_pages_and_stops_at_the_end(self):
        provider = self.provider(collection_rows(extra=6))  # 8 rows: pages of 5 and 3
        self.assertEqual(provider.discover(3, 5), ["3", "4", "5", "6", "7"])
        self.assertEqual(len(self.api.calls), 2)
        self.assertEqual(provider.discover(8, 5), [])

    def test_strip_markup_keeps_arabic_marks_and_punctuation(self):
        arabic = "«اللَّهُمَّ أَنْتَ رَبِّي، لاَ إِلَهَ إِلاَّ أَنْتَ»"
        self.assertEqual(strip_markup(f"<p>{arabic}</p>"), arabic)
        self.assertEqual(strip_markup("<p>أ</p><p>ب &amp; ج</p>"), "أ\nب & ج")
        self.assertEqual(strip_markup(arabic), arabic)

    def test_invalid_reference_or_missing_arabic_is_rejected(self):
        with self.assertRaises(ValueError):
            narration_from_api(api_hadith("12 b", "قَالَ"), "bukhari")
        with self.assertRaises(ValueError):
            narration_from_api(dict(api_hadith("12", "x"), hadith=[]), "bukhari")


class CredentialTests(LiveTestCase):
    def test_missing_key_is_refused_before_any_request(self):
        with mock.patch.dict(os.environ, {"SUNNAH_API_KEY": ""}):
            with self.assertRaisesRegex(ValueError, "SUNNAH_API_KEY"):
                SunnahApiProvider("bukhari")
        with mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": ""}):
            with self.assertRaisesRegex(ValueError, "ANTHROPIC_API_KEY"):
                ClaudeExtractor()

    def test_rejected_key_fails_the_run_without_retrying_or_leaking(self):
        provider = self.provider(scripted=[(401, {}, b'{"error":"bad key"}')])
        report, _ = self.run_live(provider)
        self.assertIn("rejected the API key", report["errors"][0]["reason"])
        self.assertNotIn("test-key-123", json.dumps(report) + repr(provider))
        self.assertEqual(len(self.api.calls), 1)
        fixture, real = self.report()["discovery"]["fixture"], self.report()["discovery"]["real"]
        self.assertEqual((real["runs_failed"], real["source_requests"], fixture["runs_total"]), (1, 1, 0))
        self.assertEqual(read_cursor(self.db, "sunnah-api", "bukhari"), 0)

    def test_claude_authentication_error_stops_the_batch(self):
        # A stand-in with the SDK's class name; the extractor maps it to a clear message.
        error = type("AuthenticationError", (Exception,), {})("401")
        provider = self.provider()
        provider.discover(0, 1)
        with self.assertRaisesRegex(ClaudeUnavailable, "ANTHROPIC_API_KEY"):
            self.claude([error])(provider.retrieve("0"), "sunnah-api", None)


class RateLimitTests(LiveTestCase):
    def test_429_with_retry_after_is_retried_within_bounds(self):
        provider = self.provider(scripted=[(429, {"Retry-After": "3"}, b""), (503, {}, b"")])
        report, _ = self.run_live(provider, limit=2)
        self.assertEqual(report["examined"], 2)
        self.assertEqual(len(self.api.calls), 3)  # two failures then success
        self.assertIn(3.0, self.time.waits)
        self.assertEqual(self.report()["discovery"]["real"]["source_requests"], 3)

    def test_long_retry_after_defers_the_batch_without_changes(self):
        provider = self.provider(scripted=[(429, {"Retry-After": "600"}, b"")])
        report, _ = self.run_live(provider)
        self.assertEqual(report["examined"], 0)
        self.assertIn("rate limit", report["errors"][0]["reason"])
        self.assertEqual(self.report()["review"]["candidates_total"], 0)

    def test_minimum_interval_spaces_requests(self):
        provider = self.provider(collection_rows(extra=8))
        self.run_live(provider, limit=5, offset=3)  # needs pages 1 and 2
        self.assertEqual(self.time.waits, [1.0])

    def test_malformed_source_response_is_a_clean_failure(self):
        provider = self.provider(scripted=[(200, {}, b"<html>not json</html>")])
        report, _ = self.run_live(provider)
        self.assertIn("unexpected response format", report["errors"][0]["reason"])

    def test_daily_request_budget_is_enforced_before_any_call(self):
        with mock.patch.dict(os.environ, {"SUNNAH_API_KEY": "k", "SUNNAH_DAILY_REQUEST_LIMIT": "2"}):
            code = manage.main(["--db", str(self.db), "discover", "--source", "sunnah-api",
                                "--collection", "bukhari"])
        self.assertEqual(code, 1)
        self.assertFalse(self.db.exists())


class DuplicateAndResumeTests(LiveTestCase):
    def test_cursor_resumes_and_repeats_do_not_inflate_unique_counts(self):
        provider = self.provider()
        first, _ = self.run_live(provider, limit=3)
        self.assertEqual(read_cursor(self.db, "sunnah-api", "bukhari"), 3)
        second, _ = self.run_live(self.provider(), limit=3)
        self.assertEqual(read_cursor(self.db, "sunnah-api", "bukhari"), 6)
        self.run_live(self.provider(), limit=3, offset=0)  # explicit re-run of the start
        real = self.report()["discovery"]["real"]
        self.assertEqual(real["narrations_examined"], 9)
        self.assertEqual(real["unique_references_processed"], 6)
        self.assertEqual(real["candidates_staged"], 2)  # 6306 and 6369 contain quoted invocations
        self.assertEqual(real["repeated_references"], 2)  # both seen again in the re-run
        self.assertEqual(self.report()["review"]["candidates_total"], 2)

    def test_interrupted_claude_batch_is_recorded_and_resumes_from_the_same_cursor(self):
        provider = self.provider()
        recorder = DiscoveryRecorder(collection="bukhari", cursor=True,
                                     source_requests=lambda: provider.requests_made)
        overloaded = type("InternalServerError", (Exception,), {})("529")
        extractor = self.claude([claude_reply(proposal(SAYYID)), overloaded], recorder)
        with self.assertRaises(ClaudeUnavailable):
            self.run_live(provider, limit=3, extractor=extractor, recorder=recorder)
        self.assertEqual(read_cursor(self.db, "sunnah-api", "bukhari"), 0)
        self.assertEqual(self.report()["review"]["candidates_total"], 0)
        api = self.report()["claude_api"]["real"]
        self.assertEqual((api["requests"], api["outcomes"]), (2, {"api_error": 1, "ok": 1}))
        self.assertAlmostEqual(api["estimated_cost_usd"], 0.014)  # the paid call is not lost
        self.assertEqual(self.report()["discovery"]["real"]["runs_interrupted"], 1)

        provider = self.provider()
        recorder = DiscoveryRecorder(collection="bukhari", cursor=True,
                                     source_requests=lambda: provider.requests_made)
        extractor = self.claude([claude_reply(proposal(SAYYID)), claude_reply(NO_DUA),
                                 claude_reply(NO_DUA)], recorder)
        report, _ = self.run_live(provider, limit=3, extractor=extractor, recorder=recorder)
        self.assertEqual([item["id"] for item in report["candidates"]], ["hadith-bukhari-6306"])
        self.assertEqual(read_cursor(self.db, "sunnah-api", "bukhari"), 3)

    def test_dataset_source_counts_as_real_and_uses_its_own_cursor(self):
        path = self.root / "licensed.json"
        path.write_text(json.dumps([{k: row[k] for k in ("collection", "reference", "source_url",
                                                         "source_arabic")} for row in PILOT_ROWS],
                                   ensure_ascii=False), encoding="utf-8")
        for _ in range(2):
            out = StringIO()
            with redirect_stdout(out), redirect_stderr(StringIO()):
                manage.main(["--db", str(self.db), "discover", "--source", "dataset", "--dataset-file",
                             str(path), "--dataset-name", "test-export", "--limit", "3"])
        self.assertEqual(json.loads(out.getvalue())["next_start_position"], 5)
        real = self.report()["discovery"]["real"]
        self.assertEqual((real["narrations_examined"], real["unique_references_processed"]), (5, 5))
        self.assertEqual(self.report()["discovery"]["fixture"]["runs_total"], 0)


class ClaudeExtractionTests(LiveTestCase):
    def run_claude(self, replies, limit=1):
        provider = self.provider()
        recorder = DiscoveryRecorder(collection="bukhari", cursor=True,
                                     source_requests=lambda: provider.requests_made)
        extractor = self.claude(replies, recorder)
        report, _ = self.run_live(provider, limit=limit, extractor=extractor, recorder=recorder)
        return report

    def test_valid_proposal_is_staged_as_unverified_discovery(self):
        report = self.run_claude([claude_reply(proposal(SAYYID))])
        self.assertEqual(report["candidates"][0]["status"], "pending")
        with transaction(self.db) as db:
            item = details(db, "hadith-bukhari-6306")
        self.assertEqual(item["record_type"], "unverified_discovery")
        self.assertEqual(item["arabic"], SAYYID)
        self.assertEqual(item["source_arabic"], BUKHARI[0]["source_arabic"])
        self.assertEqual(item["source_url"], "https://sunnah.com/bukhari:6306")
        self.assertTrue(item["extraction_method"].startswith("claude-structured-v1 (claude-opus-5-5)"))
        self.assertTrue(any("AI-generated" in note for note in item["uncertainties"]))

    def test_request_is_structured_and_sends_only_the_narration(self):
        self.run_claude([claude_reply(proposal(SAYYID))])
        params = self.fake_claude.requests[0]
        self.assertEqual(params["model"], "claude-opus-5-5")
        self.assertEqual(params["max_tokens"], MAX_OUTPUT_TOKENS)
        self.assertEqual(params["output_config"], {"effort": "low",
                                                   "format": {"type": "json_schema", "schema": OUTPUT_SCHEMA}})
        self.assertEqual(params["fallbacks"], "default")
        self.assertEqual(json.loads(params["messages"][0]["content"]).keys(),
                         {"collection", "reference", "narration_arabic"})
        self.assertNotIn("source_url", OUTPUT_SCHEMA["properties"])
        self.assertNotIn("reference", OUTPUT_SCHEMA["properties"])

    def test_malformed_json_is_rejected_and_its_cost_still_counted(self):
        report = self.run_claude([claude_reply('{"contains_supplication": true, "excerpt": ')])
        self.assertEqual(report["errors"][0]["step"], "extract")
        self.assertIn("malformed JSON", report["errors"][0]["reason"])
        api = self.report()["claude_api"]["real"]
        self.assertEqual(api["outcomes"], {"malformed": 1})
        self.assertEqual((api["input_tokens"], api["output_tokens"]), (1000, 500))
        self.assertEqual(self.report()["discovery"]["real"]["extraction_failures"], 1)

    def test_claude_cannot_inject_source_fields(self):
        report = self.run_claude([claude_reply(proposal(SAYYID, source_url="https://example.com"))])
        self.assertIn("malformed JSON", report["errors"][0]["reason"])
        self.assertEqual(self.report()["review"]["candidates_total"], 0)

    def test_excerpt_not_in_source_is_flagged_not_repaired(self):
        invented = "اللَّهُمَّ اغْفِرْ لِي ذُنُوبِي كُلَّهَا"
        report = self.run_claude([claude_reply(proposal(invented))])
        self.assertEqual(report["candidates"][0]["status"], "needs_review")
        with transaction(self.db) as db:
            item = details(db, "hadith-bukhari-6306")
        self.assertEqual(item["excerpt"], invented)  # kept exactly as proposed
        self.assertEqual(item["arabic"], "")          # nothing displayable
        self.assertTrue(any("does not appear" in note for note in item["uncertainties"]))
        self.assertEqual(self.report()["discovery"]["real"]["excerpt_validation_flags"], 1)

    def test_ambiguous_excerpt_is_flagged(self):
        report = self.run_claude([claude_reply(proposal("أَنْتَ"))])  # occurs 3 times in Bukhari 6306
        self.assertEqual(report["candidates"][0]["status"], "needs_review")

    def test_narration_without_supplication_is_unrelated(self):
        report = self.run_claude([claude_reply(NO_DUA)])
        self.assertEqual(report["unrelated"], ["hadith-bukhari-6306"])
        self.assertEqual(self.report()["claude_api"]["real"]["outcomes"], {"ok": 1})

    def test_refusal_and_truncation_are_extraction_failures(self):
        report = self.run_claude([claude_reply("", stop_reason="refusal"),
                                  claude_reply("{", stop_reason="max_tokens")], limit=2)
        self.assertEqual([error["step"] for error in report["errors"]], ["extract", "extract"])
        self.assertEqual(self.report()["claude_api"]["real"]["outcomes"], {"max_tokens": 1, "refusal": 1})

    def test_cost_uses_the_model_that_served_and_unknown_prices_are_not_guessed(self):
        usage = {"input_tokens": 1000, "output_tokens": 500, "cache_creation_input_tokens": 0,
                 "cache_read_input_tokens": 0}
        self.assertAlmostEqual(estimate_cost("claude-opus-5-5", usage), 0.014)
        self.assertAlmostEqual(estimate_cost("claude-sonnet-5-5", usage), 0.007)
        self.assertIsNone(estimate_cost("claude-unknown-model", usage))
        with mock.patch.dict(os.environ, {"IJABAH_CLAUDE_PRICE_INPUT": "1", "IJABAH_CLAUDE_PRICE_OUTPUT": "2"}):
            self.assertAlmostEqual(estimate_cost("claude-unknown-model", usage), 0.002)
        self.run_claude([claude_reply(NO_DUA, model="claude-unknown-model")])
        api = self.report()["claude_api"]["real"]
        self.assertIsNone(api["estimated_cost_usd"])
        self.assertEqual(api["unpriced_requests"], 1)


class GateAndMetricsTests(LiveTestCase):
    def cli(self, *args, env=None):
        out, err = StringIO(), StringIO()
        with mock.patch.dict(os.environ, env or {}), redirect_stdout(out), redirect_stderr(err):
            code = manage.main(["--db", str(self.db), *args])
        return code, out.getvalue(), err.getvalue()

    def test_claude_candidates_still_need_manual_verification_and_approval(self):
        provider = self.provider()
        recorder = DiscoveryRecorder(collection="bukhari", cursor=True)
        self.run_live(provider, limit=1, extractor=self.claude([claude_reply(proposal(SAYYID))], recorder),
                      recorder=recorder)
        with transaction(self.db) as db:
            with self.assertRaisesRegex(ValueError, "manually verified"):
                review(db, "hadith-bukhari-6306", "approve", "Reviewer", "Looks right")
            self.assertEqual(publish(db, self.catalog), 0)
        self.assertIn("[]", self.catalog.read_text(encoding="utf-8"))

    def test_paid_calls_need_explicit_approval_and_dry_runs_never_call_claude(self):
        env = {"ANTHROPIC_API_KEY": "sk-test", "SUNNAH_API_KEY": ""}
        self.assertEqual(self.cli("discover", "--extractor", "claude", env=env)[0], 1)
        self.assertEqual(self.cli("discover", "--extractor", "claude", "--dry-run",
                                  "--approve-claude-charges", env=env)[0], 1)
        self.assertFalse(self.db.exists())

    def test_preview_reports_calls_and_charges_without_making_them(self):
        with mock.patch("sources.default_fetch", side_effect=AssertionError("network")):
            code, out, _ = self.cli("discover", "--source", "sunnah-api", "--collection", "muslim",
                                    "--extractor", "claude", "--preview",
                                    env={"SUNNAH_API_KEY": "", "ANTHROPIC_API_KEY": ""})
        plan = json.loads(out)
        self.assertEqual(code, 0)
        self.assertFalse(plan["this_preview_made_network_calls"])
        self.assertTrue(plan["a_real_run_would"]["call_sunnah_api"])
        self.assertTrue(plan["a_real_run_would"]["incur_charges"])
        self.assertEqual(plan["credentials"], {"SUNNAH_API_KEY": False, "ANTHROPIC_API_KEY": False})
        self.assertAlmostEqual(plan["claude"]["worst_case_output_cost_usd"], 0.8)
        self.assertFalse(self.db.exists())
        code, out, _ = self.cli("discover", "--preview")
        self.assertFalse(json.loads(out)["a_real_run_would"]["incur_charges"])

    def test_live_batch_size_is_capped(self):
        code, _, _ = self.cli("discover", "--source", "sunnah-api", "--collection", "bukhari",
                              "--limit", "6", env={"SUNNAH_API_KEY": "k"})
        self.assertEqual(code, 1)

    def test_fixture_claude_runs_are_not_counted_as_real(self):
        from discovery import FixtureProvider
        recorder = DiscoveryRecorder()
        extractor = self.claude([claude_reply(NO_DUA)], recorder)
        run_batch(self.db, FixtureProvider(), limit=1, progress=lambda _: None,
                  metrics=recorder, extractor=extractor)
        report = self.report()
        self.assertEqual(report["claude_api"]["fixture"]["requests"], 1)
        self.assertEqual(report["claude_api"]["real"]["requests"], 0)
        self.assertEqual(report["discovery"]["real"]["narrations_examined"], 0)

    def test_report_shows_claude_usage_and_no_secrets(self):
        recorder_provider = self.provider()
        recorder = DiscoveryRecorder(collection="bukhari", cursor=True,
                                     source_requests=lambda: recorder_provider.requests_made)
        self.run_live(recorder_provider, limit=1,
                      extractor=self.claude([claude_reply(proposal(SAYYID))], recorder), recorder=recorder)
        code, text, _ = self.cli("metrics", "--catalog", str(self.catalog))
        _, markdown, _ = self.cli("metrics", "--format", "markdown", "--catalog", str(self.catalog))
        self.assertIn("Claude API requests", text)
        self.assertIn("$0.0140", markdown)
        for output in (text, markdown):
            self.assertNotIn("test-key-123", output)
            self.assertNotIn("req_test", output)

    def test_list_filters_new_discoveries(self):
        self.run_live(self.provider(), limit=2)
        _, out, _ = self.cli("list", "--discovered", "--status", "pending")
        items = json.loads(out)
        self.assertEqual([item["id"] for item in items], ["hadith-bukhari-6306", "hadith-bukhari-6369"])
        _, out, _ = self.cli("list", "--status", "approved")
        self.assertEqual(json.loads(out), [])
        self.assertEqual(items[0]["extraction_method"], "quoted-invocation-v1")

    def test_older_metrics_tables_are_upgraded_in_place(self):
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("""CREATE TABLE candidates (id TEXT PRIMARY KEY, payload TEXT NOT NULL,
                          status TEXT NOT NULL)""")
            db.execute("""CREATE TABLE history (id INTEGER PRIMARY KEY, candidate_id TEXT, action TEXT,
                          reviewer TEXT, note TEXT, occurred_at TEXT, payload TEXT)""")
            db.execute("""CREATE TABLE discovery_runs (run_id TEXT PRIMARY KEY, provider TEXT NOT NULL,
                          data_origin TEXT NOT NULL, batch_offset INTEGER NOT NULL, batch_limit INTEGER NOT NULL,
                          started_at TEXT NOT NULL, finished_at TEXT, duration_seconds REAL,
                          status TEXT NOT NULL, failure TEXT)""")
            db.execute("""INSERT INTO discovery_runs VALUES ('old', 'local-fixture', 'fixture', 0, 5,
                          '2026-12-01T00:00:00+00:00', '2026-12-01T00:00:01+00:00', 1.0, 'completed', NULL)""")
        self.run_live(self.provider(), limit=1)
        self.assertEqual(self.report()["discovery"]["fixture"]["runs_total"], 1)
        self.assertEqual(self.report()["discovery"]["real"]["source_requests"], 1)


if __name__ == "__main__":
    unittest.main()
