"""Provider-neutral scientific literature search with bounded, failure-isolated adapters.

No user-supplied URLs are fetched. Provider responses are normalized and treated
as untrusted metadata; a search result is not proof of scientific validity.
"""
from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any, Callable

MAX_RESULTS = 20
TIMEOUT_SECONDS = 12
USER_AGENT = "SpaceMind-Research/1.0 (literature discovery)"


class LiteratureSearchError(RuntimeError):
    """Raised when a literature query is invalid or all requested providers fail."""


def _query(value: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > 500:
        raise LiteratureSearchError("Enter a research query between 1 and 500 characters.")
    return value.strip()


def _limit(value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= MAX_RESULTS:
        raise LiteratureSearchError(f"Result limit must be between 1 and {MAX_RESULTS}.")
    return value


def _request(url: str, *, headers: dict[str, str] | None = None) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            body = response.read(4 * 1024 * 1024 + 1)
            if len(body) > 4 * 1024 * 1024:
                raise LiteratureSearchError("Provider response exceeded the 4 MiB limit.")
            return body
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise LiteratureSearchError("A literature provider could not be reached.") from exc


def _clean_text(value: Any, maximum: int = 12_000) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"\\s+", " ", value).strip()[:maximum]


def _normalize(provider: str, identifier: str, item: dict[str, Any]) -> dict[str, Any]:
    title = _clean_text(item.get("title"), 1000)
    if not title:
        return {}
    authors = item.get("authors") or []
    if not isinstance(authors, list):
        authors = []
    year = item.get("year")
    if isinstance(year, bool) or not isinstance(year, int) or not 1600 <= year <= 2200:
        year = None
    return {
        "provider": provider,
        "provider_id": str(identifier)[:300],
        "title": title,
        "authors": [_clean_text(a, 200) for a in authors[:100] if isinstance(a, str)],
        "year": year,
        "abstract": _clean_text(item.get("abstract")),
        "doi": _clean_text(item.get("doi"), 200) or None,
        "url": _clean_text(item.get("url"), 2000) or None,
        "retrieved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def search_arxiv(query: str, limit: int = 10) -> list[dict[str, Any]]:
    query, limit = _query(query), _limit(limit)
    params = urllib.parse.urlencode({"search_query": f"all:{query}", "start": 0, "max_results": limit, "sortBy": "relevance"})
    root = ET.fromstring(_request("https://export.arxiv.org/api/query?" + params))
    ns = {"a": "http://www.w3.org/2005/Atom"}
    results = []
    for entry in root.findall("a:entry", ns):
        identifier = _clean_text(entry.findtext("a:id", default="", namespaces=ns), 300)
        authors = [x.findtext("a:name", default="", namespaces=ns) for x in entry.findall("a:author", ns)]
        published = entry.findtext("a:published", default="", namespaces=ns)
        year_match = re.match(r"(\\d{4})", published)
        result = _normalize("arxiv", identifier, {
            "title": entry.findtext("a:title", default="", namespaces=ns),
            "authors": authors,
            "year": int(year_match.group(1)) if year_match else None,
            "abstract": entry.findtext("a:summary", default="", namespaces=ns),
            "url": identifier,
        })
        if result:
            results.append(result)
    return results


def search_semantic_scholar(query: str, limit: int = 10, api_key: str | None = None) -> list[dict[str, Any]]:
    query, limit = _query(query), _limit(limit)
    params = urllib.parse.urlencode({"query": query, "limit": limit, "fields": "title,authors,year,abstract,externalIds,openAccessPdf"})
    headers = {"x-api-key": api_key} if api_key else {}
    payload = json.loads(_request("https://api.semanticscholar.org/graph/v1/paper/search?" + params, headers=headers))
    results = []
    for item in payload.get("data", []) if isinstance(payload, dict) else []:
        if not isinstance(item, dict):
            continue
        external = item.get("externalIds") or {}
        pdf = item.get("openAccessPdf") or {}
        result = _normalize("semantic_scholar", item.get("paperId", ""), {
            "title": item.get("title"), "authors": [a.get("name", "") for a in item.get("authors", []) if isinstance(a, dict)],
            "year": item.get("year"), "abstract": item.get("abstract"), "doi": external.get("DOI"),
            "url": pdf.get("url") or ("https://www.semanticscholar.org/paper/" + str(item.get("paperId", ""))),
        })
        if result:
            results.append(result)
    return results


def search_nasa_ads(query: str, limit: int = 10, api_token: str | None = None) -> list[dict[str, Any]]:
    query, limit = _query(query), _limit(limit)
    if not api_token:
        raise LiteratureSearchError("NASA ADS requires a configured API token.")
    params = urllib.parse.urlencode({"q": query, "rows": limit, "fl": "bibcode,title,author,year,abstract,doi"})
    payload = json.loads(_request("https://api.adsabs.harvard.edu/v1/search/query?" + params, headers={"Authorization": "Bearer " + api_token}))
    docs = payload.get("response", {}).get("docs", []) if isinstance(payload, dict) else []
    results = []
    for item in docs:
        if not isinstance(item, dict):
            continue
        title = item.get("title") or []
        doi = item.get("doi") or []
        result = _normalize("nasa_ads", item.get("bibcode", ""), {
            "title": title[0] if title else "", "authors": item.get("author", []), "year": int(item["year"]) if str(item.get("year", "")).isdigit() else None,
            "abstract": item.get("abstract"), "doi": doi[0] if doi else None,
            "url": "https://ui.adsabs.harvard.edu/abs/" + str(item.get("bibcode", "")),
        })
        if result:
            results.append(result)
    return results


def search_nasa_ntrs(query: str, limit: int = 10) -> list[dict[str, Any]]:
    query, limit = _query(query), _limit(limit)
    body = json.dumps({"q": query, "page": 0, "pageSize": limit, "sort": "relevance"}).encode()
    request = urllib.request.Request(
        "https://ntrs.nasa.gov/api/citations/search",
        data=body,
        headers={"User-Agent": USER_AGENT, "Content-Type": "application/json", "Accept": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            raw = response.read(4 * 1024 * 1024 + 1)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise LiteratureSearchError("NASA NTRS could not be reached.") from exc
    if len(raw) > 4 * 1024 * 1024:
        raise LiteratureSearchError("NASA NTRS response exceeded the 4 MiB limit.")
    payload = json.loads(raw)
    items = payload.get("results", payload.get("items", [])) if isinstance(payload, dict) else []
    results = []
    for item in items[:limit]:
        if not isinstance(item, dict):
            continue
        identifier = str(item.get("id") or item.get("citationId") or "")
        result = _normalize("nasa_ntrs", identifier, {
            "title": item.get("title"), "authors": item.get("authors", []),
            "year": item.get("publicationDate")[:4] if isinstance(item.get("publicationDate"), str) and item.get("publicationDate")[:4].isdigit() else item.get("year"),
            "abstract": item.get("abstract"), "url": "https://ntrs.nasa.gov/citations/" + identifier if identifier else None,
        })
        if result:
            results.append(result)
    return results


def deduplicate_papers(papers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Deduplicate cross-provider records by DOI, normalized title, or provider ID."""
    unique: dict[str, dict[str, Any]] = {}
    for paper in papers:
        doi = _clean_text(paper.get("doi", "")).casefold().removeprefix("https://doi.org/")
        title = re.sub(r"[^a-z0-9]+", " ", _clean_text(paper.get("title", "")).casefold()).strip()
        provider_id = _clean_text(paper.get("provider_id", "")).casefold()
        key = "doi:" + doi if doi else ("title:" + title if title else "id:" + paper.get("provider", "") + ":" + provider_id)
        if key not in unique:
            unique[key] = paper
        else:
            existing = unique[key]
            for field in ("abstract", "url", "doi", "authors", "year"):
                if not existing.get(field) and paper.get(field):
                    existing[field] = paper[field]
            existing["provider_sources"] = sorted(set(existing.get("provider_sources", [existing.get("provider")]) + [paper.get("provider")]))
    return list(unique.values())


def search_literature(query: str, *, limit: int = 10, providers: list[str] | None = None, env: dict[str, str] | None = None) -> dict[str, Any]:
    """Search selected providers independently; preserve partial results and provider failures."""
    query, limit = _query(query), _limit(limit)
    env = env or {}
    adapters: dict[str, Callable[[], list[dict[str, Any]]]] = {
        "arxiv": lambda: search_arxiv(query, limit),
        "semantic_scholar": lambda: search_semantic_scholar(query, limit, env.get("SEMANTIC_SCHOLAR_API_KEY")),
        "nasa_ads": lambda: search_nasa_ads(query, limit, env.get("NASA_ADS_API_TOKEN")),
        "nasa_ntrs": lambda: search_nasa_ntrs(query, limit),
    }
    selected = providers or ["arxiv", "semantic_scholar", "nasa_ads", "nasa_ntrs"]
    if not isinstance(selected, list) or not selected or any(name not in adapters for name in selected):
        raise LiteratureSearchError("Choose one or more supported literature providers.")
    results, failures = [], []
    for name in dict.fromkeys(selected):
        try:
            results.extend(adapters[name]())
        except Exception as exc:
            failures.append({"provider": name, "error": str(exc)[:300]})
    papers = deduplicate_papers(results)
    if not papers and failures:
        raise LiteratureSearchError("All selected literature providers failed: " + "; ".join(x["provider"] for x in failures))
    return {
        "schema": "spacemind.literature-search.v1",
        "query": query,
        "providers_requested": list(dict.fromkeys(selected)),
        "providers_failed": failures,
        "papers": papers[:limit * len(selected)],
        "result_count": len(papers),
        "limitations": ["Provider coverage and metadata vary.", "Search results are not peer-reviewed quality assessments.", "Deduplication uses DOI or normalized title and can merge distinct works with identical titles."],
    }
