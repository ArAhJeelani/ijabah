"""Render a metrics report (from metrics.collect) as text, JSON or Markdown.

This module only formats numbers it is given. It never queries the database,
and any value that is None is shown as "Not measured" rather than as zero.
"""
import json

NOT_MEASURED = "Not measured"
ORIGIN_LABELS = {"real": "Real-world sources", "fixture": "Development fixture (not real-world)"}


def number(value):
    return NOT_MEASURED if value is None else f"{value:,}"


def percent(value):
    return NOT_MEASURED if value is None else f"{value * 100:.1f}%"


def decimal(value, unit="", places=1):
    return NOT_MEASURED if value is None else f"{value:,.{places}f}{unit}"


def milliseconds(seconds):
    return NOT_MEASURED if seconds is None else f"{seconds * 1000:,.2f} ms"


def bar(count, total, width=20):
    filled = 0 if not total else round(width * count / total)
    return "█" * filled + "░" * (width - filled)


def discovery_rows(metrics):
    return [
        ("Discovery runs", number(metrics["runs_total"])),
        ("  completed / failed / interrupted / unfinished",
         " / ".join(number(metrics[key]) for key in
                    ("runs_completed", "runs_failed", "runs_interrupted", "runs_unfinished"))),
        ("Source API requests", number(metrics["source_requests"])),
        ("Narrations examined", number(metrics["narrations_examined"])),
        ("Narrations retrieved", number(metrics["narrations_retrieved"])),
        ("Unique narration references processed", number(metrics["unique_references_processed"])),
        ("Candidate supplications extracted", number(metrics["candidates_extracted"])),
        ("Unique candidates extracted", number(metrics["unique_candidates_extracted"])),
        ("Newly staged for review", number(metrics["candidates_staged"])),
        ("Classified as unrelated", number(metrics["unrelated"])),
        ("Repeated references skipped", number(metrics["repeated_references"])),
        ("Source changes detected", number(metrics["source_changes"])),
        ("Retrieval failures", number(metrics["retrieval_failures"])),
        ("Extraction failures", number(metrics["extraction_failures"])),
        ("Excerpt validation flags", number(metrics["excerpt_validation_flags"])),
        ("Duplicate warnings at discovery", number(metrics["duplicate_warnings_at_discovery"])),
        ("Average processing time per narration", milliseconds(metrics["avg_processing_seconds"])),
        ("Throughput", decimal(metrics["narrations_per_minute"], " narrations/min")),
    ]


def dollars(value):
    return NOT_MEASURED if value is None else f"${value:,.4f}"


def api_rows(api):
    outcomes = ", ".join(f"{name} {count:,}" for name, count in sorted(api["outcomes"].items())) or "—"
    return [
        ("Claude API requests", number(api["requests"])),
        ("  outcomes", outcomes),
        ("Input tokens", number(api["input_tokens"])),
        ("Output tokens (includes thinking)", number(api["output_tokens"])),
        ("Cache write / read tokens",
         f"{number(api['cache_creation_input_tokens'])} / {number(api['cache_read_input_tokens'])}"),
        ("Estimated cost (USD)", dollars(api["estimated_cost_usd"])),
        ("Requests without a known price", number(api["unpriced_requests"])),
        ("Models that answered", ", ".join(api["models"]) or "—"),
        ("Pricing source", "; ".join(api["pricing_sources"]) or "—"),
    ]


def review_rows(review):
    statuses = review["candidates_by_status"]
    decisions = review["decisions_by_action"]
    return [
        ("Candidates in database", number(review["candidates_total"])),
        ("  discovered / manually imported",
         f"{number(review['discovery_candidates'])} / {number(review['imported_source_records'])}"),
        ("Pending review", number(statuses["pending"])),
        ("Needs correction", number(statuses["needs_review"])),
        ("Approved", number(statuses["approved"])),
        ("Rejected", number(statuses["rejected"])),
        ("Review decisions recorded", number(review["review_decisions_total"])),
        ("  approve / reject / request-correction",
         " / ".join(number(decisions[action]) for action in ("approve", "reject", "request-correction"))),
        ("Approval rate", percent(review["approval_rate"])),
        ("Correction rate", percent(review["correction_rate"])),
        ("Candidates with duplicate warnings", number(review["candidates_with_duplicate_warnings"])),
        ("Unreadable records", number(review["unparseable_records"])),
    ]


