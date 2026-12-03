"""Authorized narration sources: the official Sunnah.com API and licensed datasets.

Both classes implement the SourceProvider protocol in discovery.py:
discover(offset, limit) returns keys, retrieve(key) returns a Narration.

Sunnah.com API facts (from the official OpenAPI spec, sunnah-com/api spec.v1.yml):
  * Base URL https://api.sunnah.com/v1/, key sent in the X-API-Key header.
  * Keys are granted on request through a GitHub issue; each key has its own
    per-second and per-day limits, which are not published.
  * GET /hadiths?collection=NAME&limit=N&page=P lists hadiths ordered by
    englishURN (limit max 100). Each hadith has collection, hadithNumber and
    hadith[] entries per language with body and grades.
Nothing here scrapes web pages; only that documented endpoint is called.
"""
from html.parser import HTMLParser
import json
import os
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from time import monotonic, sleep
from urllib.request import Request, urlopen


from discovery import FixtureProvider, SourceFailure
from records import Narration

SUNNAH_BASE_URL = "https://api.sunnah.com/v1/"
SUNNAH_COLLECTIONS = ("bukhari", "muslim")
# Small pages keep each request cheap; a five-narration batch needs one or two.
PAGE_SIZE = 5
# Live batches are capped while the pipeline is new, to protect API quotas and cost.
LIVE_BATCH_MAX = 5
TIMEOUT_SECONDS = 15.0


