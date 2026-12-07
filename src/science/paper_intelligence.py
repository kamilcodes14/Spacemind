"""Validated paper-intelligence records and evidence-grounded comparison helpers.

LLM/provider orchestration is deliberately outside this module. It validates
structured output and requires source spans to refer to extracted page records.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any


class PaperSchemaError(ValueError):
    """Raised when extracted paper metadata or evidence is malformed."""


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
    structured = {}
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

    return {
        "schema": "spacemind.paper-intelligence.v1",
        "metadata": {"title": title, "authors": authors, "doi": doi, "abstract": abstract},
        **structured,
        "evidence": evidence,
        "validation": {
            "schema_valid": True,
            "evidence_span_count": len(evidence),
            "note": "Evidence quotes were checked against extracted page text; this does not verify the scientific interpretation.",
        },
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
