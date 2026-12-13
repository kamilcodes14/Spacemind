"""Validated paper-intelligence records and evidence-grounded comparison helpers.

LLM/provider orchestration is deliberately outside this module. It validates
structured output and requires source spans to refer to extracted page records.
Schema validity is not scientific verification.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass
from typing import Any


class PaperSchemaError(ValueError):
    """Raised when extracted paper metadata or evidence is malformed."""


_STOP = {
    "a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "with", "by",
    "is", "are", "was", "were", "be", "been", "this", "that", "these", "those",
    "we", "our", "their", "from", "as", "at", "it", "its",
}


def _text(value: Any, field: str, maximum: int = 20_000, required: bool = False) -> str | None:
    if value is None and not required:
        return None
    if not isinstance(value, str):
        raise PaperSchemaError(f"{field} must be text.")
    cleaned = value.strip()
    if required and not cleaned:
        raise PaperSchemaError(f"{field} is required.")
    if len(cleaned) > maximum:
        raise PaperSchemaError(f"{field} exceeds {maximum} characters.")
    return cleaned or None


def _tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", text.casefold()) if t not in _STOP and len(t) > 2}


def _claim_supported_by_quote(claim: str, quote: str) -> bool:
    """Require overlapping content tokens so unrelated page quotes cannot support a claim."""
    ct, qt = _tokens(claim), _tokens(quote)
    if not ct or not qt:
        return False
    need = 1 if len(ct) <= 3 else max(1, len(ct) // 3)
    return len(ct & qt) >= need


@dataclass(frozen=True)
class EvidenceSpan:
    page_number: int
    section: str | None
    quote: str
    start_char: int | None = None
    end_char: int | None = None


def validate_extraction(payload: dict[str, Any], extracted_pages: list[dict[str, Any]]) -> dict[str, Any]:
    """Validate a provider extraction against page text already extracted from the PDF."""
    if not isinstance(payload, dict):
        raise PaperSchemaError("Extraction must be a JSON object.")
    if not isinstance(extracted_pages, list) or not extracted_pages:
        raise PaperSchemaError("Page extraction is required before evidence validation.")
    page_text = {}
    for page in extracted_pages:
        if not isinstance(page, dict) or not isinstance(page.get("page_number"), int):
            raise PaperSchemaError("Each extracted page must have an integer page_number.")
        if not isinstance(page.get("text"), str):
            raise PaperSchemaError("Each extracted page must have text.")
        page_text[page["page_number"]] = page["text"]

    metadata = payload.get("metadata", {})
    if not isinstance(metadata, dict):
        raise PaperSchemaError("metadata must be an object.")
    title = _text(metadata.get("title"), "metadata.title", 500, required=True)
    authors = metadata.get("authors", [])
    if not isinstance(authors, list) or len(authors) > 100:
        raise PaperSchemaError("metadata.authors must be an array of at most 100 names.")
    authors = [_text(author, "author", 200, required=True) for author in authors]
    doi = _text(metadata.get("doi"), "metadata.doi", 200)
    abstract = _text(metadata.get("abstract"), "metadata.abstract", 20_000)

    fields = ("objectives", "research_questions", "methods", "datasets", "findings",
              "limitations", "conclusions", "future_directions")
    structured: dict[str, list[str]] = {}
    for field in fields:
        values = payload.get(field, [])
        if not isinstance(values, list) or len(values) > 100:
            raise PaperSchemaError(f"{field} must be an array of at most 100 entries.")
        structured[field] = [_text(item, field, 4000, required=True) for item in values]

    evidence_payload = payload.get("evidence", [])
    if not isinstance(evidence_payload, list) or len(evidence_payload) > 500:
        raise PaperSchemaError("evidence must be an array of at most 500 spans.")
    evidence = []
    for item in evidence_payload:
        if not isinstance(item, dict):
            raise PaperSchemaError("Each evidence span must be an object.")
        page = item.get("page_number")
        quote = _text(item.get("quote"), "evidence.quote", 2000, required=True)
        if not isinstance(page, int) or page not in page_text:
            raise PaperSchemaError("Evidence page_number does not exist in the extracted PDF.")
        if not quote or len(quote) < 8 or quote.casefold() not in page_text[page].casefold():
            raise PaperSchemaError("Evidence quote cannot be found in its referenced extracted page.")
        section = _text(item.get("section"), "evidence.section", 200)
        start = item.get("start_char")
        end = item.get("end_char")
        if (start is None) != (end is None):
            raise PaperSchemaError("Evidence character offsets must be provided together.")
        if start is not None:
            if not isinstance(start, int) or not isinstance(end, int) or start < 0 or end <= start:
                raise PaperSchemaError("Evidence character offsets are invalid.")
            if page_text[page][start:end].casefold() != quote.casefold():
                raise PaperSchemaError("Evidence character offsets do not match the quoted text.")
        evidence.append(asdict(EvidenceSpan(page, section, quote, start, end)))

    substantive = ("methods", "findings", "conclusions")
    claim_evidence = payload.get("claim_evidence", {})
    if claim_evidence is None:
        claim_evidence = {}
    if not isinstance(claim_evidence, dict):
        raise PaperSchemaError("claim_evidence must be an object mapping fields to per-claim evidence index lists.")

    claim_support: list[dict[str, Any]] = []
    for field in substantive:
        claims = structured.get(field, [])
        if not claims:
            continue
        per_claim = claim_evidence.get(field)
        if not isinstance(per_claim, list) or len(per_claim) != len(claims):
            raise PaperSchemaError(
                f"claim_evidence.{field} must be a list of length {len(claims)} "
                f"(one evidence-index list per claim)."
            )
        for claim_index, (claim_text, indices) in enumerate(zip(claims, per_claim)):
            if not isinstance(indices, list) or not indices:
                raise PaperSchemaError(
                    f"claim_evidence.{field}[{claim_index}] must be a non-empty list of evidence indices."
                )
            for idx in indices:
                if not isinstance(idx, int) or idx < 0 or idx >= len(evidence):
                    raise PaperSchemaError(
                        f"claim_evidence.{field}[{claim_index}] references invalid evidence index {idx!r}."
                    )
                quote = evidence[idx]["quote"]
                if not _claim_supported_by_quote(claim_text, quote):
                    raise PaperSchemaError(
                        f"Evidence index {idx} is unrelated to {field}[{claim_index}]; "
                        "a quote that appears in the paper cannot support an unrelated claim."
                    )
            claim_support.append({
                "field": field,
                "claim_index": claim_index,
                "claim": claim_text,
                "evidence_indices": indices,
                "supported": True,
            })

    return {
        "schema": "spacemind.paper-intelligence.v1",
        "metadata": {"title": title, "authors": authors, "doi": doi, "abstract": abstract},
        **structured,
        "evidence": evidence,
        "claim_support": claim_support,
        "validation": {
            "schema_valid": True,
            "evidence_span_count": len(evidence),
            "claims_have_per_claim_evidence": True,
            "scientifically_verified": False,
            "note": (
                "Each substantive claim references page-grounded evidence spans with token overlap. "
                "Schema validity and quote presence do not constitute scientific verification."
            ),
        },
        "limitations": [
            "Text extraction is not OCR; scanned image-only pages may yield no usable evidence.",
            "Tables, equations, and figure text are not reconstructed.",
            "Matching a quote on a page does not validate the scientific interpretation of a claim.",
            "Token-overlap relatedness is a conservative heuristic, not semantic understanding.",
            "This record is not a peer-reviewed assessment of correctness.",
        ],
    }


def compare_papers(papers: list[dict[str, Any]]) -> dict[str, Any]:
    """Create a deterministic comparison matrix from validated paper records."""
    if not isinstance(papers, list) or not 2 <= len(papers) <= 20:
        raise PaperSchemaError("Compare between 2 and 20 validated papers.")
    rows = []
    for paper in papers:
        if not isinstance(paper, dict) or paper.get("schema") != "spacemind.paper-intelligence.v1":
            raise PaperSchemaError("All inputs must be validated SpaceMind paper-intelligence records.")
        metadata = paper.get("metadata") or {}
        rows.append({
            "title": metadata.get("title"),
            "authors": metadata.get("authors", []),
            "objectives": paper.get("objectives", []),
            "methods": paper.get("methods", []),
            "datasets": paper.get("datasets", []),
            "findings": paper.get("findings", []),
            "limitations": paper.get("limitations", []),
            "evidence_count": len(paper.get("evidence", [])),
        })
    return {
        "schema": "spacemind.paper-comparison.v1",
        "papers": rows,
        "limitations": [
            "This is a structured field comparison, not an LLM-generated synthesis.",
            "Differences in wording are not automatically contradictions.",
            "Missing fields remain empty and must not be interpreted as absent research.",
        ],
    }