def publication_rows(publication):
    return [
        ("Eligible for publication now", number(publication["eligible_for_publication"])),
        ("Excluded: review unresolved", number(publication["excluded_unresolved_review"])),
        ("Excluded: rejected", number(publication["excluded_rejected"])),
        ("Publish commands recorded", number(publication["publish_runs"])),
        ("Exported by last publish", number(publication["last_export_count"])),
        (f"Entries in {publication['catalog_file']}", number(publication["catalog_entries"])),
    ]


def evaluation_rows(result):
    if result is None:
        return [("Status", NOT_MEASURED)]
    return [
        ("Dataset", f"{result['dataset_name']} ({number(result['item_count'])} narrations)"),
        ("Labeled positive / negative",
         f"{number(result['positives_labeled'])} / {number(result['negatives_labeled'])}"),
        ("TP / FP / FN / TN", " / ".join(number(result[key]) for key in
                                          ("true_positives", "false_positives",
                                           "false_negatives", "true_negatives"))),
        ("Precision", percent(result["precision"])),
        ("Recall", percent(result["recall"])),
        ("F1 score", decimal(result["f1"], places=3)),
        (f"Excerpt exact accuracy ({number(result['excerpt_items_scored'])} scored)",
         percent(result["excerpt_exact_accuracy"])),
        ("Excerpt accuracy, letters only", percent(result["excerpt_normalized_accuracy"])),
        ("Category precision", percent(result["category_precision"])),
        ("Category recall", percent(result["category_recall"])),
        ("Extraction method", result["extraction_method"]),
        ("Evaluated at", result["evaluated_at"]),
    ]


# ------------------------------------------------------------ verified metrics


def verified_metrics(report):
    """Return (real_world_statements, fixture_statements) backed by recorded evidence."""
    real, fixture = report["discovery"]["real"], report["discovery"]["fixture"]
    production = report["evaluation"]["production"]
    publication = report["publication"]
    verified, development = [], []
    if real["narrations_examined"]:
        verified.append(f"{real['narrations_examined']:,} narrations examined across "
                        f"{real['runs_total']:,} discovery runs "
                        f"({real['unique_references_processed']:,} unique references).")
        verified.append(f"{real['unique_candidates_extracted']:,} unique candidate supplications extracted.")
        if real["narrations_per_minute"] is not None:
            verified.append(f"{real['narrations_per_minute']:,.1f} narrations processed per minute "
                            f"over {real['measured_run_seconds']:,.1f} s of measured runs.")
    if production is not None and production["precision"] is not None:
        verified.append(f"{percent(production['precision'])} precision and "
                        f"{percent(production['recall'])} recall on {production['item_count']:,} "
                        f"manually labeled real-world narrations.")
    if publication["catalog_entries"]:
        verified.append(f"{publication['catalog_entries']:,} human-approved supplications in the "
                        f"published catalog.")
    if fixture["narrations_examined"]:
        development.append(f"{fixture['narrations_examined']:,} fixture narrations examined "
                           f"({fixture['unique_references_processed']:,} unique) across "
                           f"{fixture['runs_total']:,} runs.")
    fixture_eval = report["evaluation"]["fixture"]
    if fixture_eval is not None:
        development.append(f"Fixture evaluation: precision {percent(fixture_eval['precision'])}, "
                           f"recall {percent(fixture_eval['recall'])}, exact excerpt accuracy "
                           f"{percent(fixture_eval['excerpt_exact_accuracy'])} on "
                           f"{fixture_eval['item_count']:,} narrations.")
    return verified, development


