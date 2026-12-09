import pytest

from src.science.validity import (
    ValidityError,
    build_claim_record,
    validate_source_record,
    verify_evidence_span,
)

PAGES = {
    "paper-a": {
        1: "The measured orbital period was 3.14 days in this observation.",
        2: "The authors report a possible atmospheric signal, subject to uncertainty.",
    },
    "paper-b": {
        1: "Independent observations measured an orbital period of 3.14 days.",
    },
}
NOW = "2026-12-10T00:00:00Z"


def source(**overrides):
    record = {
        "source_id": "paper-a",
        "title": "Example scientific paper",
        "source_kind": "peer_reviewed",
        "publication_status": "published",
        "url": "https://example.org/paper",
        "doi": "https://doi.org/10.1234/example",
        "retrieved_at": NOW,
        "content_sha256": "a" * 64,
    }
    record.update(overrides)
    return record


def evidence(source_id="paper-a", page=1, quote="orbital period was 3.14 days", relation="supports"):
    return {
        "source_id": source_id,
        "page_number": page,
        "quote": quote,
        "relation": relation,
    }


def assessment(**overrides):
    result = {
        "assessed_by": "reviewer-1",
        "assessed_at": NOW,
        "basis": "The source text directly reports the measured period.",
    }
    result.update(overrides)
    return result


def test_source_record_normalizes_doi_and_preserves_provenance():
    result = validate_source_record(source())
    assert result["doi"] == "10.1234/example"
    assert result["source_kind"] == "peer_reviewed"
    assert result["content_sha256"] == "a" * 64


@pytest.mark.parametrize("bad", [
    source(url="http://example.org/paper"),
    source(retrieved_at="2026-12-10T00:00:00"),
    source(doi="not-a-doi"),
    source(content_sha256="xyz"),
    source(source_kind="top-tier"),
])
def test_source_record_rejects_invalid_provenance(bad):
    with pytest.raises(ValidityError):
        validate_source_record(bad)


def test_quote_verification_returns_exact_page_offsets():
    result = verify_evidence_span(evidence(), PAGES)
    assert result["quote_match"] is True
    assert PAGES["paper-a"][1][result["start_char"]:result["end_char"]] == result["quote"]


def test_quote_verification_rejects_wrong_page_wrong_source_and_wrong_offsets():
    with pytest.raises(ValidityError, match="not found"):
        verify_evidence_span(evidence(quote="a completely invented quotation"), PAGES)
    with pytest.raises(ValidityError, match="does not exist"):
        verify_evidence_span(evidence(page=99), PAGES)
    bad_offsets = {**evidence(), "start_char": 0, "end_char": 10}
    with pytest.raises(ValidityError, match="does not match"):
        verify_evidence_span(bad_offsets, PAGES)


def test_default_claim_is_unverified_even_with_no_evidence():
    result = build_claim_record("c1", "The planet has an atmosphere.", [], PAGES)
    assert result["status"] == "unverified"
    assert result["assessment"] is None


def test_tentative_requires_supporting_quote_and_assessment():
    result = build_claim_record(
        "c1", "A possible atmospheric signal exists.",
        [evidence(page=2, quote="possible atmospheric signal")], PAGES,
        status="tentative", assessment=assessment(),
        limitations=["Signal interpretation remains uncertain."],
    )
    assert result["status"] == "tentative"
    assert result["evidence"][0]["quote_match"] is True


def test_supported_requires_two_distinct_sources():
    with pytest.raises(ValidityError, match="two distinct sources"):
        build_claim_record(
            "c1", "The orbital period is 3.14 days.",
            [evidence()], PAGES, status="supported", assessment=assessment(),
        )
    result = build_claim_record(
        "c1", "The orbital period is 3.14 days.",
        [
            evidence(),
            evidence("paper-b", 1, "orbital period of 3.14 days"),
        ],
        PAGES, status="supported", assessment=assessment(),
    )
    assert result["status"] == "supported"


def test_verified_requires_explicit_method_and_reviewer():
    with pytest.raises(ValidityError, match="verification_method"):
        build_claim_record(
            "c1", "The orbital period is 3.14 days.",
            [evidence()], PAGES, status="verified", assessment=assessment(),
        )
    result = build_claim_record(
        "c1", "The orbital period is 3.14 days.",
        [evidence()], PAGES, status="verified",
        assessment=assessment(
            verification_method="Independent check against the cited page and source metadata.",
            reviewer="human-reviewer",
        ),
    )
    assert result["assessment"]["reviewer"] == "human-reviewer"


def test_contradicted_requires_explicit_contradictory_evidence():
    with pytest.raises(ValidityError, match="contradictory evidence"):
        build_claim_record(
            "c1", "The period is not 3.14 days.",
            [evidence()], PAGES, status="contradicted", assessment=assessment(),
        )
    result = build_claim_record(
        "c1", "The period is not 3.14 days.",
        [evidence(relation="contradicts")], PAGES,
        status="contradicted", assessment=assessment(),
    )
    assert result["status"] == "contradicted"


def test_status_cannot_be_claimed_without_assessment():
    with pytest.raises(ValidityError, match="assessment"):
        build_claim_record(
            "c1", "The period is 3.14 days.",
            [evidence()], PAGES, status="tentative",
        )


def test_claim_and_evidence_inputs_are_bounded_and_validated():
    with pytest.raises(ValidityError):
        build_claim_record("c1", "Claim", [evidence(relation="guess")], PAGES)
    with pytest.raises(ValidityError):
        build_claim_record("c1", "Claim", [], PAGES, status="certain")
    with pytest.raises(ValidityError):
        build_claim_record("c1", "Claim", [], PAGES, limitations=[""])
