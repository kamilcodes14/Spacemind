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
BUNDLE_SCHEMA = "spacemind.experiment-bundle.v1"


class ExperimentError(ValueError):
    """Raised for invalid or unsupported experiment manifests."""


def _canonical(value: Any) -> bytes:
    try:
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError) as exc:
        raise ExperimentError("Experiment inputs and outputs must be finite JSON-compatible values.") from exc


def _is_sha256_hex(value: Any) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _verify_result_integrity(result: dict[str, Any]) -> None:
    """Recompute reproducibility_sha256 and ensure top-level result matches provenance."""
    if not isinstance(result, dict) or result.get("schema") != "spacemind.experiment-result.v1":
        raise ExperimentError("A validated experiment result is required.")
    prov = result.get("provenance")
    if not isinstance(prov, dict):
        raise ExperimentError("Result provenance is required.")
    recorded = result.get("reproducibility_sha256")
    if not _is_sha256_hex(recorded):
        raise ExperimentError("Result is missing a valid reproducibility SHA-256.")
    expected = hashlib.sha256(_canonical(prov)).hexdigest()
    if recorded != expected:
        raise ExperimentError(
            "Result reproducibility_sha256 does not match canonical provenance; refusing integrity failure."
        )
    if "result" not in prov:
        raise ExperimentError("Provenance must record the result used to compute the integrity hash.")
    if _canonical(result.get("result")) != _canonical(prov.get("result")):
        raise ExperimentError(
            "Top-level result does not match the result recorded in provenance; refusing inconsistency."
        )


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
        if not _is_sha256_hex(checksum):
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


def _require_declared_alias(alias: Any, declared: dict[str, dict[str, Any]], field: str) -> str:
    if not isinstance(alias, str) or not alias:
        raise ExperimentError(f"Parameter {field} must name a dataset alias declared in the manifest inputs.")
    if alias not in declared:
        raise ExperimentError(
            f"Parameter {field}={alias!r} is not declared in the experiment manifest inputs; "
            "undeclared datasets cannot be analysed."
        )
    return alias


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
    used_aliases: list[str] = []
    if op == "descriptive_statistics":
        default_alias = next(iter(spec["inputs"]))
        alias = _require_declared_alias(params.get("dataset", default_alias), spec["inputs"], "dataset")
        used_aliases = [alias]
        column = params.get("column")
        values = datasets[alias]["columns"].get(column) if isinstance(column, str) else None
        result = descriptive_statistics(values)
    elif op in {"pearson_correlation", "ordinary_least_squares"}:
        default_alias = next(iter(spec["inputs"]))
        left_alias = _require_declared_alias(params.get("x_dataset", default_alias), spec["inputs"], "x_dataset")
        right_alias = _require_declared_alias(params.get("y_dataset", default_alias), spec["inputs"], "y_dataset")
        used_aliases = list(dict.fromkeys([left_alias, right_alias]))
        x_col, y_col = params.get("x_column"), params.get("y_column")
        x = datasets[left_alias]["columns"].get(x_col) if isinstance(x_col, str) else None
        y = datasets[right_alias]["columns"].get(y_col) if isinstance(y_col, str) else None
        if op == "pearson_correlation":
            result = {"pearson_r": pearson_correlation(x, y)}
        else:
            result = ordinary_least_squares(x, y)
    else:
        raise ExperimentError("Unsupported experiment operation.")

    used_checksums = {
        alias: {
            "dataset_id": spec["inputs"][alias]["dataset_id"],
            "sha256": spec["inputs"][alias]["sha256"],
        }
        for alias in used_aliases
    }
    provenance = {
        "manifest": spec,
        "input_checksums": {alias: meta["sha256"] for alias, meta in sorted(used_checksums.items())},
        "used_datasets": used_checksums,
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
            "Only dataset aliases declared in the manifest and selected by operation parameters are analysed.",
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
        "limitations": [
            "This compares recorded metadata and numerical outputs; it is not an independent scientific replication."
        ],
    }


