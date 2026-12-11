import pytest

from src.science.inaccessible import InaccessibleSourceError, inaccessible_source_record


def test_provider_failure_record():
    rec = inaccessible_source_record(
        retrieval_status="provider_failure",
        failure_reason="NASA ADS returned HTTP 503",
        provider="nasa_ads",
        doi="10.1000/example",
        title="Known title from metadata only",
    )
    assert rec["schema"] == "spacemind.inaccessible-source.v1"
    assert rec["content_fabricated"] is False
    assert rec["access_category"] == "provider_or_network_failure"
    assert rec["doi"] == "10.1000/example"


def test_empty_pdf_and_missing_metadata_categories():
    empty = inaccessible_source_record(
        retrieval_status="empty_pdf_extraction",
        failure_reason="PDF pages returned no extractable text",
        provider="upload",
    )
    assert empty["access_category"] == "empty_pdf_extraction"
    missing = inaccessible_source_record(
        retrieval_status="missing_metadata",
        failure_reason="Provider response lacked title and DOI",
        provider="semantic_scholar",
    )
    assert missing["access_category"] == "missing_metadata"
    full = inaccessible_source_record(
        retrieval_status="paywalled",
        failure_reason="Full text not available without subscription",
        provider="publisher",
    )
    assert full["access_category"] == "inaccessible_full_text"


def test_rejects_unknown_status_and_empty_reason():
    with pytest.raises(InaccessibleSourceError):
        inaccessible_source_record(retrieval_status="invented", failure_reason="x")
    with pytest.raises(InaccessibleSourceError):
        inaccessible_source_record(retrieval_status="not_found", failure_reason="  ")
