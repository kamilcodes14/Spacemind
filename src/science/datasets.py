"""Safe, deterministic inspection for tabular scientific datasets.

This module deliberately has no web-framework or database dependency. Callers
must enforce user ownership and storage authorization before and after using it.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any, Iterable

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
MAX_ROWS = 100_000
MAX_COLUMNS = 100
PREVIEW_ROWS = 20
MAX_CELL_CHARS = 100_000
NULL_STRINGS = {"", "na", "n/a", "null", "none", "nan"}


class DatasetValidationError(ValueError):
    """Raised when uploaded bytes are not a supported, bounded tabular dataset."""


@dataclass(frozen=True)
class ColumnProfile:
    name: str
    inferred_type: str
    missing_count: int
    non_missing_count: int
    minimum: float | None = None
    maximum: float | None = None
    mean: float | None = None
    median: float | None = None


def _is_missing(value: Any) -> bool:
    return value is None or (isinstance(value, str) and value.strip().lower() in NULL_STRINGS)


def _numeric_values(values: Iterable[Any]) -> list[float] | None:
    result: list[float] = []
    for value in values:
        if _is_missing(value):
            continue
        if isinstance(value, bool):
            return None
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(number):
            return None
        result.append(number)
    return result


def _median(sorted_values: list[float]) -> float | None:
    if not sorted_values:
        return None
    middle = len(sorted_values) // 2
    if len(sorted_values) % 2:
        return sorted_values[middle]
    return (sorted_values[middle - 1] + sorted_values[middle]) / 2


def _profile(name: str, values: list[Any]) -> ColumnProfile:
    present = [value for value in values if not _is_missing(value)]
    numeric = _numeric_values(values)
    if not present:
        inferred = "empty"
    elif numeric is not None:
        inferred = "integer" if all(float(v).is_integer() for v in numeric) else "number"
    else:
        parsed_dates = 0
        for value in present[: min(len(present), 100)]:
            if not isinstance(value, str):
                continue
            try:
                datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
                parsed_dates += 1
            except ValueError:
                pass
        inferred = "datetime" if parsed_dates == min(len(present), 100) else "string"

    if inferred not in {"integer", "number"}:
        return ColumnProfile(name, inferred, len(values) - len(present), len(present))
    ordered = sorted(numeric or [])
    return ColumnProfile(
        name=name,
        inferred_type=inferred,
        missing_count=len(values) - len(present),
        non_missing_count=len(present),
        minimum=ordered[0] if ordered else None,
        maximum=ordered[-1] if ordered else None,
        mean=(sum(ordered) / len(ordered)) if ordered else None,
        median=_median(ordered),
    )


def _validate_rows(rows: list[dict[str, Any]]) -> tuple[list[str], list[dict[str, Any]]]:
    if not rows:
        raise DatasetValidationError("The dataset contains no data rows.")
    if len(rows) > MAX_ROWS:
        raise DatasetValidationError(f"Datasets are limited to {MAX_ROWS:,} rows.")
    if not all(isinstance(row, dict) for row in rows):
        raise DatasetValidationError("JSON datasets must be an array of objects.")
    columns = list(rows[0].keys())
    if not columns or len(columns) > MAX_COLUMNS:
        raise DatasetValidationError(f"Datasets must contain 1–{MAX_COLUMNS} columns.")
    if any(not isinstance(key, str) or not key.strip() for key in columns):
        raise DatasetValidationError("Every column must have a non-empty string name.")
    if len(set(columns)) != len(columns):
        raise DatasetValidationError("Column names must be unique.")
    normalized = []
    for index, row in enumerate(rows):
        if set(row.keys()) - set(columns):
            raise DatasetValidationError(f"Row {index + 1} contains unexpected columns.")
        item = {key: row.get(key) for key in columns}
        for value in item.values():
            if isinstance(value, (dict, list)):
                raise DatasetValidationError("Nested objects and arrays are not supported in table cells.")
            if isinstance(value, str) and len(value) > MAX_CELL_CHARS:
                raise DatasetValidationError("A cell exceeds the maximum supported length.")
        normalized.append(item)
    return columns, normalized


def inspect_dataset(filename: str, content: bytes) -> dict[str, Any]:
    """Validate CSV/JSON bytes and return a bounded preview and column profile."""
    if not isinstance(filename, str) or not filename or len(filename) > 255:
        raise DatasetValidationError("A valid filename is required.")
    suffix = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if suffix not in {"csv", "json"}:
        raise DatasetValidationError("Supported tabular formats are CSV and JSON.")
    if not isinstance(content, bytes) or not content:
        raise DatasetValidationError("The uploaded file is empty.")
    if len(content) > MAX_UPLOAD_BYTES:
        raise DatasetValidationError(f"Files are limited to {MAX_UPLOAD_BYTES // (1024 * 1024)} MiB.")
    if b"\x00" in content:
        raise DatasetValidationError("The file contains binary data, not a supported text table.")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise DatasetValidationError("The file must use UTF-8 text encoding.") from exc

    if suffix == "json":
        try:
            payload = json.loads(text)
        except json.JSONDecodeError as exc:
            raise DatasetValidationError("The JSON file is malformed.") from exc
        if not isinstance(payload, list):
            raise DatasetValidationError("JSON datasets must be an array of row objects.")
        columns, rows = _validate_rows(payload)
    else:
        try:
            reader = csv.DictReader(io.StringIO(text, newline=""))
            columns = reader.fieldnames or []
            if not columns or len(columns) > MAX_COLUMNS:
                raise DatasetValidationError(f"CSV files must contain 1–{MAX_COLUMNS} columns.")
            if any(not name or not name.strip() for name in columns):
                raise DatasetValidationError("CSV headers must be non-empty.")
            if len(set(columns)) != len(columns):
                raise DatasetValidationError("CSV column names must be unique.")
            rows = []
            for index, row in enumerate(reader, start=1):
                if index > MAX_ROWS:
                    raise DatasetValidationError(f"Datasets are limited to {MAX_ROWS:,} rows.")
                if None in row:
                    raise DatasetValidationError(f"CSV row {index} has more values than its header.")
                if any(len(value) > MAX_CELL_CHARS for value in row.values() if value is not None):
                    raise DatasetValidationError("A cell exceeds the maximum supported length.")
                rows.append(row)
        except csv.Error as exc:
            raise DatasetValidationError("The CSV file is malformed.") from exc
        columns, rows = _validate_rows(rows)

    profiles = [_profile(name, [row[name] for row in rows]) for name in columns]
    return {
        "schema": "spacemind.dataset-inspection.v1",
        "filename": filename,
        "format": suffix,
        "size_bytes": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
        "row_count": len(rows),
        "column_count": len(columns),
        "columns": [asdict(profile) for profile in profiles],
        "preview": rows[:PREVIEW_ROWS],
        "truncated_preview": len(rows) > PREVIEW_ROWS,
        "limitations": [
            "Type inference is heuristic and is not a scientific validation.",
            "Numeric summaries ignore missing values and reject non-finite numeric values from numeric inference.",
            "CSV and JSON are supported by this first server-side inspection module; Excel and FITS need dedicated validators.",
        ],
    }
