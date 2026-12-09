"""Conservative, provenance-first validation primitives for scientific claims.

This module verifies that quoted evidence exists at a declared source location.
It deliberately does NOT infer semantic entailment, scientific truth, or novelty.
Claim statuses are supplied as explicit assessments and checked against minimum
provenance requirements; they are never inferred from citation counts alone.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Mapping
from urllib.parse import urlparse

VALIDITY_STATUSES = {"verified", "supported", "tentative", "contradicted", "unverified"}
EVIDENCE_RELATIONS = {"supports", "contradicts", "context"}
SOURCE_KINDS = {
    "peer_reviewed", "preprint", "official_dataset", "institutional",
    "review", "secondary_reporting", "unknown",
}
PUBLICATION_STATUSES = {"published", "preprint", "accepted", "unpublished", "unknown"}


class ValidityError(ValueError):
    """Raised when provenance or a claim assessment is incomplete or invalid."""


def _required_text(value: Any, field: str, maximum: int = 4000) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValidityError(f"{field} must be non-empty text of at most {maximum} characters.")
    return value.strip()


def _iso_datetime(value: Any, field: str) -> str:
    text = _required_text(value, field, 64)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise ValidityError(f"{field} must be an ISO-8601 timestamp.") from exc
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValidityError(f"{field} must include a timezone.")
    return text


def validate_source_record(source: Mapping[str, Any]) -> dict[str, Any]:
    """Validate source identity and provenance metadata; this is not a quality verdict."""
    if not isinstance(source, Mapping):
        raise ValidityError("source must be an object.")
    source_id = _required_text(source.get("source_id"), "source_id", 300)
    title = _required_text(source.get("title"), "title", 1000)
    kind = source.get("source_kind", "unknown")
    publication_status = source.get("publication_status", "unknown")
    if kind not in SOURCE_KINDS:
        raise ValidityError("source_kind is not supported.")
    if publication_status not in PUBLICATION_STATUSES:
        raise ValidityError("publication_status is not supported.")
    url = source.get("url")
    if url is not None:
        url = _required_text(url, "url", 2000)
        parsed = urlparse(url)
        if parsed.scheme != "https" or not parsed.netloc:
            raise ValidityError("Source URLs must be absolute HTTPS URLs.")
    doi = source.get("doi")
    if doi is not None:
        doi = _required_text(doi, "doi", 200)
        doi = re.sub(r"^https?://(dx\.)?doi\.org/", "", doi, flags=re.I)
        if not re.fullmatch(r"10\.\d{4,9}/\S+", doi, flags=re.I):
            raise ValidityError("doi must use the DOI registrant/suffix format.")
    retrieved_at = _iso_datetime(source.get("retrieved_at"), "retrieved_at")
    checksum = source.get("content_sha256")
    if checksum is not None and (
        not isinstance(checksum, str) or not re.fullmatch(r"[0-9a-f]{64}", checksum)
    ):
        raise ValidityError("content_sha256 must be a lowercase SHA-256 hex digest.")
    return {
        "source_id": source_id,
        "title": title,
        "source_kind": kind,
        "publication_status": publication_status,
        "url": url,
        "doi": doi,
        "retrieved_at": retrieved_at,
        "content_sha256": checksum,
    }


def verify_evidence_span(
    evidence: Mapping[str, Any],
    extracted_pages: Mapping[str, Mapping[int, str]],
) -> dict[str, Any]:
    """Verify a quotation against exact extracted page text and return canonical offsets.

    Page numbers are one-based. A successful result proves quote presence only;
    it does not prove that the quote logically supports the claim.
    """
    if not isinstance(evidence, Mapping):
        raise ValidityError("evidence must be an object.")
    source_id = _required_text(evidence.get("source_id"), "evidence.source_id", 300)
    page_number = evidence.get("page_number")
    if isinstance(page_number, bool) or not isinstance(page_number, int) or page_number < 1:
        raise ValidityError("evidence.page_number must be a positive one-based integer.")
    quote = _required_text(evidence.get("quote"), "evidence.quote", 2000)
    if len(quote) < 8:
        raise ValidityError("Evidence quotations must contain at least 8 characters.")
    relation = evidence.get("relation", "supports")
    if relation not in EVIDENCE_RELATIONS:
        raise ValidityError("evidence.relation must be supports, contradicts, or context.")
    pages = extracted_pages.get(source_id) if isinstance(extracted_pages, Mapping) else None
    if not isinstance(pages, Mapping) or page_number not in pages:
        raise ValidityError("Evidence source or referenced extracted page does not exist.")
    page_text = pages[page_number]
    if not isinstance(page_text, str):
        raise ValidityError("Extracted page text must be a string.")
    start = evidence.get("start_char")
    end = evidence.get("end_char")
    if (start is None) != (end is None):
        raise ValidityError("Evidence character offsets must be supplied together.")
    if start is None:
        start = page_text.casefold().find(quote.casefold())
        if start < 0:
            raise ValidityError("Evidence quotation was not found on its referenced page.")
        end = start + len(quote)
    else:
        if (
            isinstance(start, bool) or isinstance(end, bool)
            or not isinstance(start, int) or not isinstance(end, int)
            or start < 0 or end <= start or end > len(page_text)
        ):
            raise ValidityError("Evidence character offsets are outside the referenced page.")
        if page_text[start:end].casefold() != quote.casefold():
            raise ValidityError("Evidence quotation does not match its supplied character offsets.")
    return {
        "source_id": source_id,
        "page_number": page_number,
        "quote": quote,
        "relation": relation,
        "start_char": start,
        "end_char": end,
        "quote_match": True,
    }


def build_claim_record(
    claim_id: str,
    claim_text: str,
    evidence: list[Mapping[str, Any]],
    extracted_pages: Mapping[str, Mapping[int, str]],
    *,
    status: str = "unverified",
    assessment: Mapping[str, Any] | None = None,
    limitations: list[str] | None = None,
) -> dict[str, Any]:
    """Build a claim record after mechanical provenance checks.

    Status is an explicit human/validated-workflow assessment, not a model score.
    Non-unverified statuses require a recorded assessment rationale and assessor.
    """
    claim_id = _required_text(claim_id, "claim_id", 300)
    claim_text = _required_text(claim_text, "claim_text", 4000)
    if status not in VALIDITY_STATUSES:
        raise ValidityError("Unknown claim validity status.")
    if not isinstance(evidence, list) or len(evidence) > 100:
        raise ValidityError("evidence must be a list containing at most 100 spans.")
    verified_evidence = [verify_evidence_span(item, extracted_pages) for item in evidence]
    supporting = {item["source_id"] for item in verified_evidence if item["relation"] == "supports"}
    contradicting = {item["source_id"] for item in verified_evidence if item["relation"] == "contradicts"}

    decision = None
    if status != "unverified":
        if not isinstance(assessment, Mapping):
            raise ValidityError("Non-unverified statuses require an explicit assessment record.")
        decision = {
            "assessed_by": _required_text(assessment.get("assessed_by"), "assessment.assessed_by", 200),
            "assessed_at": _iso_datetime(assessment.get("assessed_at"), "assessment.assessed_at"),
            "basis": _required_text(assessment.get("basis"), "assessment.basis", 2000),
        }
        if status in {"tentative", "supported", "verified"} and not supporting:
            raise ValidityError(f"{status} claims require at least one supporting evidence source.")
        if status == "supported" and len(supporting) < 2:
            raise ValidityError("supported claims require supporting evidence from at least two distinct sources.")
        if status == "contradicted" and not contradicting:
            raise ValidityError("contradicted claims require at least one contradictory evidence source.")
        if status == "verified":
            method = _required_text(assessment.get("verification_method"), "assessment.verification_method", 500)
            reviewer = _required_text(assessment.get("reviewer"), "assessment.reviewer", 200)
            decision["verification_method"] = method
            decision["reviewer"] = reviewer

    if limitations is None:
        limitations = []
    if not isinstance(limitations, list) or len(limitations) > 50:
        raise ValidityError("limitations must be a list containing at most 50 items.")
    clean_limitations = [_required_text(item, "limitation", 1000) for item in limitations]
    return {
        "schema": "spacemind.claim-validity.v1",
        "claim_id": claim_id,
        "claim": claim_text,
        "status": status,
        "evidence": verified_evidence,
        "assessment": decision,
        "limitations": clean_limitations,
        "validity_notes": [
            "Quotation presence is not proof of semantic entailment.",
            "A source's publication status is not a guarantee that every claim in it is correct.",
            "Status reflects the recorded assessment and must not be interpreted as a calibrated probability.",
        ],
    }