def resume_bullets(report):
    real = report["discovery"]["real"]
    production = report["evaluation"]["production"]
    catalog = report["publication"]["catalog_entries"]

    def value(text, missing):
        return text if text is not None else f"[{missing}: not yet measured]"

    examined = f"{real['narrations_examined']:,}" if real["narrations_examined"] else None
    unique = f"{real['unique_candidates_extracted']:,}" if real["narrations_examined"] else None
    speed = (f"{real['narrations_per_minute']:,.0f}"
             if real["narrations_examined"] and real["narrations_per_minute"] is not None else None)
    measured = production is not None and production["precision"] is not None
    precision = percent(production["precision"]) if measured else None
    recall = percent(production["recall"]) if measured and production["recall"] is not None else None
    labeled = f"{production['item_count']:,}" if measured else None
    published = f"{catalog:,}" if catalog else None
    return [
        ("Built a Python and SQLite research pipeline with mandatory human review that processed "
         f"{value(examined, 'N real narrations')} hadith narrations, extracted "
         f"{value(unique, 'M unique candidates')} candidate supplications, and sustained "
         f"{value(speed, 'T')} narrations per minute."),
        ("Designed a reproducible evaluation harness that scored extraction at "
         f"{value(precision, 'P% precision')} precision and {value(recall, 'R% recall')} recall on "
         f"{value(labeled, 'K manually labeled narrations')} labeled narrations; shipped "
         f"{value(published, 'B approved supplications')} human-approved supplications to a React app."),
    ]


# ------------------------------------------------------------------- renderers


def render_json(report):
    return json.dumps(report, ensure_ascii=False, indent=2) + "\n"


def text_table(title, rows):
    width = max(len(label) for label, _ in rows)
    lines = [title, "─" * len(title)]
    lines += [f"  {label.ljust(width)}  {value}" for label, value in rows]
    return "\n".join(lines)


def render_text(report):
    meta, environment = report["report"], report["environment"]
    period = meta["period"]
    sections = [
        f"{meta['title']}\nGenerated {meta['generated_at']}\n"
        f"Period    {period['start'] or 'no recorded activity'} → {period['end'] or '—'}\n"
        f"Database  {environment['database']}   Catalog {environment['catalog']}",
    ]
    for origin in ("real", "fixture"):
        metrics = report["discovery"][origin]
        rows = discovery_rows(metrics) if metrics["runs_total"] else [("Status", "No runs recorded")]
        sections.append(text_table(f"Discovery · {ORIGIN_LABELS[origin]}", rows))
    for origin in ("real", "fixture"):
        api = report.get("claude_api", {}).get(origin)
        if api and api["requests"]:
            sections.append(text_table(f"Claude API · {ORIGIN_LABELS[origin]}", api_rows(api)))
    review = report["review"]
    statuses = review["candidates_by_status"]
    chart = [(f"  {status:<12} {bar(count, review['candidates_total'])}", f"{count:,}")
             for status, count in statuses.items()]
    sections.append(text_table("Human review (current database state)", review_rows(review) + chart))
    sections.append(text_table("Publication", publication_rows(report["publication"])))
    for kind, label in (("production", "real-world labeled data"), ("fixture", "development fixture")):
        sections.append(text_table(f"Extraction accuracy · {label}",
                                   evaluation_rows(report["evaluation"][kind])))
    sections.append("Limitations\n───────────\n" + "\n".join(f"  • {note}" for note in report["limitations"]))
    sections.append("Use --format markdown for definitions of every metric.")
    return "\n\n".join(sections) + "\n"


def markdown_table(rows, headers=("Metric", "Value")):
    lines = [f"| {headers[0]} | {headers[1]} |", "| --- | ---: |"]
    lines += [f"| {label.strip()} | {value} |" for label, value in rows]
    return "\n".join(lines)


