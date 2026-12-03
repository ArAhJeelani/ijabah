"""Measure extraction quality against a manually labeled dataset.

Accuracy can only come from comparing the extractor's output with labels a
human wrote independently. Passing Pydantic validation, raising no exception,
or later being approved by a reviewer are not evidence of accuracy, so none of
them are used here. The extractor is run fresh on every labeled narration.

Dataset format (JSON):

    {
      "name": "real-sample-2027-01",
      "kind": "production",            # or "fixture" for development data
      "labeling": "How the labels were produced and checked.",
      "items": [
        {
          "narration_id": "hadith-bukhari-6306",
          "collection": "bukhari", "reference": "6306",
          "source_url": "https://sunnah.com/bukhari:6306",
          "source_arabic": "... full narration ...",
          "contains_supplication": true,
          "acceptable_excerpts": ["... exact span ..."],
          "categories": ["Forgiveness"]           # optional; omit if not labeled
        }
      ]
    }
"""
from datetime import datetime, timezone
import hashlib
import json
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from discovery import extract
from metrics import ensure_schema, ratio, utc_now
from records import Category, Narration, Reference, Text, normalized_arabic

# Category metrics are hidden until this many true positives carry topic labels.
MIN_CATEGORY_ITEMS = 5
# Below this many narrations the report warns that percentages are rough.
SMALL_SAMPLE = 30
# Fixed timestamp handed to the extractor so repeated evaluations are identical.
EVALUATION_TIME = datetime(2000, 1, 1, tzinfo=timezone.utc)


class LabeledNarration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    narration_id: Text
    collection: Literal["bukhari", "muslim"]
    reference: Reference
    source_url: Text
    source_arabic: Text
    contains_supplication: bool
    acceptable_excerpts: list[Text] = Field(default_factory=list)
    categories: list[Category] | None = None
    note: Text | None = None

    @property
    def narration(self):
        return Narration.model_validate(self.model_dump(include={
            "collection", "reference", "source_url", "source_arabic"}))

    @model_validator(mode="after")
    def check_labels(self):
        if self.narration.id != self.narration_id:
            raise ValueError(f"narration_id must be {self.narration.id}.")
        if not self.contains_supplication and (self.acceptable_excerpts or self.categories):
            raise ValueError("A narration without a supplication cannot have excerpts or categories.")
        for excerpt in self.acceptable_excerpts:
            if self.source_arabic.count(excerpt.strip()) != 1:
                raise ValueError("Each acceptable excerpt must occur exactly once in source_arabic.")
        if self.categories is not None and (not self.categories
                                            or len(set(self.categories)) != len(self.categories)):
            raise ValueError("Label at least one category, each once, or omit categories.")
        return self


class EvaluationDataset(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Text
    kind: Literal["fixture", "production"]
    labeling: Text
    items: list[LabeledNarration] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_items(self):
        ids = [item.narration_id for item in self.items]
        if len(ids) != len(set(ids)):
            raise ValueError("Each narration may appear only once in a dataset.")
        return self


def load_dataset(path):
    raw = path.read_bytes()
    return EvaluationDataset.model_validate_json(raw), hashlib.sha256(raw).hexdigest()


def f1_score(precision, recall):
    if precision is None or recall is None:
        return None
    return 0.0 if precision + recall == 0 else 2 * precision * recall / (precision + recall)


def evaluate(dataset, extractor=extract):
    tp, fp, fn, tn = [], [], [], []
    extractor_errors, excerpt_mismatches = [], []
    excerpt_scored = excerpt_exact = excerpt_normalized = 0
    category_items = category_hits = category_predicted = category_labeled = 0
    methods = set()

    for item in dataset.items:
        try:
            candidate = extractor(item.narration, "evaluation", EVALUATION_TIME)
        except Exception as error:  # An extractor crash is a missed prediction, not a skipped item.
            candidate = None
            extractor_errors.append({"id": item.narration_id, "error": type(error).__name__})
        predicted = candidate is not None
        if predicted:
            methods.add(candidate.extraction_method)
        if predicted and item.contains_supplication:
            tp.append(item.narration_id)
        elif predicted:
            fp.append(item.narration_id)
        elif item.contains_supplication:
            fn.append(item.narration_id)
        else:
            tn.append(item.narration_id)
        if not (predicted and item.contains_supplication):
            continue

        if item.acceptable_excerpts:
            excerpt_scored += 1
            proposed = (candidate.excerpt or "").strip()
            gold = [excerpt.strip() for excerpt in item.acceptable_excerpts]
            exact = proposed in gold
            normalized = bool(proposed) and normalized_arabic(proposed) in {normalized_arabic(g) for g in gold}
            excerpt_exact += exact
            excerpt_normalized += normalized
            if not exact:
                excerpt_mismatches.append(item.narration_id)
        if item.categories is not None:
            predicted_topics, gold_topics = set(candidate.categories), set(item.categories)
            category_items += 1
            category_hits += len(predicted_topics & gold_topics)
            category_predicted += len(predicted_topics)
            category_labeled += len(gold_topics)

    precision = ratio(len(tp), len(tp) + len(fp))
    recall = ratio(len(tp), len(tp) + len(fn))
    enough_categories = category_items >= MIN_CATEGORY_ITEMS
    return {
        "extraction_method": ", ".join(sorted(methods)) or "no proposals",
        "item_count": len(dataset.items),
        "positives_labeled": len(tp) + len(fn),
        "negatives_labeled": len(fp) + len(tn),
        "true_positives": len(tp), "false_positives": len(fp),
        "false_negatives": len(fn), "true_negatives": len(tn),
        "precision": precision, "recall": recall, "f1": f1_score(precision, recall),
        "excerpt_items_scored": excerpt_scored,
        "excerpt_exact_accuracy": ratio(excerpt_exact, excerpt_scored),
        "excerpt_normalized_accuracy": ratio(excerpt_normalized, excerpt_scored),
        "category_items_scored": category_items,
        "category_precision": ratio(category_hits, category_predicted) if enough_categories else None,
        "category_recall": ratio(category_hits, category_labeled) if enough_categories else None,
        "category_note": None if enough_categories else
            f"Not measured: {category_items} true positive(s) with category labels; need {MIN_CATEGORY_ITEMS}.",
        "small_sample": len(dataset.items) < SMALL_SAMPLE,
        "false_positive_ids": fp, "false_negative_ids": fn,
        "excerpt_mismatch_ids": excerpt_mismatches, "extractor_errors": extractor_errors,
    }


def record_evaluation(db, dataset, sha256, results):
    ensure_schema(db)
    db.execute(
        """INSERT INTO evaluation_runs (evaluated_at, dataset_name, dataset_kind, dataset_sha256,
           extraction_method, item_count, results) VALUES (?, ?, ?, ?, ?, ?, ?)""",
        (utc_now(), dataset.name, dataset.kind, sha256, results["extraction_method"],
         results["item_count"], json.dumps(results, ensure_ascii=False)),
    )
