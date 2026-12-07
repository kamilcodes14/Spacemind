import unittest
from src.science.datasets import DatasetError, inspect_dataset

class DatasetInspectionTests(unittest.TestCase):
    def test_csv_numeric_summary_and_hash(self):
        raw = b"time,flux,flag\n1,0.9,true\n2,1.1,false\n3,,true\n"
        result = inspect_dataset("curve.csv", raw)
        self.assertEqual(result["dataset"]["row_count"], 3)
        self.assertEqual(result["dataset"]["format"], "csv")
        self.assertEqual(result["columns"][1]["numeric"]["mean"], 1.0)
        self.assertEqual(result["columns"][1]["missing_count"], 1)
        self.assertEqual(len(result["dataset"]["sha256"]), 64)
        self.assertIsNone(result["preview"][2]["flux"])

    def test_json_rows_and_scalar_validation(self):
        result = inspect_dataset("sample.json", b'{"rows":[{"x":1,"y":2},{"x":3}]}')
        self.assertEqual(result["dataset"]["column_count"], 2)
        self.assertEqual(result["columns"][0]["numeric"]["max"], 3.0)
        self.assertEqual(result["columns"][1]["missing_count"], 1)
        with self.assertRaises(DatasetError):
            inspect_dataset("bad.json", b'[{"x":{"nested":true}}]')

    def test_rejects_malformed_or_ambiguous_csv(self):
        with self.assertRaises(DatasetError):
            inspect_dataset("x.csv", b"a,a\n1,2\n")
        with self.assertRaises(DatasetError):
            inspect_dataset("x.csv", b"a,b\n1,2,3\n")
        with self.assertRaises(DatasetError):
            inspect_dataset("x.csv", b"\xff")

    def test_rejects_empty_unsupported_and_oversized_inputs(self):
        for name, raw in [("x.exe", b"1"), ("x.csv", b""), ("x.csv", b"a\n")]:
            with self.assertRaises(DatasetError):
                inspect_dataset(name, raw)
        with self.assertRaises(DatasetError):
            inspect_dataset("x.csv", b"x" * (20 * 1024 * 1024 + 1))

    def test_json_types_and_nonfinite_numbers(self):
        result = inspect_dataset("x.json", b'[{"v":1},{"v":2.5},{"v":null}]')
        self.assertEqual(result["columns"][0]["numeric"]["mean"], 1.75)
        with self.assertRaises(DatasetError):
            inspect_dataset("x.json", b'[{"v":NaN}]')


    def test_row_column_cell_and_preview_limits(self):
        too_many_rows = b"x\n" + b"1\n" * 100_001
        with self.assertRaises(DatasetError):
            inspect_dataset("rows.csv", too_many_rows)
        too_many_columns = (",".join(f"c{i}" for i in range(257)) + "\n").encode() + (",".join("1" for _ in range(257)) + "\n").encode()
        with self.assertRaises(DatasetError):
            inspect_dataset("columns.csv", too_many_columns)
        with self.assertRaises(DatasetError):
            inspect_dataset("cell.csv", ("x\n" + "a" * 100_001 + "\n").encode())
        preview = inspect_dataset("preview.csv", ("x\n" + "".join(f"{i}\n" for i in range(25))).encode())
        self.assertEqual(preview["dataset"]["preview_row_count"], 20)
        self.assertTrue(preview["dataset"]["truncated"])


    def test_xlsx_first_sheet_inspection_and_numeric_summary(self):
        import io
        import pytest
        openpyxl = pytest.importorskip("openpyxl")
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.append(["time", "flux", "flag"])
        sheet.append([1, 0.9, True])
        sheet.append([2, 1.1, False])
        buffer = io.BytesIO()
        workbook.save(buffer)
        result = inspect_dataset("curve.xlsx", buffer.getvalue())
        self.assertEqual(result["dataset"]["format"], "xlsx")
        self.assertEqual(result["dataset"]["row_count"], 2)
        self.assertEqual(result["columns"][1]["numeric"]["mean"], 1.0)
        self.assertEqual(result["preview"][0]["flag"], True)

    def test_xlsx_rejects_invalid_archives_and_duplicate_headers(self):
        import io
        import pytest
        openpyxl = pytest.importorskip("openpyxl")
        with self.assertRaises(DatasetError):
            inspect_dataset("broken.xlsx", b"not a workbook")
        workbook = openpyxl.Workbook()
        sheet = workbook.active
        sheet.append(["flux", "flux"])
        sheet.append([0.9, 1.1])
        buffer = io.BytesIO()
        workbook.save(buffer)
        with self.assertRaises(DatasetError):
            inspect_dataset("duplicate.xlsx", buffer.getvalue())

if __name__ == "__main__":
    unittest.main()