def render_markdown(report):
    meta, environment = report["report"], report["environment"]
    period = meta["period"]
    origins = ", ".join(ORIGIN_LABELS[origin] for origin in environment["discovery_data_origins"]) \
        or "No discovery runs recorded"
    out = [
        f"# {meta['title']}",
        "",
        f"- **Generated:** {meta['generated_at']}",
        f"- **Activity period:** {period['start'] or 'no recorded activity'} to {period['end'] or '—'}",
        f"- **Database:** `{environment['database']}` · **Catalog:** `{environment['catalog']}`",
        f"- **Discovery data sources:** {origins}",
        f"- **Environment:** Python {environment['python']} on {environment['platform']}",
        f"- **Report schema:** v{meta['schema_version']}",
        "",
        "Activity metrics are cumulative across every recorded run. Review and publication "
        "metrics describe the database at the moment this report was generated.",
        "",
        "## Discovery",
    ]
    for origin in ("real", "fixture"):
        metrics = report["discovery"][origin]
        out += ["", f"### {ORIGIN_LABELS[origin]}", ""]
        if metrics["runs_total"]:
            out += [f"Providers: {', '.join(metrics['providers'])}. "
                    f"Runs from {metrics['first_run_at']} to {metrics['last_run_at']}.", "",
                    markdown_table(discovery_rows(metrics))]
        else:
            out.append("No runs recorded.")
    out += ["", "## Claude API usage", ""]
    used = False
    for origin in ("real", "fixture"):
        api = report.get("claude_api", {}).get(origin)
        if api and api["requests"]:
            used = True
            out += [f"### {ORIGIN_LABELS[origin]}", "", markdown_table(api_rows(api)), ""]
    if not used:
        out.append("No Claude API requests recorded. Rule-based extraction makes no paid calls.")
    review = report["review"]
    out += ["", "## Human review", "", markdown_table(review_rows(review)), "", "```text"]
    out += [f"{status:<12} {bar(count, review['candidates_total'])} {count:,}"
            for status, count in review["candidates_by_status"].items()]
    out += ["```", "", "## Publication", "", markdown_table(publication_rows(report["publication"])), "",
            "## Extraction accuracy", ""]
    for kind, label in (("production", "Real-world labeled data"), ("fixture", "Development fixture")):
        result = report["evaluation"][kind]
        out += [f"### {label}", ""]
        if result is None:
            out += [f"**{NOT_MEASURED}.** No {kind} evaluation dataset has been scored.", ""]
            continue
        out += [markdown_table(evaluation_rows(result)), ""]
        if result.get("category_note"):
            out += [f"_{result['category_note']}_", ""]
        if result.get("small_sample"):
            out += [f"_Small sample ({result['item_count']} narrations): treat percentages as rough._", ""]
    verified, development = verified_metrics(report)
    out += ["## Verified Engineering Metrics", "",
            "Only statistics backed by recorded real-world evidence appear in this list.", ""]
    out += [f"- {line}" for line in verified] or ["- None yet. No real-world runs, labeled production "
                                                  "evaluations or published entries are recorded."]
    out += ["", "**Development fixtures (not real-world performance):**", ""]
    out += [f"- {line}" for line in development] or ["- None recorded."]
    out += ["", "### Resume bullet templates", "",
            "Bracketed values are not yet measured. Replace them only with numbers from a later report.", ""]
    out += [f"{index}. {bullet}" for index, bullet in enumerate(resume_bullets(report), 1)]
    out += ["", "## Limitations", ""] + [f"- {note}" for note in report["limitations"]]
    out += ["", "## Metric definitions", "", "| Metric | Definition |", "| --- | --- |"]
    out += [f"| `{key}` | {text} |" for key, text in report["definitions"].items()]
    return "\n".join(out) + "\n"


RENDERERS = {"text": render_text, "json": render_json, "markdown": render_markdown}
