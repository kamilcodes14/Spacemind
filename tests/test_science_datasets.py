import hashlib
import json

import pytest

from src.science.datasets import DatasetValidationError, inspect_dataset


def test_csv_inspection_profiles_numeric_and_missing_values():
    raw = b"time,flux,quality\n1,10.0,0\n2,12.0,0\n3,,1\n"
    result = inspect_dataset("lightcurve.csv", raw)

    assert result["sha256"] == hashlib.sha256(raw).hexdigest()
    assert result["row_count"] == 3
    assert result["column_count"] == 3
    profiles = {column["name"]: column for column in result["columns"]}
    assert profiles["time"]["inferred_type"] == "integer"
    assert profiles["flux"]["inferred_type"] == "number"
    assert profiles["flux"]["missing_count"] == 1
    assert profiles["flux"]["mean"] == 11.0
    assert profiles["quality"]["maximum"] == 1.0


def test_json_array_of_objects_is_supported():
    raw = json.dumps([{"wavelength": 400, "intensity": 1.2}, {"wavelength": 500, "intensity": 2.4}]).encode()
    result = inspect_dataset("spectrum.json", raw)
    assert result["format"] == "json"
    assert result["row_count"] == 2
    assert result["columns"][0]["minimum"] == 400.0


@pytest.mark.parametrize(
    ("filename", "content", "message"),
    [
        ("data.exe", b"hello", "Supported"),
        ("empty.csv", b"", "empty"),
        ("binary.csv", b"a,b\n1,\x00\n", "binary"),
        ("broken.json", b"{", "malformed"),
        ("object.json", b'{"a":1}', "array of row objects"),
        ("duplicate.csv", b"a,a\n1,2\n", "unique"),
        ("ragged.csv", b"a,b\n1,2,3\n", "more values"),
        ("nested.json", b'[{"a":{"x":1}}]', "Nested"),
        ("empty-rows.csv", b"a,b\n", "no data rows"),
    ],
)
def test_invalid_uploads_are_rejected(filename, content, message):
    with pytest.raises(DatasetValidationError, match=message):
        inspect_dataset(filename, content)


def test_dataset_preview_is_bounded():
    raw = ("value\n" + "".join(f"{i}\n" for i in range(25))).encode()
    result = inspect_dataset("values.csv", raw)
    assert len(result["preview"]) == 20
    assert result["truncated_preview"] is True
