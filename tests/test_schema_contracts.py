"""Validate representative payloads against SpaceMind JSON Schema fixtures."""
from __future__ import annotations

import json
from pathlib import Path

import pytest

try:
    import jsonschema
    from jsonschema import Draft202012Validator
except ImportError:  # pragma: no cover
    jsonschema = None

SCHEMA_DIR = Path(__file__).resolve().parents[1] / "schemas" / "spacemind"

REQUIRED = [
    "paper-pages.v1.json",
    "paper-intelligence.v1.json",
    "literature-search.v1.json",
    "experiment-manifest.v1.json",
    "experiment-result.v1.json",
    "research-gap-report.v1.json",
    "inaccessible-source.v1.json",
    "experiment-bundle.v1.json",
]


def _load_schema(name: str) -> dict:
    return json.loads((SCHEMA_DIR / name).read_text())


def _validate(schema_name: str, payload: dict) -> None:
    if jsonschema is None:
        pytest.skip("jsonschema package not installed")
    Draft202012Validator(_load_schema(schema_name)).validate(payload)


@pytest.mark.parametrize("name", REQUIRED)
def test_schema_fixture_exists(name):
    path = SCHEMA_DIR / name
    assert path.is_file()
    data = json.loads(path.read_text())
    assert data["$id"].startswith("spacemind.")


def test_paper_pages_payload_validates():
    payload = {
        "schema": "spacemind.paper-pages.v1",
        "sha256": "a" * 64,
        "page_count": 1,
        "pages": [{"page_number": 1, "text": "hello", "extraction_status": "extracted"}],
    }
    _validate("paper-pages.v1.json", payload)
    if jsonschema is None:
        pytest.skip("jsonschema package not installed")
    with pytest.raises(jsonschema.ValidationError):
        Draft202012Validator(_load_schema("paper-pages.v1.json")).validate({**payload, "schema": "wrong"})


def test_paper_intelligence_payload_validates():
    _validate("paper-intelligence.v1.json", {
        "schema": "spacemind.paper-intelligence.v1",
        "metadata": {"title": "T", "authors": ["A"]},
        "evidence": [],
        "validation": {"schema_valid": True},
    })


def test_literature_search_payload_validates():
    _validate("literature-search.v1.json", {
        "schema": "spacemind.literature-search.v1",
        "query": "exoplanet transit",
        "papers": [],
        "providers_requested": ["arxiv"],
        "providers_failed": [],
    })


def test_experiment_manifest_and_result_validate():
    manifest = {
        "schema": "spacemind.experiment-manifest.v1",
        "name": "OLS",
        "operation": "ordinary_least_squares",
        "inputs": {"source": {"dataset_id": "d1", "sha256": "a" * 64}},
    }
    _validate("experiment-manifest.v1.json", manifest)
    _validate("experiment-result.v1.json", {
        "schema": "spacemind.experiment-result.v1",
        "result": {"slope": 1.0},
        "provenance": {"manifest": manifest},
        "reproducibility_sha256": "b" * 64,
    })
    if jsonschema is None:
        pytest.skip("jsonschema package not installed")
    with pytest.raises(jsonschema.ValidationError):
        Draft202012Validator(_load_schema("experiment-manifest.v1.json")).validate(
            {**manifest, "operation": "python_exec"}
        )


def test_experiment_bundle_payload_validates():
    _validate("experiment-bundle.v1.json", {
        "schema": "spacemind.experiment-bundle.v1",
        "manifest": {"schema": "spacemind.experiment-manifest.v1"},
        "result": {"schema": "spacemind.experiment-result.v1"},
        "dataset_checksums": {"source": "a" * 64},
        "software": {"python": "3.12"},
        "bundle_sha256": "c" * 64,
    })


def test_research_gap_report_payload_validates():
    _validate("research-gap-report.v1.json", {
        "schema": "spacemind.research-gap-report.v1",
        "topic": "Transit timing",
        "search": {"searched_sources": ["arXiv"]},
        "candidates": [],
        "limitations": ["candidates are not confirmed novelty"],
        "coverage_assessment": {"status": "insufficient_search"},
    })


def test_inaccessible_source_payload_validates():
    payload = {
        "schema": "spacemind.inaccessible-source.v1",
        "retrieval_status": "paywalled",
        "failure_reason": "Full text unavailable",
        "content_fabricated": False,
        "access_category": "inaccessible_full_text",
    }
    _validate("inaccessible-source.v1.json", payload)
    if jsonschema is None:
        pytest.skip("jsonschema package not installed")
    with pytest.raises(jsonschema.ValidationError):
        Draft202012Validator(_load_schema("inaccessible-source.v1.json")).validate(
            {**payload, "content_fabricated": True}
        )
