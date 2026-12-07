"""Auditable, allow-listed scientific experiment execution.

This runner deliberately does not execute uploaded Python, shell commands,
notebooks, package installation, network requests, or arbitrary user code.
"""
from __future__ import annotations

import hashlib
import json
import platform
from typing import Any

from .analysis import descriptive_statistics, ordinary_least_squares, pearson_correlation

SCHEMA = "spacemind.experiment-manifest.v1"
OPERATIONS = {"descriptive_statistics", "pearson_correlation", "ordinary_least_squares"}


class ExperimentError(ValueError):
    """Raised for invalid or unsupported experiment manifests."""


def _canonical(value: Any) -> bytes:
    try:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ExperimentError("Experiment inputs and outputs must be finite JSON-compatible values.") from exc


def validate_manifest(manifest: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(manifest, dict) or manifest.get("schema") != SCHEMA:
        raise ExperimentError("A supported SpaceMind experiment manifest is required.")
    name = manifest.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 200:
        raise ExperimentError("Experiment name is required and must be at most 200 characters.")
    operation = manifest.get("operation")
    if operation not in OPERATIONS:
        raise ExperimentError("The requested operation is not in the safe analysis allow-list.")
    inputs = manifest.get("inputs")
    if not isinstance(inputs, dict) or not inputs:
        raise ExperimentError("At least one input dataset reference is required.")
    for key, value in inputs.items():
        if not isinstance(key, str) or not isinstance(value, dict):
            raise ExperimentError("Input references must be named objects.")
        checksum = value.get("sha256")
        if not isinstance(checksum, str) or len(checksum) != 64 or any(c not in "0123456789abcdef" for c in checksum):
            raise ExperimentError("Every input must include a lowercase SHA-256 checksum.")
        if not isinstance(value.get("dataset_id"), str) or not value["dataset_id"]:
            raise ExperimentError("Every input must include a dataset ID.")
    params = manifest.get("parameters", {})
    if not isinstance(params, dict) or len(params) > 50:
        raise ExperimentError("Experiment parameters must be an object with at most 50 fields.")
    return {
        "schema": SCHEMA,
        "name": name.strip(),
        "operation": operation,
        "inputs": inputs,
        "parameters": params,
        "notes": str(manifest.get("notes", ""))[:4000],
    }


def run_experiment(manifest: dict[str, Any], datasets: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """Run a deterministic allow-listed operation on pre-inspected numeric columns."""
    spec = validate_manifest(manifest)
    if not isinstance(datasets, dict):
        raise ExperimentError("Datasets must be provided as a mapping.")
    for alias, ref in spec["inputs"].items():
        dataset = datasets.get(alias)
        if not isinstance(dataset, dict) or dataset.get("dataset_id") != ref["dataset_id"]:
            raise ExperimentError("A referenced input dataset is missing or does not match.")
        if dataset.get("sha256") != ref["sha256"]:
            raise ExperimentError("Input dataset checksum mismatch; refusing to run.")
        if not isinstance(dataset.get("columns"), dict):
            raise ExperimentError("Input dataset columns must be an inspected column mapping.")

    params = spec["parameters"]
    op = spec["operation"]
    if op == "descriptive_statistics":
        alias = params.get("dataset", next(iter(spec["inputs"])))
        column = params.get("column")
        values = datasets[alias]["columns"].get(column) if isinstance(column, str) else None
        result = descriptive_statistics(values)
    elif op in {"pearson_correlation", "ordinary_least_squares"}:
        left_alias, right_alias = params.get("x_dataset", next(iter(spec["inputs"]))), params.get("y_dataset", next(iter(spec["inputs"])))
        x_col, y_col = params.get("x_column"), params.get("y_column")
        x = datasets[left_alias]["columns"].get(x_col) if left_alias in datasets and isinstance(x_col, str) else None
        y = datasets[right_alias]["columns"].get(y_col) if right_alias in datasets and isinstance(y_col, str) else None
        if op == "pearson_correlation":
            result = {"pearson_r": pearson_correlation(x, y)}
        else:
            result = ordinary_least_squares(x, y)
    else:
        raise ExperimentError("Unsupported experiment operation.")
    provenance = {
        "manifest": spec,
        "input_checksums": {key: ref["sha256"] for key, ref in sorted(spec["inputs"].items())},
        "runtime": {"python": platform.python_version()},
        "engine": "spacemind-allowlisted-science-v1",
        "result": result,
    }
    return {
        "schema": "spacemind.experiment-result.v1",
        "result": result,
        "provenance": provenance,
        "reproducibility_sha256": hashlib.sha256(_canonical(provenance)).hexdigest(),
        "limitations": [
            "Only built-in deterministic analysis operations are executable; arbitrary code is never run.",
            "The result records the Python runtime but does not capture a complete OS/container image.",
            "The caller must retain the referenced source files and manifest to reproduce the run.",
        ],
    }


def compare_experiment_results(left: dict[str, Any], right: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(left, dict) or not isinstance(right, dict):
        raise ExperimentError("Two experiment results are required.")
    a, b = left.get("provenance"), right.get("provenance")
    if not isinstance(a, dict) or not isinstance(b, dict):
        raise ExperimentError("Both results must contain provenance.")
    return {
        "schema": "spacemind.experiment-comparison.v1",
        "same_manifest": _canonical(a.get("manifest")) == _canonical(b.get("manifest")),
        "same_inputs": _canonical(a.get("input_checksums")) == _canonical(b.get("input_checksums")),
        "same_engine": a.get("engine") == b.get("engine"),
        "same_result": _canonical(a.get("result")) == _canonical(b.get("result")),
        "left_reproducibility_sha256": left.get("reproducibility_sha256"),
        "right_reproducibility_sha256": right.get("reproducibility_sha256"),
        "limitations": ["This compares recorded metadata and numerical outputs; it is not an independent scientific replication."],
    }
