import pytest

from src.science.research_gaps import ResearchGapValidationError, assess_search_coverage, build_gap_report

PAPERS = [{
    "paper_id": "doi:10.0000/example",
    "evidence": [{"page_number": 4, "quote": "Future work should evaluate this method on larger samples."}],
}]


def candidate(**overrides):
    base = {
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
    base.update(overrides)
    return base


def test_insufficient_search_coverage():
    cov = assess_search_coverage(
        searched_sources=["arXiv"], queries=["topic"], papers_considered=0, min_sources=2,
    )
    assert cov["status"] == "insufficient_search"


def test_supported_candidate_with_documented_search():
    report = build_gap_report(
        "Generalization of transit timing models", PAPERS, [candidate()],
        searched_sources=["arXiv", "Semantic Scholar"],
        search_date="2026-12-06", queries=["transit timing model generalization"],
        inaccessible_sources=[],
    )
    assert report["coverage_assessment"]["status"] == "documented_search"
    assert report["candidates"][0]["status"] == "candidate_not_confirmed_novelty"


def test_contradictory_evidence_still_candidate_not_novelty():
    item = candidate()
    item["contradictory_evidence"] = [{
        "paper_id": "doi:10.0000/example", "page_number": 4,
        "quote": "Future work should evaluate this method on larger samples.",
    }]
    report = build_gap_report(
        "Topic", PAPERS, [item], searched_sources=["arXiv", "ADS"],
        search_date="2026-12-06", queries=["topic"],
    )
    assert report["candidates"][0]["status"] == "candidate_not_confirmed_novelty"


def test_never_allows_confirmed_novelty_type():
    with pytest.raises(ResearchGapValidationError, match="unsupported gap type"):
        build_gap_report(
            "Topic", PAPERS, [candidate(type="confirmed_novelty")],
            searched_sources=["arXiv", "ADS"], search_date="2026-12-06", queries=["topic"],
        )


def test_insufficient_search_marks_candidate_context():
    report = build_gap_report(
        "Topic", PAPERS, [candidate()], searched_sources=["arXiv"],
        search_date="2026-12-06", queries=["topic"],
    )
    assert report["coverage_assessment"]["status"] == "insufficient_search"


def test_invalid_classification_basis_rejected():
    item = candidate()
    item["classification_basis"] = "scientifically_verified"
    with pytest.raises(ResearchGapValidationError, match="classification_basis"):
        build_gap_report(
            "Topic", PAPERS, [item], searched_sources=["arXiv", "ADS"],
            search_date="2026-12-06", queries=["topic"],
        )


def test_evidence_backed_candidate_is_not_scientifically_verified():
    report = build_gap_report(
        "Topic", PAPERS, [candidate()], searched_sources=["arXiv", "Semantic Scholar"],
        search_date="2026-12-06", queries=["topic"],
    )
    c = report["candidates"][0]
    assert c["scientifically_verified"] is False
    assert c["status"] == "candidate_not_confirmed_novelty"


def test_unsupported_type_with_bad_evidence_still_rejected():
    item = candidate()
    item["evidence"][0]["quote"] = "This quote is not in the paper evidence store"
    with pytest.raises(ResearchGapValidationError, match="exactly match"):
        build_gap_report(
            "Topic", PAPERS, [item], searched_sources=["arXiv", "ADS"],
            search_date="2026-12-06", queries=["topic"],
        )


def test_unrelated_quote_cannot_support_gap():
    papers = [{
        "paper_id": "doi:10.0000/example",
        "evidence": [
            {"page_number": 4, "quote": "Future work should evaluate this method on larger samples."},
            {"page_number": 2, "quote": "Calibration used a mercury lamp standard nightly."},
        ],
    }]
    item = {
        "description": "Evaluate the method on larger and more diverse samples.",
        "type": "explicit_author_gap",
        "evidence_strength": "moderate",
        "evidence": [{
            "paper_id": "doi:10.0000/example",
            "page_number": 2,
            "quote": "Calibration used a mercury lamp standard nightly.",
        }],
        "contradictory_evidence": [],
        "suggested_questions": [],
    }
    with pytest.raises(ResearchGapValidationError, match="unrelated"):
        build_gap_report(
            "Topic", papers, [item], searched_sources=["arXiv", "ADS"],
            search_date="2026-12-06", queries=["topic"],
        )


def test_limitation_derived_cannot_be_evidence_backed():
    item = candidate(type="limitation_derived", classification_basis="evidence_backed")
    with pytest.raises(ResearchGapValidationError, match="tentative_inference|explicit_author_gap"):
        build_gap_report(
            "Topic", PAPERS, [item], searched_sources=["arXiv", "ADS"],
            search_date="2026-12-06", queries=["topic"],
        )


def test_explicit_author_gap_can_be_evidence_backed():
    report = build_gap_report(
        "Topic", PAPERS, [candidate(type="explicit_author_gap")],
        searched_sources=["arXiv", "ADS"], search_date="2026-12-06", queries=["topic"],
    )
    assert report["candidates"][0]["classification_basis"] == "evidence_backed"
    assert report["candidates"][0]["scientifically_verified"] is False
