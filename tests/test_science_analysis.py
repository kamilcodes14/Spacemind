import math

import pytest

from src.science.analysis import (
    AnalysisValidationError,
    descriptive_statistics,
    ordinary_least_squares,
    pearson_correlation,
)


def test_descriptive_statistics_use_population_variance():
    result = descriptive_statistics([1, 2, 3, 4])
    assert result["count"] == 4
    assert result["mean"] == 2.5
    assert result["median"] == 2.5
    assert result["population_variance"] == 1.25
    assert math.isclose(result["population_standard_deviation"], math.sqrt(1.25))


def test_correlation_and_regression_known_reference():
    x = [1, 2, 3, 4]
    y = [3, 5, 7, 9]
    assert pearson_correlation(x, y) == pytest.approx(1.0)
    result = ordinary_least_squares(x, y)
    assert result["slope"] == pytest.approx(2.0)
    assert result["intercept"] == pytest.approx(1.0)
    assert result["r_squared"] == pytest.approx(1.0)


@pytest.mark.parametrize("values", [[1], [1, float("nan")], [1, float("inf")], [True, 2], ["x", 2]])
def test_non_finite_or_invalid_series_are_rejected(values):
    with pytest.raises(AnalysisValidationError):
        descriptive_statistics(values)


def test_regression_rejects_mismatched_and_constant_inputs():
    with pytest.raises(AnalysisValidationError, match="same number"):
        ordinary_least_squares([1, 2], [1, 2, 3])
    with pytest.raises(AnalysisValidationError, match="constant"):
        ordinary_least_squares([2, 2, 2], [1, 2, 3])
    with pytest.raises(AnalysisValidationError, match="constant"):
        pearson_correlation([1, 1, 1], [1, 2, 3])
