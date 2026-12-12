"""Validate representative and nested payloads against SpaceMind JSON Schema fixtures.

Prefer the jsonschema package (Draft 2020-12). If unavailable, a *limited* minimal
validator covers const/required/enum/type only — it is NOT equivalent to full JSON Schema.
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

    def _minimal_validate(schema: dict, payload) -> None:
        """Limited fallback — not full JSON Schema."""
        if schema.get("type") == "object" or "properties" in schema or "required" in schema:
            assert isinstance(payload, dict), "expected object"
            for key in schema.get("required", []):
                assert key in payload, f"missing {key}"
            for key, rules in schema.get("properties", {}).items():
                if key not in payload:
                    continue
                _minimal_validate(rules, payload[key])
        if "const" in schema and payload != schema["const"]:
            raise AssertionError(f"const mismatch: {payload!r} != {schema['const']!r}")
        if "enum" in schema and payload not in schema["enum"]:
            raise AssertionError(f"enum mismatch: {payload!r}")
        if "pattern" in schema and isinstance(payload, str):
            import re
            if not re.fullmatch(schema["pattern"], payload):
                raise AssertionError(f"pattern mismatch for {payload!r}")
        t = schema.get("type")
        if t == "string":
            assert isinstance(payload, str)
            if "minLength" in schema and len(payload) < schema["minLength"]:
                raise AssertionError("minLength")
            if "maxLength" in schema and len(payload) > schema["maxLength"]:
                raise AssertionError("maxLength")
        if t == "integer":
            assert isinstance(payload, int) and not isinstance(payload, bool)
        if t == "boolean":
            assert isinstance(payload, bool)
        if t == "array":
            assert isinstance(payload, list)
            if "minItems" in schema and len(payload) < schema["minItems"]:
                raise AssertionError("minItems")
            item_schema = schema.get("items")
            if isinstance(item_schema, dict):
                for item in payload:
                    _minimal_validate(item_schema, item)
        if t == "object" and "additionalProperties" in schema and isinstance(schema["additionalProperties"], dict):
            props = set(schema.get("properties", {}))
            for key, value in payload.items():
                if key not in props:
                    _minimal_validate(schema["additionalProperties"], value)

    def _validate(schema: dict, payload: dict) -> None:
        _minimal_validate(schema, payload)

    def _expect_invalid(schema: dict, payload: dict) -> None:
        with pytest.raises(AssertionError):
            _minimal_validate(schema, payload)

    VALIDATOR = "minimal_fallback_not_full_json_schema"


def _load(name: str) -> dict:
    return json.loads((SCHEMA_DIR / name).read_text())


@pytest.mark.parametrize("name", REQUIRED)
def test_schema_fixture_exists(name):
    data = _load(name)
    assert data["$id"].startswith("spacemind.")


def test_validator_backend_reported():
    assert VALIDATOR in {"jsonschema", "minimal_fallback_not_full_json_schema"}


def test_paper_pages_nested_page_items():
    schema = _load("paper-pages.v1.json")
    good = {
        "schema": "spacemind.paper-pages.v1",
        "sha256": "a" * 64,
        "page_count": 1,
        "pages": [{"page_number": 1, "text": "hello", "extraction_status": "extracted"}],
    }
    _validate(schema, good)
    bad = {**good, "pages": [{"page_number": 1, "text": "x"}]}
    _expect_invalid(schema, bad)


def test_paper_intelligence_nested_evidence_and_validation():
    schema = _load("paper-intelligence.v1.json")
    good = {
        "schema": "spacemind.paper-intelligence.v1",
        "metadata": {"title": "T", "authors": ["A"]},
        "evidence": [{"page_number": 1, "quote": "long enough quote text"}],
        "validation": {"schema_valid": True, "scientifically_verified": False},
    }
    _validate(schema, good)
    _expect_invalid(schema, {**good, "validation": {"schema_valid": True, "scientifically_verified": True}})


def test_experiment_manifest_nested_input_checksums():
    schema = _load("experiment-manifest.v1.json")
    good = {
        "schema": "spacemind.experiment-manifest.v1",
        "name": "OLS",
        "operation": "ordinary_least_squares",
        "inputs": {"source": {"dataset_id": "d1", "sha256": "a" * 64}},
    }
    _validate(schema, good)
    _expect_invalid(schema, {**good, "operation": "python_exec"})


def test_experiment_result_nested_provenance():
    schema = _load("experiment-result.v1.json")
    good = {
        "schema": "spacemind.experiment-result.v1",
        "result": {"slope": 1.0},
        "provenance": {"manifest": {}, "engine": "spacemind-allowlisted-science-v1"},
        "reproducibility_sha256": "b" * 64,
    }
    _validate(schema, good)
    _expect_invalid(schema, {**good, "reproducibility_sha256": "short"})


def test_experiment_bundle_nested_manifest_and_result():
    schema = _load("experiment-bundle.v1.json")
    good = {
        "schema": "spacemind.experiment-bundle.v1",
        "manifest": {
            "schema": "spacemind.experiment-manifest.v1",
            "name": "x",
            "operation": "descriptive_statistics",
            "inputs": {"s": {"dataset_id": "d", "sha256": "a" * 64}},
        },
        "result": {"schema": "spacemind.experiment-result.v1", "reproducibility_sha256": "c" * 64},
        "dataset_checksums": {"s": "a" * 64},
        "software": {"python": "3.12"},
        "bundle_sha256": "d" * 64,
    }
    _validate(schema, good)
    bad = dict(good)
    bad["manifest"] = {"schema": "spacemind.experiment-manifest.v1", "name": "x", "operation": "hack", "inputs": {"s": {}}}
    _expect_invalid(schema, bad)


def test_research_gap_nested_candidates():
    schema = _load("research-gap-report.v1.json")
    good = {
        "schema": "spacemind.research-gap-report.v1",
        "topic": "T",
        "search": {"searched_sources": ["arXiv"], "search_date": "2026-12-12", "queries": ["q"]},
        "candidates": [{
            "description": "Need larger samples",
            "type": "explicit_author_gap",
            "evidence_strength": "moderate",
            "classification_basis": "evidence_backed",
            "status": "candidate_not_confirmed_novelty",
            "scientifically_verified": False,
            "evidence": [{"paper_id": "p1", "page_number": 1, "quote": "Future work on samples"}],
        }],
        "limitations": ["not novelty"],
    }
    _validate(schema, good)
    bad = dict(good)
    bad["candidates"] = [{
        "description": "x",
        "type": "explicit_author_gap",
        "evidence_strength": "moderate",
        "classification_basis": "evidence_backed",
        "status": "confirmed_novelty",
        "scientifically_verified": False,
        "evidence": [{"paper_id": "p1", "page_number": 1, "quote": "enough text here"}],
    }]
    _expect_invalid(schema, bad)


def test_inaccessible_nested_enums():
    schema = _load("inaccessible-source.v1.json")
    good = {
        "schema": "spacemind.inaccessible-source.v1",
        "retrieval_status": "paywalled",
        "failure_reason": "no access",
        "content_fabricated": False,
    }
    _validate(schema, good)
    _expect_invalid(schema, {**good, "content_fabricated": True})


def test_literature_search_nested_papers():
    schema = _load("literature-search.v1.json")
    good = {
        "schema": "spacemind.literature-search.v1",
        "query": "transit",
        "papers": [{"provider": "arxiv", "title": "A paper"}],
        "providers_requested": ["arxiv"],
    }
    _validate(schema, good)
    _expect_invalid(schema, {**good, "papers": [{"provider": "arxiv"}]})


def test_sha256_fields_reject_non_hex():
    schema = _load("experiment-result.v1.json")
    good = {
        "schema": "spacemind.experiment-result.v1",
        "result": {"slope": 1.0},
        "provenance": {"manifest": {}, "engine": "spacemind-allowlisted-science-v1"},
        "reproducibility_sha256": "b" * 64,
    }
    _validate(schema, good)
    _expect_invalid(schema, {**good, "reproducibility_sha256": "B" * 64})
    _expect_invalid(schema, {**good, "reproducibility_sha256": "g" * 64})
    _expect_invalid(schema, {**good, "reproducibility_sha256": "ab"})

    pages = _load("paper-pages.v1.json")
    page_good = {
        "schema": "spacemind.paper-pages.v1",
        "sha256": "a" * 64,
        "page_count": 1,
        "pages": [{"page_number": 1, "text": "hello", "extraction_status": "extracted"}],
    }
    _validate(pages, page_good)
    _expect_invalid(pages, {**page_good, "sha256": "not-a-hash"})


def test_gap_candidate_requires_classification_basis_and_not_verified():
    schema = _load("research-gap-report.v1.json")
    good = {
        "schema": "spacemind.research-gap-report.v1",
        "topic": "T",
        "search": {"searched_sources": ["arXiv"], "search_date": "2026-12-12", "queries": ["q"]},
        "candidates": [{
            "description": "Need larger samples",
            "type": "explicit_author_gap",
            "evidence_strength": "moderate",
            "classification_basis": "evidence_backed",
            "status": "candidate_not_confirmed_novelty",
            "scientifically_verified": False,
            "evidence": [{"paper_id": "p1", "page_number": 1, "quote": "Future work on samples"}],
        }],
        "limitations": ["not novelty"],
    }
    _validate(schema, good)
    missing = {
        **good,
        "candidates": [{
            "description": "Need larger samples",
            "type": "explicit_author_gap",
            "evidence_strength": "moderate",
            "status": "candidate_not_confirmed_novelty",
            "evidence": [{"paper_id": "p1", "page_number": 1, "quote": "Future work on samples"}],
        }],
    }
    _expect_invalid(schema, missing)
    verified_true = {
        **good,
        "candidates": [{**good["candidates"][0], "scientifically_verified": True}],
    }
    _expect_invalid(schema, verified_true)
