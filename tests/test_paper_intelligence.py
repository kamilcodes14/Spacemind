import pytest

from src.science.paper_intelligence import PaperSchemaError, compare_papers, validate_extraction


PAGES = [{"page_number": 1, "text": "We study transit timing with a Bayesian model. The results show a timing offset."}]


def payload(quote="We study transit timing with a Bayesian model."):
    return {
        "metadata": {"title": "Transit timing study", "authors": ["A. Researcher"], "doi": None},
        "objectives": ["Measure transit timing"],
        "methods": ["Bayesian model"],
        "datasets": ["Kepler light curves"],
        "findings": ["A timing offset is reported"],
        "conclusions": [],
        "limitations": ["One target was analyzed"],
        "evidence": [{"page_number": 1, "section": "Methods", "quote": quote}],
        "claim_evidence": {
            "methods": [0],
            "findings": [0],
        },
    }


def test_extraction_requires_quote_to_exist_on_claimed_page():
    result = validate_extraction(payload(), PAGES)
    assert result["schema"] == "spacemind.paper-intelligence.v1"
    assert result["evidence"][0]["page_number"] == 1
    assert result["validation"]["evidence_span_count"] == 1


@pytest.mark.parametrize("mutate", [
    lambda p: p["evidence"][0].update(page_number=2),
    lambda p: p["evidence"][0].update(quote="Invented result not in PDF"),
    lambda p: p["metadata"].update(title=" "),
    lambda p: p.update(methods="not an array"),
    lambda p: p["evidence"][0].update(start_char=0, end_char=3),
])
def test_malformed_or_unsupported_extractions_are_rejected(mutate):
    p = payload()
    mutate(p)
    with pytest.raises(PaperSchemaError):
        validate_extraction(p, PAGES)


def test_comparison_requires_validated_records_and_preserves_missing_fields():
    first = validate_extraction(payload(), PAGES)
    second_payload = payload()
    second_payload["metadata"]["title"] = "Second study"
    second = validate_extraction(second_payload, PAGES)
    result = compare_papers([first, second])
    assert len(result["papers"]) == 2
    assert result["papers"][0]["title"] == "Transit timing study"
    with pytest.raises(PaperSchemaError):
        compare_papers([first, {"metadata": {}}])


def test_supported_claims_pass_with_page_grounded_evidence():
    result = validate_extraction(payload(), PAGES)
    assert result["validation"]["schema_valid"] is True
    assert result["validation"]["scientifically_verified"] is False
    assert result["claim_support"]
    assert any(c["field"] == "findings" for c in result["claim_support"])


def test_findings_without_claim_evidence_are_rejected():
    p = payload()
    del p["claim_evidence"]
    with pytest.raises(PaperSchemaError, match="claim_evidence|Unsupported claims"):
        validate_extraction(p, PAGES)


def test_invalid_evidence_index_is_rejected():
    p = payload()
    p["claim_evidence"] = {"methods": [0], "findings": [99]}
    with pytest.raises(PaperSchemaError, match="invalid evidence index"):
        validate_extraction(p, PAGES)


def test_schema_valid_does_not_mean_scientifically_verified():
    result = validate_extraction(payload(), PAGES)
    assert result["validation"]["schema_valid"] is True
    assert result["validation"]["scientifically_verified"] is False
    assert any(
        "scientific" in lim.lower() or "peer-reviewed" in lim.lower() or "interpretation" in lim.lower()
        for lim in result["limitations"]
    )
