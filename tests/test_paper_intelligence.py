import pytest

from src.science.paper_intelligence import PaperSchemaError, compare_papers, validate_extraction


PAGES = [{
    "page_number": 1,
    "text": (
        "We study transit timing with a Bayesian model. "
        "The results show a timing offset of twelve minutes. "
        "Instrumental noise was characterized separately."
    ),
}]


def payload():
    return {
        "metadata": {"title": "Transit timing study", "authors": ["A. Researcher"], "doi": None},
        "objectives": ["Measure transit timing"],
        "methods": ["Bayesian model of transit timing"],
        "datasets": ["Kepler light curves"],
        "findings": ["A timing offset of twelve minutes is reported"],
        "conclusions": [],
        "limitations": ["One target was analyzed"],
        "evidence": [
            {"page_number": 1, "section": "Methods", "quote": "We study transit timing with a Bayesian model."},
            {"page_number": 1, "section": "Results", "quote": "The results show a timing offset of twelve minutes."},
            {"page_number": 1, "section": "Noise", "quote": "Instrumental noise was characterized separately."},
        ],
        "claim_evidence": {
            "methods": [[0]],
            "findings": [[1]],
        },
    }


def test_extraction_requires_quote_to_exist_on_claimed_page():
    result = validate_extraction(payload(), PAGES)
    assert result["schema"] == "spacemind.paper-intelligence.v1"
    assert result["validation"]["scientifically_verified"] is False
    assert len(result["claim_support"]) == 2


@pytest.mark.parametrize("mutate", [
    lambda p: p["evidence"][0].update(page_number=2),
    lambda p: p["evidence"][0].update(quote="Invented result not in PDF"),
    lambda p: p["metadata"].update(title=" "),
    lambda p: p.update(methods="not an array"),
])
def test_malformed_or_unsupported_extractions_are_rejected(mutate):
    p = payload()
    mutate(p)
    with pytest.raises(PaperSchemaError):
        validate_extraction(p, PAGES)


def test_comparison_requires_validated_records():
    first = validate_extraction(payload(), PAGES)
    second_payload = payload()
    second_payload["metadata"]["title"] = "Second study"
    second = validate_extraction(second_payload, PAGES)
    result = compare_papers([first, second])
    assert len(result["papers"]) == 2
    with pytest.raises(PaperSchemaError):
        compare_papers([first, {"metadata": {}}])


def test_per_claim_evidence_alignment_required():
    p = payload()
    p["claim_evidence"] = {"methods": [[0]], "findings": [[1], [1]]}
    with pytest.raises(PaperSchemaError, match="length"):
        validate_extraction(p, PAGES)


def test_unrelated_quote_cannot_support_finding():
    p = payload()
    p["claim_evidence"] = {"methods": [[0]], "findings": [[2]]}
    with pytest.raises(PaperSchemaError, match="unrelated"):
        validate_extraction(p, PAGES)


def test_missing_per_claim_evidence_rejected():
    p = payload()
    del p["claim_evidence"]
    with pytest.raises(PaperSchemaError, match="claim_evidence"):
        validate_extraction(p, PAGES)


def test_schema_valid_does_not_mean_scientifically_verified():
    result = validate_extraction(payload(), PAGES)
    assert result["validation"]["schema_valid"] is True
    assert result["validation"]["scientifically_verified"] is False