class _TextOnly(HTMLParser):
    """Collect the text of an HTML fragment. Tags become line breaks; text is untouched."""

    BLOCKS = {"p", "br", "div", "li"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in self.BLOCKS:
            self.parts.append("\n")

    def handle_data(self, data):
        self.parts.append(data)


def strip_markup(body):
    """Remove HTML tags only. Every Arabic letter, mark and punctuation character is kept.

    The Sunnah.com API serves bodies as HTML fragments. Ijabah stores the text
    without web formatting (as the pilot records do) so that an excerpt can be
    matched character for character against what the reviewer reads.
    """
    if "<" not in body and "&" not in body:
        return body.strip()
    parser = _TextOnly()
    parser.feed(body)
    parser.close()
    lines = [line.strip() for line in "".join(parser.parts).split("\n")]
    return "\n".join(line for line in lines if line)


def default_fetch(url, headers, timeout):
    """Make one HTTPS GET. Returns (status, headers, body bytes)."""
    request = Request(url, headers=headers, method="GET")
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, dict(response.headers), response.read()
    except HTTPError as error:
        return error.code, dict(error.headers or {}), error.read() if error.fp else b""


class SunnahApiProvider:
    """Retrieve Bukhari or Muslim narrations from the official Sunnah.com API.

    Keys are positions in the collection's englishURN order, so a stored
    position (the discovery cursor) resumes exactly where the last run stopped.
    """

    # run_batch's SourceRequests only handles retries here; the spacing between
    # real HTTP requests is enforced in _get, so reading a narration that is
    # already cached from a page never waits.
    min_interval = 0.0
    DEFAULT_REQUEST_INTERVAL = 1.0

    def __init__(self, collection, *, api_key=None, fetch=default_fetch, base_url=SUNNAH_BASE_URL,
                 timeout=TIMEOUT_SECONDS, request_interval=None, wait=sleep, clock=monotonic):
        if collection not in SUNNAH_COLLECTIONS:
            raise ValueError(f"Choose a collection from: {', '.join(SUNNAH_COLLECTIONS)}.")
        key = api_key if api_key is not None else os.environ.get("SUNNAH_API_KEY", "")
        if not key.strip():
            raise ValueError("Set the SUNNAH_API_KEY environment variable to your Sunnah.com API key.")
        self.collection = collection
        self.name = "sunnah-api"
        self._key = key.strip()
        self._fetch = fetch
        self._base = base_url.rstrip("/") + "/"
        self._timeout = timeout
        if request_interval is None:
            request_interval = float(os.environ.get("SUNNAH_MIN_INTERVAL_SECONDS", self.DEFAULT_REQUEST_INTERVAL))
        self.request_interval = max(0.0, request_interval)
        self._wait, self._clock, self._next_request = wait, clock, None
        self.requests_made = 0
        self._cache = {}

    def __repr__(self):  # Never show the key, even in a traceback or debugger.
        return f"SunnahApiProvider(collection={self.collection!r})"

    def _get(self, params):
        url = f"{self._base}hadiths?{urlencode(params)}"
        if self._next_request is not None and self._next_request > self._clock():
            self._wait(self._next_request - self._clock())  # stay under the per-second limit
        self._next_request = self._clock() + self.request_interval
        self.requests_made += 1
        try:
            status, headers, body = self._fetch(
                url, {"X-API-Key": self._key, "Accept": "application/json"}, self._timeout)
        except (URLError, TimeoutError, OSError) as error:
            raise SourceFailure(f"Sunnah.com did not respond ({type(error).__name__}).", retry_after=2) from None
        if status in (401, 403):
            raise SourceFailure("Sunnah.com rejected the API key (check SUNNAH_API_KEY).")
        if status == 429:
            raise SourceFailure("Sunnah.com rate limit reached.", retry_after=retry_after(headers, 60))
        if status >= 500:
            raise SourceFailure(f"Sunnah.com server error {status}.", retry_after=retry_after(headers, 2))
        if status != 200:
            raise SourceFailure(f"Sunnah.com returned HTTP {status}.")
        try:
            payload = json.loads(body.decode("utf-8"))
            data = payload["data"]
            if not isinstance(data, list):
                raise ValueError
        except (ValueError, KeyError, TypeError, UnicodeDecodeError):
            raise SourceFailure("Sunnah.com returned an unexpected response format.") from None
        return payload

    def discover(self, offset, limit):
        """List up to `limit` positions starting at `offset`, caching each hadith."""
        keys = []
        position = offset
        while len(keys) < limit:
            page = position // PAGE_SIZE + 1           # API pages are numbered from 1
            first = (page - 1) * PAGE_SIZE              # position of the page's first row
            payload = self._get({"collection": self.collection, "limit": PAGE_SIZE, "page": page})
            rows = payload["data"]
            for index, row in enumerate(rows):
                self._cache[first + index] = row
            wanted = min(first + len(rows), position + limit - len(keys))
            taken = range(position, wanted)
            keys.extend(str(p) for p in taken)
            position += len(taken)
            if not taken or payload.get("next") is None:
                break                                   # end of the collection
        return keys

    def retrieve(self, key):
        try:
            row = self._cache[int(key)]
        except (KeyError, ValueError):
            raise SourceFailure("That narration was not part of the listed page.") from None
        return narration_from_api(row, self.collection)


def retry_after(headers, default):
    value = {k.lower(): v for k, v in (headers or {}).items()}.get("retry-after")
    try:
        return max(0.0, float(value))
    except (TypeError, ValueError):
        return default


def narration_from_api(row, collection):
    """Map one documented Hadith object to a Narration. Raises ValidationError if unusable."""
    if not isinstance(row, dict):
        raise SourceFailure("A hadith entry was not an object.")
    number = str(row.get("hadithNumber", "")).strip()
    arabic = next((entry.get("body", "") for entry in row.get("hadith") or []
                   if isinstance(entry, dict) and entry.get("lang") == "ar"), "")
    if row.get("collection") not in (None, collection):
        raise SourceFailure("The API returned a hadith from a different collection.")
    return Narration.model_validate({
        "collection": collection,
        "reference": number,
        "source_url": f"https://sunnah.com/{collection}:{number}",
        "source_arabic": strip_markup(arabic or ""),
    })


class DatasetProvider(FixtureProvider):
    """Read narrations from a local dataset you are licensed to use (for example an
    offline export supplied by Sunnah.com). Same JSON shape as pilot.json's source
    fields: a list of {collection, reference, source_url, source_arabic}.

    Unlike the development fixture, a dataset counts as real-world data in metrics.
    """

    def __init__(self, path, name):
        if not name or not name.replace("-", "").replace("_", "").isalnum():
            raise ValueError("Give the dataset a short name using letters, digits, - or _.")
        super().__init__(path)
        self.name = f"dataset:{name}"
        self.requests_made = 0
