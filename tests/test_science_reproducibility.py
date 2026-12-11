import unittest

from src.science.reproducibility import (
    ExperimentError, compare_experiment_results, run_experiment, validate_manifest,
)


class ReproducibilityTests(unittest.TestCase):
    def setUp(self):
        self.dataset = {
            "dataset_id": "dataset-1",
            "sha256": "a" * 64,
            "columns": {"time": [1, 2, 3], "flux": [2, 4, 6]},
        }
        self.manifest = {
            "schema": "spacemind.experiment-manifest.v1",
            "name": "Flux trend",
            "operation": "ordinary_least_squares",
            "inputs": {"source": {"dataset_id": "dataset-1", "sha256": "a" * 64}},
            "parameters": {"x_column": "time", "y_column": "flux"},
        }

    def test_manifest_validates_and_run_is_deterministic(self):
        one = run_experiment(self.manifest, {"source": self.dataset})
        two = run_experiment(self.manifest, {"source": self.dataset})
        self.assertEqual(one["result"], {"count": 3, "slope": 2.0, "intercept": 0.0, "r_squared": 1.0})
        self.assertEqual(one["reproducibility_sha256"], two["reproducibility_sha256"])

    def test_checksum_mismatch_is_rejected(self):
        wrong = {**self.dataset, "sha256": "b" * 64}
        with self.assertRaises(ExperimentError):
            run_experiment(self.manifest, {"source": wrong})

    def test_arbitrary_code_operation_is_rejected(self):
        unsafe = {**self.manifest, "operation": "python_exec"}
        with self.assertRaises(ExperimentError):
            validate_manifest(unsafe)

    def test_comparison_reports_same_inputs_and_results(self):
        one = run_experiment(self.manifest, {"source": self.dataset})
        two = run_experiment(self.manifest, {"source": self.dataset})
        compared = compare_experiment_results(one, two)
        self.assertTrue(compared["same_inputs"])
        self.assertTrue(compared["same_result"])


class ExperimentBundleTests(unittest.TestCase):
    def setUp(self):
        self.dataset = {
            "dataset_id": "dataset-1",
            "sha256": "a" * 64,
            "columns": {"time": [1, 2, 3], "flux": [2, 4, 6]},
        }
        self.manifest = {
            "schema": "spacemind.experiment-manifest.v1",
            "name": "Flux trend",
            "operation": "ordinary_least_squares",
            "inputs": {"source": {"dataset_id": "dataset-1", "sha256": "a" * 64}},
            "parameters": {"x_column": "time", "y_column": "flux"},
        }

    def test_bundle_round_trip(self):
        from src.science.reproducibility import export_experiment_bundle, load_experiment_bundle
        result = run_experiment(self.manifest, {"source": self.dataset})
        bundle = export_experiment_bundle(self.manifest, result)
        self.assertEqual(bundle["schema"], "spacemind.experiment-bundle.v1")
        self.assertEqual(bundle["dataset_checksums"]["source"], "a" * 64)
        self.assertIn("python", bundle["software"])
        loaded = load_experiment_bundle(bundle)
        self.assertEqual(loaded["bundle_sha256"], bundle["bundle_sha256"])
        self.assertEqual(loaded["result"]["reproducibility_sha256"], result["reproducibility_sha256"])

    def test_bundle_rejects_checksum_mismatch_and_corruption(self):
        from src.science.reproducibility import export_experiment_bundle, load_experiment_bundle
        result = run_experiment(self.manifest, {"source": self.dataset})
        bundle = export_experiment_bundle(self.manifest, result)
        corrupted = dict(bundle)
        corrupted["dataset_checksums"] = {"source": "b" * 64}
        with self.assertRaises(ExperimentError):
            load_experiment_bundle(corrupted)
        tampered = dict(bundle)
        tampered["bundle_sha256"] = "0" * 64
        with self.assertRaises(ExperimentError):
            load_experiment_bundle(tampered)
        with self.assertRaises(ExperimentError):
            export_experiment_bundle(self.manifest, result, dataset_checksums={"source": "c" * 64})

    def test_bundle_detects_input_drift(self):
        from src.science.reproducibility import export_experiment_bundle, load_experiment_bundle
        result = run_experiment(self.manifest, {"source": self.dataset})
        bundle = export_experiment_bundle(self.manifest, result)
        loaded = load_experiment_bundle(bundle, current_dataset_checksums={"source": "a" * 64})
        self.assertTrue(loaded["input_drift_checked"])
        with self.assertRaises(ExperimentError):
            load_experiment_bundle(bundle, current_dataset_checksums={"source": "d" * 64})
        with self.assertRaises(ExperimentError):
            load_experiment_bundle(bundle, current_dataset_checksums={})


if __name__ == "__main__":
    unittest.main()
