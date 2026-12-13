"""Structured records for inaccessible scientific sources.

Never fabricates paper content. Distinguishes provider failures, missing
metadata, empty PDF extraction, and unavailable full text.
"""
from __future__ import annotations

import re
import time
from typing import Any

SCHEMA = "spacemind.inaccessible-source.v1"
RETRIEVAL_STATUSES = {
    "provider_failure",
    "not_found",
    "paywalled",
    "forbidden",
    "timeout",
    "unsupported_format",
    "empty_full_text",
    "empty_pdf_extraction",
    "missing_metadata",
}


class InaccessibleSourceError(ValueError):
    """Raised when an inaccessible-source record is malformed."""


def _clean_text(value: Any, maximum: int = 12_000) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value).strip()[:maximum]


def inaccessible_source_record(
    *,
    retrieval_status: str,
    failure_reason: str,
    doi: str | None = None,
    title: str | None = None,
    provider: str | None = None,
    provider_id: str | None = None,
    url: str | None = None,
    retrieved_at: str | None = None,
    details: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Record an inaccessible paper source without fabricating content."""
    if retrieval_status not in RETRIEVAL_STATUSES:
        raise InaccessibleSourceError(
            "retrieval_status must be one of: " + ", ".join(sorted(RETRIEVAL_STATUSES))
        )
    if not isinstance(failure_reason, str) or not failure_reason.strip() or len(failure_reason) > 1000:
        raise InaccessibleSourceError("A failure reason between 1 and 1000 characters is required.")
    record: dict[str, Any] = {
        "schema": SCHEMA,
        "retrieval_status": retrieval_status,
        "failure_reason": failure_reason.strip(),
        "doi": _clean_text(doi, 200) or None if doi is not None else None,
        "title": _clean_text(title, 1000) or None if title is not None else None,
        "provider": _clean_text(provider, 100) or None if provider is not None else None,
        "provider_id": _clean_text(provider_id, 300) or None if provider_id is not None else None,
        "url": _clean_text(url, 2000) or None if url is not None else None,
        "retrieved_at": retrieved_at or time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "content_fabricated": False,
        "limitations": [
            "This record documents retrieval failure; it is not a paper abstract or finding.",
            "No title, abstract, methods, or conclusions are inferred for inaccessible sources.",
        ],
    }
    if details is not None:
        if not isinstance(details, dict) or len(details) > 20:
            raise InaccessibleSourceError("details must be an object with at most 20 fields.")
        record["details"] = details
    if retrieval_status in {"empty_pdf_extraction"}:
        record["access_category"] = "empty_pdf_extraction"
    elif retrieval_status in {"empty_full_text", "paywalled", "forbidden", "unsupported_format"}:
        record["access_category"] = "inaccessible_full_text"
    elif retrieval_status in {"missing_metadata"}:
        record["access_category"] = "missing_metadata"
    else:
        record["access_category"] = "provider_or_network_failure"
    return record
