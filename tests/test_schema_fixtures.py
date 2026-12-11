"""Shared schema fixture presence tests (no runtime module imports)."""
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


@pytest.mark.parametrize("name", REQUIRED)
def test_schema_fixture_exists_and_declares_const_id(name):
    path = SCHEMA_DIR / name
    assert path.is_file(), f"Missing schema fixture: {name}"
    data = json.loads(path.read_text())
    assert data.get("$id", "").startswith("spacemind.")
    props = data.get("properties", {})
    assert "schema" in props or "schema" in data.get("required", [])
