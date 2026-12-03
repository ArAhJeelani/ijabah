"""Optional Claude-assisted extraction of supplications from retrieved narrations.

Claude reads one narration and returns a structured *proposal*: whether it
contains a supplication, the exact Arabic span, and draft title, topics and
English explanation. Everything it returns is treated as an unverified
suggestion for the human reviewer:

* Only the narration's collection, reference and Arabic text are sent. No user
  data, reviewer names, notes or app content leave this machine.
* Claude's reply has no fields for the narration text, reference or URL. Those
  are copied from the retrieved source by this code, so Claude cannot change them.
* The proposed excerpt must occur exactly once in the original Arabic. If it does
  not, the candidate is staged as needs_review with the excerpt left as Claude
  wrote it; nothing is silently repaired.
* Candidates go into the existing review queue. Approval still requires a
  manually verified record and an explicit human decision; publishing is unchanged.
"""
import json
import os

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from records import Category, DiscoveryCandidate, Narration

PROMPT_VERSION = "claude-structured-v1"
DEFAULT_MODEL = "claude-opus-5-5"
DEFAULT_EFFORT = "medium"
# Thinking tokens count as output, so leave room; a reply that hits this limit
# is recorded as a failed extraction, never staged half-finished.
MAX_OUTPUT_TOKENS = 8000
CATEGORIES = list(Category.__args__)

# USD per million tokens: (input, output, 5-minute cache write, cache read).
# Source: https://platform.claude.com/docs/en/about-claude/pricing, checked 2026-12-02.
# Override input/output with IJABAH_CLAUDE_PRICE_INPUT / IJABAH_CLAUDE_PRICE_OUTPUT.
PRICES_USD_PER_MTOK = {
    "claude-opus-5-5": (4.00, 20.00, 5.00, 0.20),
    "claude-sonnet-5-5": (2.00, 10.00, 2.50, 0.10),
    "claude-haiku-5-5": (0.10, 0.50, 0.125, 0.01),  # prompts up to 100,000 tokens
}
PRICING_SOURCE = "Anthropic pricing page, checked 2026-12-02"
HAIKU_LONG_PROMPT = 100_000

SYSTEM_PROMPT = """You help a human researcher find supplications (du'a) inside authentic hadith narrations for the Ijabah app. A qualified human reviews and verifies everything you propose before anything is published, so mark anything you are unsure of.

You receive one narration: its collection, its reference and its full Arabic text. Decide whether the narration contains a supplication: words addressed to Allah asking, seeking refuge, praising or thanking, that a person could recite. Narrative mentions of praying without the words, and statements about virtues without an invocation, do not count.

If it does, copy the supplication's Arabic words into "excerpt" exactly as they appear in the narration: same letters, diacritics, spacing and punctuation, one contiguous span, no added or removed characters, no quotation marks that are not in the span. Choose the span that a person would recite. If more than one separate supplication appears, choose the main one and say so in "uncertainties".

Then suggest a short English "title", one to three "categories" from the allowed list (most relevant first), and a one- or two-sentence "unverified_english_explanation" of what the supplication asks for. The explanation is a draft for the reviewer, not a translation.

Rules:
- Use only the narration you were given. Do not add references, chains, grades, authenticity claims, translations from other sources or scholarly opinions.
- If you are unsure about the span, the meaning, the speaker or the topic, keep your best proposal and describe the doubt in "uncertainties".
- If the narration contains no supplication, set contains_supplication to false, leave excerpt, title and explanation empty and categories empty."""