def export_experiment_bundle(
    manifest: dict[str, Any],
    result: dict[str, Any],
    *,
    dataset_checksums: dict[str, str] | None = None,
    software: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Serialize a self-contained experiment bundle for export and recovery."""
    spec = validate_manifest(manifest)
    _verify_result_integrity(result)
    prov = result["provenance"]
    if _canonical(prov.get("manifest")) != _canonical(spec):
        raise ExperimentError("Result provenance manifest does not match the export manifest.")

    checksums = dataset_checksums or {
        key: ref["sha256"] for key, ref in sorted(spec["inputs"].items())
    }
    if not isinstance(checksums, dict) or not checksums:
        raise ExperimentError("Dataset checksums are required in the bundle.")
    for key, value in checksums.items():
        if not isinstance(key, str) or not _is_sha256_hex(value):
            raise ExperimentError("Dataset checksums must map names to lowercase SHA-256 hex strings.")
    for key, ref in spec["inputs"].items():
        if checksums.get(key) != ref["sha256"]:
            raise ExperimentError("Bundle dataset checksums do not match the manifest inputs.")

    software_meta = {
        "python": platform.python_version(),
        "engine": "spacemind-allowlisted-science-v1",
        "platform": platform.platform(),
    }
    if software:
        if not isinstance(software, dict) or len(software) > 50:
            raise ExperimentError("Software metadata must be an object with at most 50 fields.")
        for k, v in software.items():
            if not isinstance(k, str):
                raise ExperimentError("Software metadata keys must be strings.")
            if not isinstance(v, (str, int, float, bool)) and v is not None:
                raise ExperimentError("Software metadata values must be JSON scalars.")
            software_meta[k] = v

    bundle = {
        "schema": BUNDLE_SCHEMA,
        "manifest": spec,
        "result": {
            "schema": result["schema"],
            "result": result["result"],
            "provenance": prov,
            "reproducibility_sha256": result["reproducibility_sha256"],
            "limitations": result.get("limitations", []),
        },
        "dataset_checksums": dict(sorted(checksums.items())),
        "software": software_meta,
        "limitations": [
            "The bundle does not embed dataset bytes; matching SHA-256 inputs must be supplied to re-run.",
            "Only allow-listed deterministic operations are reproducible through this engine.",
            "Software metadata is incomplete relative to a full container or OS image.",
        ],
    }
    bundle["bundle_sha256"] = hashlib.sha256(_canonical({
        "manifest": bundle["manifest"],
        "result": bundle["result"],
        "dataset_checksums": bundle["dataset_checksums"],
        "software": bundle["software"],
    })).hexdigest()
    return bundle


def load_experiment_bundle(
    bundle: dict[str, Any],
    *,
    current_dataset_checksums: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Validate and load an exported experiment bundle; reject corruption and input drift."""
    if not isinstance(bundle, dict) or bundle.get("schema") != BUNDLE_SCHEMA:
        raise ExperimentError("A supported SpaceMind experiment bundle is required.")
    manifest = bundle.get("manifest")
    result = bundle.get("result")
    checksums = bundle.get("dataset_checksums")
    software = bundle.get("software")
    recorded = bundle.get("bundle_sha256")
    if not _is_sha256_hex(recorded):
        raise ExperimentError("Bundle is missing a valid bundle_sha256.")
    if not isinstance(checksums, dict) or not checksums:
        raise ExperimentError("Bundle dataset checksums are required.")
    if not isinstance(software, dict):
        raise ExperimentError("Bundle software metadata is required.")

    expected = hashlib.sha256(_canonical({
        "manifest": manifest,
        "result": result,
        "dataset_checksums": dict(sorted(checksums.items())) if isinstance(checksums, dict) else checksums,
        "software": software,
    })).hexdigest()
    if recorded != expected:
        raise ExperimentError("Bundle checksum mismatch; refusing to load corrupted or tampered bundle.")

    spec = validate_manifest(manifest if isinstance(manifest, dict) else {})
    if not isinstance(result, dict) or result.get("schema") != "spacemind.experiment-result.v1":
        raise ExperimentError("Bundle result is invalid.")
    _verify_result_integrity(result)
    prov = result["provenance"]
    if _canonical(prov.get("manifest")) != _canonical(spec):
        raise ExperimentError("Bundle result provenance does not match its manifest.")
    for key, ref in spec["inputs"].items():
        if checksums.get(key) != ref["sha256"]:
            raise ExperimentError("Bundle dataset checksums do not match the manifest.")
    for key, value in checksums.items():
        if not _is_sha256_hex(value):
            raise ExperimentError("Bundle contains an invalid dataset checksum.")

    if current_dataset_checksums is not None:
        if not isinstance(current_dataset_checksums, dict):
            raise ExperimentError("current_dataset_checksums must be a mapping of alias to SHA-256.")
        for key, ref in spec["inputs"].items():
            current = current_dataset_checksums.get(key)
            if current is None:
                raise ExperimentError(f"Current checksum missing for input {key!r}; cannot verify input drift.")
            if not _is_sha256_hex(current):
                raise ExperimentError(f"Current checksum for input {key!r} is not a valid lowercase SHA-256.")
            if current != ref["sha256"]:
                raise ExperimentError(
                    f"Input dataset checksum drift detected for {key!r}; refusing to load bundle."
                )

    return {
        "schema": BUNDLE_SCHEMA,
        "manifest": spec,
        "result": result,
        "dataset_checksums": dict(sorted(checksums.items())),
        "software": software,
        "bundle_sha256": recorded,
        "limitations": bundle.get("limitations", []),
        "input_drift_checked": current_dataset_checksums is not None,
    }
