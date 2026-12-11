"""Validate representative payloads against SpaceMind JSON Schema fixtures.

Uses jsonschema when available; otherwise a minimal const/required/enum validator
so payload tests never silently skip.
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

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

try:
    import jsonschema
    from jsonschema import Draft202012Validator

    def _validate(schema: dict, payload: dict) -> None:
        Draft202012Validator(schema).validate(payload)

    def _expect_invalid(schema: dict, payload: dict) -> None:
        with pytest.raises(jsonschema.ValidationError):
            Draft202012Validator(schema).validate(payload)

    VALIDATOR = "jsonschema"
except ImportError:
    jsonschema = None

    def _validate(schema: dict, payload: dict) -> None:
        _minimal_validate(schema, payload)

    def _expect_invalid(schema: dict, payload: dict) -> None:
        with pytest.raises(AssertionError):
            _minimal_validate(schema, payload)

    VALIDATOR = "minimal"


def _minimal_validate(schema: dict, payload: dict) -> None:
    assert isinstance(payload, dict), "payload must be an object"
    for key in schema.get("required", []):
        assert key in payload, f"missing required property {key}"
    props = schema.get("properties", {})
    for key, rules in props.items():
        if key not in payload:
            continue
        value = payload[key]
        if "const" in rules and value != rules["const"]:
            raise AssertionError(f"{key} must equal const {rules['const']!r}")
        if "enum" in rules and value not in rules["enum"]:
            raise AssertionError(f"{key} must be one of {rules['enum']}")
        t = rules.get("type")
        if t == "string" and not isinstance(value, str):
            raise AssertionError(f"{key} must be a string")
        if t == "object" and not isinstance(value, dict):
            raise AssertionError(f"{key} must be an object")
        if t == "array" and not isinstance(value, list):
            raise AssertionError(f"{key} must be an array")
        if t == "integer" and not isinstance(value, int):
            raise AssertionError(f"{key} must be an integer")
        if "minLength" in rules and isinstance(value, str) and len(value) < rules["minLength"]:
            raise AssertionError(f"{key} shorter than minLength")
        if "maxLength" in rules and isinstance(value, str) and len(value) > rules["maxLength"]:
            raise AssertionError(f"{key} longer than maxLength")


def _load_schema(name: str) -> dict:
    return json.loads((SCHEMA_DIR / name).read_text())


@pytest.mark.parametrize("name", REQUIRED)
def test_schema_fixture_exists(name):
    path = SCHEMA_DIR / name
    assert path.is_file()
    data = json.loads(path.read_text())
    assert data["$id"].startswith("spacemind.")


def test_validator_backend_is_reported():
    assert VALIDATOR in {"jsonschema", "minimal"}


def test_paper_pages_payload_validates():
    schema = _load_schema("paper-pages.v1.json")
    payload = {
        "schema": "spacemind.paper-pages.v1",
        "sha256": "a" * 64,
        "page_count": 1,
        "pages": [{"page_number": 1, "text": "hello", "extraction_status": "extracted"}],
    }
    _validate(schema, payload)
    _expect_invalid(schema, {**payload, "schema": "wrong"})


def test_paper_intelligence_payload_validates():
    _validate(_load_schema("paper-intelligence.v1.json"), {
        "schema": "spacemind.paper-intelligence.v1",
        "metadata": {"title": "T", "authors": ["A"]},
        "evidence": [],
        "validation": {"schema_valid": True},
    })


def test_literature_search_payload_validates():
    _validate(_load_schema("literature-search.v1.json"), {
        "schema": "spacemind.literature-search.v1",
        "query": "exoplanet transit",
        "papers": [],
        "providers_requested": ["arxiv"],
        "providers_failed": [],
    })


def test_experiment_manifest_and_result_validate():
    schema = _load_schema("experiment-manifest.v1.json")
    manifest = {
        "schema": "spacemind.experiment-manifest.v1",
        "name": "OLS",
        "operation": "ordinary_least_squares",
        "inputs": {"source": {"dataset_id": "d1", "sha256": "a" * 64}},
    }
    _validate(schema, manifest)
    _validate(_load_schema("experiment-result.v1.json"), {
        "schema": "spacemind.experiment-result.v1",
        "result": {"slope": 1.0},
        "provenance": {"manifest": manifest},
        "reproducibility_sha256": "b" * 64,
    })
    _expect_invalid(schema, {**manifest, "operation": "python_exec"})


def test_experiment_bundle_payload_validates():
    _validate(_load_schema("experiment-bundle.v1.json"), {
        "schema": "spacemind.experiment-bundle.v1",
        "manifest": {"schema": "spacemind.experiment-manifest.v1"},
        "result": {"schema": "spacemind.experiment-result.v1"},
        "dataset_checksums": {"source": "a" * 64},
        "software": {"python": "3.12"},
        "bundle_sha256": "c" * 64,
    })


def test_research_gap_report_payload_validates():
    _validate(_load_schema("research-gap-report.v1.json"), {
        "schema": "spacemind.research-gap-report.v1",
        "topic": "Transit timing",
        "search": {"searched_sources": ["arXiv"]},
        "candidates": [],
        "limitations": ["candidates are not confirmed novelty"],
        "coverage_assessment": {"status": "insufficient_search"},
    })


def test_inaccessible_source_payload_validates():
    schema = _load_schema("inaccessible-source.v1.json")
    payload = {
        "schema": "spacemind.inaccessible-source.v1",
        "retrieval_status": "paywalled",
        "failure_reason": "Full text unavailable",
        "content_fabricated": False,
        "access_category": "inaccessible_full_text",
    }
    _validate(schema, payload)
    _expect_invalid(schema, {**payload, "content_fabricated": True})