OUTPUT_SCHEMA = {
    "type": "object",
    "properties": {
        "contains_supplication": {"type": "boolean"},
        "excerpt": {"type": "string"},
        "title": {"type": "string"},
        "categories": {"type": "array", "items": {"type": "string", "enum": CATEGORIES}},
        "unverified_english_explanation": {"type": "string"},
        "uncertainties": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["contains_supplication", "excerpt", "title", "categories",
                 "unverified_english_explanation", "uncertainties"],
    "additionalProperties": False,
}


class ClaudeProposal(BaseModel):
    """What Claude may return. Note there are no source fields to overwrite."""

    model_config = ConfigDict(extra="forbid")

    contains_supplication: bool
    excerpt: str = Field(max_length=5000)
    title: str = Field(max_length=200)
    categories: list[Category] = Field(max_length=5)
    unverified_english_explanation: str = Field(max_length=2000)
    uncertainties: list[str] = Field(max_length=10)


class ClaudeUnavailable(RuntimeError):
    """The API cannot be used right now (credentials, model, network, quota).

    Raised to stop the whole batch: retrying the next narration would fail the
    same way. The run is recorded as interrupted and nothing from it is staged.
    """


def price_for(model):
    env_in, env_out = os.environ.get("IJABAH_CLAUDE_PRICE_INPUT"), os.environ.get("IJABAH_CLAUDE_PRICE_OUTPUT")
    table = PRICES_USD_PER_MTOK.get(model)
    if env_in and env_out:
        cache_write, cache_read = (table[2], table[3]) if table else (None, None)
        return (float(env_in), float(env_out), cache_write, cache_read), "configured via environment"
    return (table, PRICING_SOURCE) if table else (None, None)


def estimate_cost(model, usage):
    """USD cost from reported usage, or None when no verified price is known."""
    prices, _ = price_for(model)
    if prices is None:
        return None
    input_price, output_price, write_price, read_price = prices
    total_prompt = usage["input_tokens"] + usage["cache_creation_input_tokens"] + usage["cache_read_input_tokens"]
    if model == "claude-haiku-5-5" and total_prompt > HAIKU_LONG_PROMPT:
        return None  # long-prompt Haiku rates are not in the table
    cached = usage["cache_creation_input_tokens"] or usage["cache_read_input_tokens"]
    if cached and (write_price is None or read_price is None):
        return None
    return (usage["input_tokens"] * input_price + usage["output_tokens"] * output_price
            + usage["cache_creation_input_tokens"] * (write_price or 0)
            + usage["cache_read_input_tokens"] * (read_price or 0)) / 1_000_000


def max_output_cost(model):
    prices, _ = price_for(model)
    return None if prices is None else MAX_OUTPUT_TOKENS * prices[1] / 1_000_000


def usage_of(response):
    usage = getattr(response, "usage", None)
    return {key: int(getattr(usage, key, 0) or 0) for key in
            ("input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")}


def user_message(narration: Narration):
    return json.dumps({"collection": narration.collection, "reference": narration.reference,
                       "narration_arabic": narration.source_arabic}, ensure_ascii=False)


class ClaudeExtractor:
    """Callable matching discovery.Extractor: (narration, provider, retrieved_at) -> candidate | None."""

    def __init__(self, client=None, *, model=None, effort=None, on_call=None, fallbacks=True):
        self.model = model or os.environ.get("IJABAH_CLAUDE_MODEL") or DEFAULT_MODEL
        self.effort = effort or os.environ.get("IJABAH_CLAUDE_EFFORT") or DEFAULT_EFFORT
        if self.effort not in {"low", "medium", "high", "xhigh", "max"}:
            raise ValueError("Claude effort must be low, medium, high, xhigh or max.")
        self.fallbacks = fallbacks
        self.on_call = on_call or (lambda call: None)
        if client is None:
            if not os.environ.get("ANTHROPIC_API_KEY", "").strip():
                raise ValueError("Set the ANTHROPIC_API_KEY environment variable to use Claude extraction.")
            import anthropic  # Imported here so rule-based runs never need the SDK.
            client = anthropic.Anthropic()
        self.client = client

    def request(self, narration):
        params = {
            "model": self.model,
            "max_tokens": MAX_OUTPUT_TOKENS,
            "system": SYSTEM_PROMPT,
            "messages": [{"role": "user", "content": user_message(narration)}],
            "output_config": {"effort": self.effort,
                              "format": {"type": "json_schema", "schema": OUTPUT_SCHEMA}},
        }
        if self.fallbacks:
            # On a safety-classifier refusal, the API retries the request on a
            # fallback model inside the same call. response.model shows who answered.
            return self.client.beta.messages.create(
                betas=["server-side-fallback-2026-07-01"], fallbacks="default", **params)
        return self.client.messages.create(**params)

    def __call__(self, narration, provider, retrieved_at):
        call = {"narration_id": narration.id, "model_requested": self.model, "model_served": None,
                "request_id": None, "outcome": "api_error", "input_tokens": 0, "output_tokens": 0,
                "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0, "cost_usd": None,
                "pricing_source": None}
        try:
            response = self.request(narration)
        except Exception as error:
            self.on_call(call)
            raise ClaudeUnavailable(describe_api_error(error)) from None

        served = getattr(response, "model", None) or self.model
        call.update(usage_of(response), model_served=served,
                    request_id=getattr(response, "_request_id", None))
        call["cost_usd"] = estimate_cost(served, call)
        call["pricing_source"] = price_for(served)[1] if call["cost_usd"] is not None else None
        try:
            proposal = parse_response(response)
            call["outcome"] = "ok"
        except ValueError as error:
            call["outcome"] = getattr(error, "outcome", "malformed")
            raise
        finally:
            self.on_call(call)

        if not proposal.contains_supplication:
            return None
        return to_candidate(proposal, narration, provider, retrieved_at, served)


def describe_api_error(error):
    """Short, credential-free description of an SDK error, without importing the SDK eagerly."""
    name = type(error).__name__
    hints = {
        "AuthenticationError": "Claude rejected the API key (check ANTHROPIC_API_KEY).",
        "PermissionDeniedError": "This API key cannot use the requested model or feature.",
        "NotFoundError": "Unknown Claude model. Check --claude-model or IJABAH_CLAUDE_MODEL.",
        "RateLimitError": "Claude rate limit reached after the SDK's automatic retries. Try later.",
        "BadRequestError": "Claude rejected the request (check the model ID and effort setting).",
        "APIConnectionError": "Could not reach the Claude API (network problem).",
        "APITimeoutError": "The Claude API timed out after automatic retries.",
        "InternalServerError": "The Claude API had a server error after automatic retries.",
    }
    request_id = getattr(error, "request_id", None)
    suffix = f" (request id {request_id})" if request_id else ""
    return hints.get(name, f"Claude request failed ({name}).") + suffix


class ExtractionRejected(ValueError):
    def __init__(self, message, outcome):
        super().__init__(message)
        self.outcome = outcome


def parse_response(response):
    """Validate Claude's reply. Raises ExtractionRejected for anything unusable."""
    if response.stop_reason == "refusal":
        raise ExtractionRejected("Claude declined to process this narration.", "refusal")
    if response.stop_reason == "max_tokens":
        raise ExtractionRejected("Claude's reply was cut off at the output limit.", "max_tokens")
    text = next((block.text for block in response.content if getattr(block, "type", None) == "text"), None)
    if text is None:
        raise ExtractionRejected("Claude's reply contained no JSON text.", "malformed")
    try:
        return ClaudeProposal.model_validate_json(text)
    except ValidationError as error:
        fields = "; ".join(f"{'.'.join(map(str, item['loc'])) or 'reply'}: {item['msg']}"
                           for item in error.errors(include_input=False, include_url=False))
        raise ExtractionRejected(f"Claude returned malformed JSON ({fields}).", "malformed") from None


def to_candidate(proposal, narration, provider, retrieved_at, served_model):
    excerpt = proposal.excerpt
    occurrences = narration.source_arabic.count(excerpt) if excerpt else 0
    notes = [
        f"AI-generated proposal ({served_model}). The title, topics and explanation are "
        "unverified suggestions; check every field against the source.",
        "Confirm the source wording, speaker, context, suggested topics, and reuse rights.",
    ]
    if not excerpt:
        notes.append("Claude said this is a supplication but proposed no excerpt.")
    elif occurrences == 0:
        notes.append("Claude's excerpt does not appear in the original narration; it was not changed.")
    elif occurrences > 1:
        notes.append("Claude's excerpt appears more than once in the narration, so the span is ambiguous.")
    notes += [f"Claude: {item}" for item in proposal.uncertainties if item.strip()]
    return DiscoveryCandidate(
        **narration.model_dump(),
        retrieved_at=retrieved_at,
        source_provider=provider,
        extraction_method=f"{PROMPT_VERSION} ({served_model})",
        title=proposal.title.strip() or "Possible supplication",
        excerpt=excerpt or None,
        categories=proposal.categories,
        context="Proposed by Claude from the retrieved narration. Unverified; confirm the speaker and occasion.",
        unverified_english_explanation=(proposal.unverified_english_explanation.strip()
                                        or "No explanation was proposed."),
        uncertainties=notes,
    )


def preview(model=None, effort=None, limit=5):
    model = model or os.environ.get("IJABAH_CLAUDE_MODEL") or DEFAULT_MODEL
    prices, source = price_for(model)
    bound = max_output_cost(model)
    return {
        "model": model,
        "effort": effort or os.environ.get("IJABAH_CLAUDE_EFFORT") or DEFAULT_EFFORT,
        "max_requests": limit,
        "max_output_tokens_per_request": MAX_OUTPUT_TOKENS,
        "price_usd_per_mtok": None if prices is None else {"input": prices[0], "output": prices[1]},
        "pricing_source": source,
        "worst_case_output_cost_usd": None if bound is None else round(bound * limit, 4),
        "note": "Worst case assumes every request uses the full output limit; typical replies are far "
                "smaller. Input adds roughly the narration length (a few thousand tokens at most).",
    }


