"""Deterministic scientific analysis primitives with explicit assumptions."""
from __future__ import annotations

import math
from statistics import median
from typing import Sequence


class AnalysisValidationError(ValueError):
    """Raised for invalid scientific analysis inputs."""


def _finite_series(values: Sequence[float], name: str) -> list[float]:
    if not isinstance(values, (list, tuple)) or len(values) < 2:
        raise AnalysisValidationError(f"{name} must contain at least two values.")
    result: list[float] = []
    for value in values:
        if isinstance(value, bool):
            raise AnalysisValidationError(f"{name} must contain only finite numbers.")
        try:
            number = float(value)
        except (TypeError, ValueError) as exc:
            raise AnalysisValidationError(f"{name} must contain only finite numbers.") from exc
        if not math.isfinite(number):
            raise AnalysisValidationError(f"{name} must contain only finite numbers.")
        result.append(number)
    return result


def descriptive_statistics(values: Sequence[float]) -> dict[str, float | int]:
    """Return population statistics; callers should state whether sample/population is intended."""
    data = _finite_series(values, "values")
    ordered = sorted(data)
    mean = sum(data) / len(data)
    variance = sum((item - mean) ** 2 for item in data) / len(data)
    return {
        "count": len(data),
        "mean": mean,
        "median": float(median(data)),
        "minimum": ordered[0],
        "maximum": ordered[-1],
        "population_variance": variance,
        "population_standard_deviation": math.sqrt(variance),
    }


def pearson_correlation(x: Sequence[float], y: Sequence[float]) -> float:
    """Pearson r; correlation is association, not evidence of causation."""
    left = _finite_series(x, "x")
    right = _finite_series(y, "y")
    if len(left) != len(right):
        raise AnalysisValidationError("x and y must have the same number of observations.")
    mx, my = sum(left) / len(left), sum(right) / len(right)
    dx, dy = [v - mx for v in left], [v - my for v in right]
    denominator = math.sqrt(sum(v * v for v in dx) * sum(v * v for v in dy))
    if denominator == 0:
        raise AnalysisValidationError("Correlation is undefined for a constant series.")
    return sum(a * b for a, b in zip(dx, dy)) / denominator


def ordinary_least_squares(x: Sequence[float], y: Sequence[float]) -> dict[str, float | int]:
    """Fit y = intercept + slope*x using ordinary least squares.

    Assumptions: observations are paired; the fit is descriptive; no causal
    interpretation, weighting, autocorrelation correction or uncertainty model
    is applied by this minimal primitive.
    """
    left = _finite_series(x, "x")
    right = _finite_series(y, "y")
    if len(left) != len(right):
        raise AnalysisValidationError("x and y must have the same number of observations.")
    mx, my = sum(left) / len(left), sum(right) / len(right)
    sxx = sum((v - mx) ** 2 for v in left)
    if sxx == 0:
        raise AnalysisValidationError("Regression is undefined when x is constant.")
    slope = sum((a - mx) * (b - my) for a, b in zip(left, right)) / sxx
    intercept = my - slope * mx
    residuals = [actual - (intercept + slope * observed) for observed, actual in zip(left, right)]
    sst = sum((actual - my) ** 2 for actual in right)
    r_squared = 1.0 - sum(error * error for error in residuals) / sst if sst else 1.0
    return {
        "count": len(left),
        "slope": slope,
        "intercept": intercept,
        "r_squared": r_squared,
    }
