"""Safe, deterministic metadata inspection for user-supplied scientific datasets.

This module parses data only; it never evaluates code, follows URLs, or writes files.
The caller is responsible for authenticated ownership and private object storage.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import statistics
import zipfile
from datetime import datetime, timezone
from pathlib import PurePosixPath
from typing import Any

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_ROWS = 100_000
MAX_COLUMNS = 256
MAX_CELL_CHARS = 100_000
PREVIEW_ROWS = 20
SUPPORTED_FORMATS = {"csv", "json", "fits", "fit", "xlsx"}
MAX_XLSX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024
MAX_XLSX_RATIO = 100

class DatasetError(ValueError):
    """An upload is malformed, unsupported, or exceeds an inspection limit."""

def _format_for(filename: str) -> str:
    if not isinstance(filename, str) or len(filename) > 255 or "\x00" in filename:
        raise DatasetError("Invalid filename.")
    suffix = PurePosixPath(filename.replace("\\", "/")).suffix.lower().lstrip(".")
    if suffix not in SUPPORTED_FORMATS:
        raise DatasetError("Supported formats are CSV, JSON, XLSX and FITS.")
    return "fits" if suffix in {"fits", "fit"} else suffix

def _scalar(value: Any) -> Any:
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        return value
    raise DatasetError("Dataset cells must contain scalar values only.")

def _records_csv(raw: bytes) -> tuple[list[str], list[dict[str, Any]]]:
    try:
        text = raw.decode("utf-8-sig", errors="strict")
    except UnicodeDecodeError as exc:
        raise DatasetError("CSV must use UTF-8 encoding.") from exc
    if not text.strip():
        raise DatasetError("The uploaded dataset is empty.")
    try:
        reader = csv.DictReader(io.StringIO(text, newline=""), strict=True)
        raw_headers = reader.fieldnames
        if not raw_headers or any(not h or not h.strip() for h in raw_headers):
            raise DatasetError("CSV requires non-empty column headers.")
        headers = [h.strip() for h in raw_headers]
        if len(headers) != len(set(headers)):
            raise DatasetError("CSV column names must be unique.")
        if len(headers) > MAX_COLUMNS:
            raise DatasetError(f"Datasets may contain at most {MAX_COLUMNS} columns.")
        rows = []
        for row in reader:
            if None in row:
                raise DatasetError("A CSV row contains more values than the header.")
            if len(rows) >= MAX_ROWS:
                raise DatasetError(f"Datasets may contain at most {MAX_ROWS} rows.")
            normalized = {}
            for original, key in zip(raw_headers, headers):
                value = row.get(original)
                if value is not None and len(value) > MAX_CELL_CHARS:
                    raise DatasetError("A cell exceeds the maximum permitted length.")
                normalized[key] = value if value not in ("", None) else None
            rows.append(normalized)
        return headers, rows
    except csv.Error as exc:
        raise DatasetError("The CSV file is malformed.") from exc

def _records_json(raw: bytes) -> tuple[list[str], list[dict[str, Any]]]:
    try:
        payload = json.loads(
            raw.decode("utf-8-sig", errors="strict"),
            parse_constant=lambda value: (_ for _ in ()).throw(ValueError(f"Invalid JSON constant: {value}")),
        )
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        raise DatasetError("JSON must be valid UTF-8 JSON.") from exc
    if isinstance(payload, dict):
        payload = payload.get("rows")
    if not isinstance(payload, list) or not payload or not all(isinstance(x, dict) for x in payload):
        raise DatasetError("JSON must be a non-empty array of row objects, or an object with a rows array.")
    if len(payload) > MAX_ROWS:
        raise DatasetError(f"Datasets may contain at most {MAX_ROWS} rows.")
    headers = list(dict.fromkeys(k for row in payload for k in row))
    if not headers or len(headers) > MAX_COLUMNS:
        raise DatasetError(f"JSON datasets must contain 1–{MAX_COLUMNS} columns.")
    rows = []
    for row in payload:
        normalized = {}
        for key in headers:
            value = row.get(key)
            if isinstance(value, str) and len(value) > MAX_CELL_CHARS:
                raise DatasetError("A cell exceeds the maximum permitted length.")
            normalized[key] = _scalar(value)
        rows.append(normalized)
    return headers, rows

def _records_fits(raw: bytes) -> tuple[list[str], list[dict[str, Any]]]:
    try:
        from astropy.table import Table
    except ImportError as exc:
        raise DatasetError("FITS inspection requires the optional Astropy dependency.") from exc
    try:
        table = Table.read(io.BytesIO(raw), format="fits")
    except Exception as exc:
        raise DatasetError("The FITS file could not be parsed.") from exc
    headers = list(table.colnames)
    if not headers or len(headers) > MAX_COLUMNS:
        raise DatasetError(f"FITS datasets must contain 1–{MAX_COLUMNS} columns.")
    if len(table) > MAX_ROWS:
        raise DatasetError(f"Datasets may contain at most {MAX_ROWS} rows.")
    rows = []
    for record in table:
        row = {}
        for key in headers:
            value = record[key]
            if getattr(value, "mask", False):
                row[key] = None
            elif hasattr(value, "item"):
                row[key] = _scalar(value.item())
            else:
                row[key] = _scalar(value)
        rows.append(row)
    return headers, rows


def _records_xlsx(raw: bytes) -> tuple[list[str], list[dict[str, Any]]]:
    """Read the first worksheet without evaluating formulas or extracting files."""
    try:
        import openpyxl
    except ImportError as exc:
        raise DatasetError("XLSX inspection requires the optional openpyxl dependency.") from exc
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            members = archive.infolist()
            if len(members) > 2_000:
                raise DatasetError("The XLSX archive contains too many entries.")
            total_size = sum(item.file_size for item in members)
            if total_size > MAX_XLSX_UNCOMPRESSED_BYTES:
                raise DatasetError("The expanded XLSX workbook exceeds the inspection limit.")
            for item in members:
                if item.file_size and item.file_size / max(item.compress_size, 1) > MAX_XLSX_RATIO:
                    raise DatasetError("The XLSX archive has an unsafe compression ratio.")
            if not any(item.filename == "xl/workbook.xml" for item in members):
                raise DatasetError("The uploaded XLSX workbook is invalid.")
        workbook = openpyxl.load_workbook(
            io.BytesIO(raw), read_only=True, data_only=True, keep_links=False
        )
        try:
            if not workbook.worksheets:
                raise DatasetError("The XLSX workbook contains no worksheets.")
            sheet = workbook.worksheets[0]
            if sheet.max_column > MAX_COLUMNS:
                raise DatasetError(f"Datasets may contain at most {MAX_COLUMNS} columns.")
            if sheet.max_row > MAX_ROWS + 1:
                raise DatasetError(f"Datasets may contain at most {MAX_ROWS} rows.")
            iterator = sheet.iter_rows(values_only=True)
            try:
                first_row = next(iterator)
            except StopIteration as exc:
                raise DatasetError("The first worksheet is empty.") from exc
            headers = [str(value).strip() if value is not None else "" for value in first_row]
            while headers and not headers[-1]:
                headers.pop()
            if not headers or any(not value for value in headers):
                raise DatasetError("The first worksheet requires non-empty column headers.")
            if len(headers) != len(set(headers)):
                raise DatasetError("XLSX column names must be unique.")
            if len(headers) > MAX_COLUMNS:
                raise DatasetError(f"Datasets may contain at most {MAX_COLUMNS} columns.")
            rows = []
            for values in iterator:
                if all(value is None for value in values):
                    continue
                if len(rows) >= MAX_ROWS:
                    raise DatasetError(f"Datasets may contain at most {MAX_ROWS} rows.")
                normalized = {}
                for index, header in enumerate(headers):
                    value = values[index] if index < len(values) else None
                    if isinstance(value, (datetime,)):
                        value = value.isoformat()
                    elif hasattr(value, "isoformat") and not isinstance(value, str):
                        value = value.isoformat()
                    if isinstance(value, str) and len(value) > MAX_CELL_CHARS:
                        raise DatasetError("A cell exceeds the maximum permitted length.")
                    normalized[header] = _scalar(value)
                rows.append(normalized)
            return headers, rows
        finally:
            workbook.close()
    except DatasetError:
        raise
    except Exception as exc:
        raise DatasetError("The XLSX workbook could not be parsed safely.") from exc

def _numeric(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        number = float(value)
    elif isinstance(value, str) and value.strip():
        try:
            number = float(value)
        except ValueError:
            return None
    else:
        return None
    return number if math.isfinite(number) else None

def _column_summary(name: str, values: list[Any]) -> dict[str, Any]:
    present = [v for v in values if v is not None]
    nums = [n for v in present if (n := _numeric(v)) is not None]
    kind = "empty" if not present else ("numeric" if len(nums) == len(present) else
        "boolean" if all(isinstance(v, bool) for v in present) else
        "string" if all(isinstance(v, str) for v in present) else "mixed")
    summary: dict[str, Any] = {
        "name": name,
        "inferred_type": kind,
        "missing_count": len(values) - len(present),
        "non_missing_count": len(present),
        "unique_count": len({json.dumps(v, sort_keys=True, ensure_ascii=False) for v in present}),
    }
    if kind == "numeric" and nums:
        ordered = sorted(nums)
        summary["numeric"] = {
            "min": ordered[0],
            "max": ordered[-1],
            "mean": statistics.fmean(nums),
            "median": statistics.median(nums),
            "sample_stddev": statistics.stdev(nums) if len(nums) > 1 else None,
        }
    return summary

def inspect_dataset(filename: str, content: bytes | bytearray | memoryview) -> dict[str, Any]:
    """Parse a bounded CSV/JSON/FITS upload and return preview, metadata and summaries."""
    fmt = _format_for(filename)
    raw = bytes(content)
    if not raw:
        raise DatasetError("The uploaded dataset is empty.")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise DatasetError(f"Dataset exceeds the {MAX_UPLOAD_BYTES // (1024 * 1024)} MB inspection limit.")
    if fmt == "csv":
        headers, rows = _records_csv(raw)
    elif fmt == "json":
        headers, rows = _records_json(raw)
    elif fmt == "xlsx":
        headers, rows = _records_xlsx(raw)
    else:
        headers, rows = _records_fits(raw)
    if not rows:
        raise DatasetError("The dataset contains headers but no data rows.")
    columns = [_column_summary(name, [row[name] for row in rows]) for name in headers]
    warnings = [
        "Numeric summaries do not account for units, calibration, uncertainty, selection effects or domain-specific quality flags."
    ]
    if fmt == "csv":
        warnings.append("CSV values remain strings in the preview; numeric summaries are inferred without modifying source values.")
    warnings.append("Column types are inferred from observed values; they are not a scientific schema.")
    return {
        "schema": "spacemind.dataset-inspection.v1",
        "dataset": {
            "filename": PurePosixPath(filename.replace("\\", "/")).name,
            "format": fmt,
            "size_bytes": len(raw),
            "sha256": hashlib.sha256(raw).hexdigest(),
            "inspected_at": datetime.now(timezone.utc).isoformat(),
            "row_count": len(rows),
            "column_count": len(headers),
            "preview_row_count": min(len(rows), PREVIEW_ROWS),
            "truncated": len(rows) > PREVIEW_ROWS,
        },
        "columns": columns,
        "preview": rows[:PREVIEW_ROWS],
        "warnings": warnings,
    }
