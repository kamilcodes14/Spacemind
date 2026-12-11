"""Evidence-first candidate research-gap classification.

This module does not decide novelty. Schema validity is not scientific verification.
"""
from __future__ import annotations

import re
from typing import Any

_STOP = {
    "a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "with", "by",
    "is", "are", "was", "were", "be", "been", "this", "that", "these", "those",
    "we", "our", "their", "from", "as", "at", "it", "its",
}


def _tokens(text: str) -> set[str]:
    return {t for t in re.findall(r"[a-z0-9]+", text.casefold()) if t not in _STOP and len(t) > 2}


def _quote_supports_description(description: str, quote: str) -> bool:
    """Conservative overlap check; unrelated paper quotes cannot support a gap claim."""
    dt, qt = _tokens(description), _tokens(quote)
    if not dt or not qt:
        return False
    need = 1 if len(dt) <= 4 else max(1, len(dt) // 4)
    return len(dt & qt) >= need


class ResearchGapValidationError(ValueError):
    """Raised when a gap candidate lacks valid evidence or classification."""


ALLOWED_TYPES = {
    "explicit_author_gap",
    "limitation_derived",
    "literature_comparison",
    "emerging_opportunity",
}
ALLOWED_STRENGTH = {"low", "moderate", "strong"}


def assess_search_coverage(
    *,
    searched_sources: list[str],
    queries: list[str],
    inaccessible_sources: list[str] | None = None,
    papers_considered: int = 0,
    min_sources: int = 2,
    min_queries: int = 1,
) -> dict[str, Any]:
    if not isinstance(searched_sources, list):
        raise ResearchGapValidationError("searched_sources must be a list.")
    if not isinstance(queries, list):
        raise ResearchGapValidationError("queries must be a list.")
    sources = sorted({s for s in searched_sources if isinstance(s, str) and s.strip()})
    qs = [q for q in queries if isinstance(q, str) and q.strip()]
    inaccessible = inaccessible_sources or []
    if not isinstance(inaccessible, list):
        raise ResearchGapValidationError("inaccessible_sources must be a list.")
    reasons = []
    if len(sources) < min_sources:
        reasons.append(f"Fewer than {min_sources} distinct searched sources were recorded.")
    if len(qs) < min_queries:
        reasons.append(f"Fewer than {min_queries} search queries were recorded.")
    if papers_considered < 1:
        reasons.append("No accessible papers were considered.")
    if reasons:
        status = "insufficient_search"
    elif inaccessible:
        status = "limited_by_inaccessible_sources"
    else:
        status = "documented_search"
    return {
        "status": status,
        "searched_source_count": len(sources),
        "query_count": len(qs),
        "inaccessible_source_count": len(inaccessible),
        "papers_considered": papers_considered,
        "reasons": reasons,
        "note": "Coverage assessment describes search documentation only; it does not confirm scientific novelty.",
    }


def build_gap_report(
    topic: str,
    papers: list[dict[str, Any]],
    candidates: list[dict[str, Any]],
    *,
    searched_sources: list[str],
    search_date: str,
    queries: list[str],
    inaccessible_sources: list[str] | None = None,
) -> dict[str, Any]:
    if not isinstance(topic, str) or not topic.strip() or len(topic) > 500:
        raise ResearchGapValidationError("A research topic between 1 and 500 characters is required.")
    if not isinstance(papers, list) or len(papers) > 500:
        raise ResearchGapValidationError("papers must be an array of at most 500 records.")
    if not isinstance(candidates, list) or len(candidates) > 100:
        raise ResearchGapValidationError("candidates must be an array of at most 100 items.")
    if not isinstance(searched_sources, list) or not searched_sources:
        raise ResearchGapValidationError("At least one searched source must be recorded.")
    if not isinstance(search_date, str) or len(search_date) > 40 or not search_date.strip():
        raise ResearchGapValidationError("A search date is required.")
    if not isinstance(queries, list) or not queries or any(not isinstance(q, str) or not q.strip() for q in queries):
        raise ResearchGapValidationError("At least one non-empty search query must be recorded.")

    paper_by_id = {}
    for paper in papers:
        if not isinstance(paper, dict):
            raise ResearchGapValidationError("Each paper must be an object.")
        paper_id = paper.get("paper_id")
        if not isinstance(paper_id, str) or not paper_id.strip():
            raise ResearchGapValidationError("Every paper needs a stable paper_id.")
        if paper_id in paper_by_id:
            continue
        evidence = paper.get("evidence", [])
        if not isinstance(evidence, list):
            raise ResearchGapValidationError("Paper evidence must be an array.")
        paper_by_id[paper_id] = {**paper, "evidence": evidence}

    validated = []
    for index, candidate in enumerate(candidates):
        if not isinstance(candidate, dict):
            raise ResearchGapValidationError(f"Candidate {index + 1} must be an object.")
        description = candidate.get("description")
        gap_type = candidate.get("type")
        strength = candidate.get("evidence_strength")
        if not isinstance(description, str) or not description.strip() or len(description) > 4000:
            raise ResearchGapValidationError(f"Candidate {index + 1} needs a concise description.")
        if gap_type not in ALLOWED_TYPES:
            raise ResearchGapValidationError(f"Candidate {index + 1} has an unsupported gap type.")
        if strength not in ALLOWED_STRENGTH:
            raise ResearchGapValidationError(f"Candidate {index + 1} needs a valid evidence-strength label.")
        references = candidate.get("evidence", [])
        if not isinstance(references, list) or not references:
            raise ResearchGapValidationError(f"Candidate {index + 1} must cite supporting evidence.")
        checked = []
        for ref in references:
            if not isinstance(ref, dict):
                raise ResearchGapValidationError("Evidence references must be objects.")
            paper_id = ref.get("paper_id")
            page_number = ref.get("page_number")
            quote = ref.get("quote")
            if paper_id not in paper_by_id:
                raise ResearchGapValidationError("Evidence references an unknown paper.")
            if not isinstance(page_number, int) or not isinstance(quote, str) or len(quote.strip()) < 8:
                raise ResearchGapValidationError("Evidence must include a page number and supporting quote.")
            valid_evidence = paper_by_id[paper_id]["evidence"]
            if not any(
                item.get("page_number") == page_number
                and isinstance(item.get("quote"), str)
                and item["quote"].casefold() == quote.casefold()
                for item in valid_evidence
            ):
                raise ResearchGapValidationError("Candidate evidence must exactly match a stored paper evidence span.")
            if not _quote_supports_description(description, quote):
                raise ResearchGapValidationError(
                    "Evidence quote is unrelated to the proposed gap description; "
                    "a valid paper quote cannot support an unrelated gap claim."
                )
            checked.append({"paper_id": paper_id, "page_number": page_number, "quote": quote})
        contradictions = candidate.get("contradictory_evidence", [])
        if not isinstance(contradictions, list):
            raise ResearchGapValidationError("contradictory_evidence must be an array.")
        checked_contradictions = []
        for ref in contradictions:
            if not isinstance(ref, dict):
                raise ResearchGapValidationError("Contradictory evidence references must be objects.")
            paper_id = ref.get("paper_id")
            page_number = ref.get("page_number")
            quote = ref.get("quote")
            if paper_id not in paper_by_id:
                raise ResearchGapValidationError("Contradictory evidence references an unknown paper.")
            if not isinstance(page_number, int) or not isinstance(quote, str) or len(quote.strip()) < 8:
                raise ResearchGapValidationError("Contradictory evidence must include a page number and supporting quote.")
            valid_evidence = paper_by_id[paper_id]["evidence"]
            if not any(
                item.get("page_number") == page_number
                and isinstance(item.get("quote"), str)
                and item["quote"].casefold() == quote.casefold()
                for item in valid_evidence
            ):
                raise ResearchGapValidationError("Contradictory evidence must exactly match a stored paper evidence span.")
            checked_contradictions.append({"paper_id": paper_id, "page_number": page_number, "quote": quote})
        questions = candidate.get("suggested_questions", [])
        if not isinstance(questions, list) or len(questions) > 20 or any(not isinstance(q, str) for q in questions):
            raise ResearchGapValidationError("suggested_questions must be an array of at most 20 strings.")

        requested_basis = candidate.get("classification_basis")
        if requested_basis is not None and requested_basis not in {"evidence_backed", "tentative_inference"}:
            raise ResearchGapValidationError(
                f"Candidate {index + 1} classification_basis must be evidence_backed or tentative_inference."
            )
        if gap_type == "explicit_author_gap" and checked:
            classification_basis = requested_basis or "evidence_backed"
        else:
            classification_basis = "tentative_inference"
            if requested_basis == "evidence_backed" and gap_type != "explicit_author_gap":
                raise ResearchGapValidationError(
                    f"Candidate {index + 1}: only explicit_author_gap may be classified evidence_backed; "
                    f"{gap_type} must use tentative_inference."
                )

        validated.append({
            "description": description.strip(),
            "type": gap_type,
            "evidence_strength": strength,
            "evidence": checked,
            "contradictory_evidence": checked_contradictions,
            "suggested_questions": questions,
            "classification_basis": classification_basis,
            "status": "candidate_not_confirmed_novelty",
            "scientifically_verified": False,
        })

    coverage = assess_search_coverage(
        searched_sources=searched_sources,
        queries=queries,
        inaccessible_sources=inaccessible_sources or [],
        papers_considered=len(paper_by_id),
    )
    for item in validated:
        if coverage["status"] == "insufficient_search":
            item["coverage_context"] = "insufficient_search"
        else:
            item["coverage_context"] = "evidence_supported_candidate"

    return {
        "schema": "spacemind.research-gap-report.v1",
        "topic": topic.strip(),
        "search": {
            "searched_sources": sorted(set(searched_sources)),
            "search_date": search_date,
            "queries": queries,
            "inaccessible_sources": inaccessible_sources or [],
            "papers_considered": len(paper_by_id),
        },
        "coverage_assessment": coverage,
        "candidates": validated,
        "limitations": [
            "A candidate gap is not proof that no prior work exists.",
            "The report is limited to the recorded queries, sources, accessible papers and extraction coverage.",
            "Evidence strength describes support in this collected corpus, not objective novelty.",
            "Interpretation must be reviewed by a domain expert before treating a candidate as a research direction.",
            "Passing schema validation does not mean a classification is scientifically verified.",
            "Only explicit_author_gap with related source quotes may be evidence_backed; other types are tentative_inference.",
        ],
    }
