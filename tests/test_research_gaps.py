import pytest

from src.science.research_gaps import ResearchGapValidationError, build_gap_report


PAPERS = [{
    "paper_id": "doi:10.0000/example",
    "evidence": [{"page_number": 4, "quote": "Future work should evaluate this method on larger samples."}],
}]


def candidate():
    return {
        "description": "Evaluate the method on larger and more diverse samples.",
        "type": "explicit_author_gap",
        "evidence_strength": "moderate",
        "evidence": [{
            "paper_id": "doi:10.0000/example",
            "page_number": 4,
            "quote": "Future work should evaluate this method on larger samples.",
        }],
        "contradictory_evidence": [],
        "suggested_questions": ["Does performance generalize to a larger sample?"],
    }


def test_gap_report_records_coverage_and_marks_candidate_not_confirmed():
    report = build_gap_report(
        "Generalization of transit timing models",
        PAPERS,
        [candidate()],
        searched_sources=["arXiv", "Semantic Scholar", "arXiv"],
        search_date="2026-12-06",
        queries=["transit timing model generalization"],
        inaccessible_sources=["one publisher landing page"],
    )
    assert report["search"]["searched_sources"] == ["Semantic Scholar", "arXiv"]
    assert report["candidates"][0]["status"] == "candidate_not_confirmed_novelty"
    assert report["candidates"][0]["evidence"][0]["page_number"] == 4


def test_gap_report_rejects_unsupported_or_untraceable_claims():
    item = candidate()
    item["evidence"][0]["quote"] = "No evidence whatsoever"
    with pytest.raises(ResearchGapValidationError, match="exactly match"):
        build_gap_report("Topic", PAPERS, [item], searched_sources=["arXiv"],
                         search_date="2026-12-06", queries=["topic"])


def test_gap_report_requires_source_coverage_and_valid_classification():
    item = candidate()
    item["type"] = "confirmed_novelty"
    with pytest.raises(ResearchGapValidationError, match="unsupported gap type"):
        build_gap_report("Topic", PAPERS, [item], searched_sources=["arXiv"],
                         search_date="2026-12-06", queries=["topic"])
    with pytest.raises(ResearchGapValidationError, match="searched source"):
        build_gap_report("Topic", PAPERS, [candidate()], searched_sources=[],
                         search_date="2026-12-06", queries=["topic"])
