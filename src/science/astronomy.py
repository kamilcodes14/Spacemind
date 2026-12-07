"""Deterministic astronomy-oriented analysis for tabular light curves and spectra.

These utilities provide exploratory measurements, not a physical transit fit,
calibrated spectrum, uncertainty propagation, or scientific conclusion.
"""
from __future__ import annotations

import math
from statistics import median
from typing import Sequence


class AstronomyValidationError(ValueError):
    """Raised when an astronomy series is malformed or physically ambiguous."""


def _series(values: Sequence[float], name: str, *, minimum: int = 3) -> list[float]:
    if not isinstance(values, (list, tuple)) or len(values) < minimum:
        raise AstronomyValidationError(f"{name} must contain at least {minimum} observations.")
    result = []
    for value in values:
        if isinstance(value, bool):
            raise AstronomyValidationError(f"{name} must contain finite numeric values.")
        try:
            number = float(value)
        except (TypeError, ValueError) as exc:
            raise AstronomyValidationError(f"{name} must contain finite numeric values.") from exc
        if not math.isfinite(number):
            raise AstronomyValidationError(f"{name} must contain finite numeric values.")
        result.append(number)
    return result


def _mad(values: Sequence[float]) -> float:
    center = median(values)
    return median([abs(value - center) for value in values])


def analyze_light_curve(
    time: Sequence[float],
    flux: Sequence[float],
    uncertainty: Sequence[float] | None = None,
    *,
    period: float | None = None,
    epoch: float | None = None,
) -> dict:
    """Normalize a flux time series and optionally calculate orbital phase.

    Flux normalization uses the median. Scatter is robust MAD scaled to a
    Gaussian-equivalent sigma. No transit/eclipse model is fitted.
    """
    times = _series(time, "time")
    values = _series(flux, "flux")
    if len(times) != len(values):
        raise AstronomyValidationError("time and flux must have equal lengths.")
    if any(right <= left for left, right in zip(times, times[1:])):
        raise AstronomyValidationError("time values must be strictly increasing.")
    errors = None
    if uncertainty is not None:
        errors = _series(uncertainty, "uncertainty")
        if len(errors) != len(values) or any(value < 0 for value in errors):
            raise AstronomyValidationError("uncertainty must match flux length and be non-negative.")
    baseline = median(values)
    if baseline == 0:
        raise AstronomyValidationError("Flux median is zero; normalization is undefined.")
    normalized = [value / baseline for value in values]
    scatter = 1.4826 * _mad(normalized)
    result = {
        "schema": "spacemind.astronomy-light-curve.v1",
        "method": "median_flux_normalization",
        "observation_count": len(times),
        "time_min": times[0],
        "time_max": times[-1],
        "baseline_flux_median": baseline,
        "normalized_flux": normalized,
        "robust_scatter_mad_sigma": scatter,
        "uncertainty_provided": errors is not None,
        "warnings": [
            "Exploratory normalization only; no detrending, transit fitting, cadence correction, or uncertainty propagation was performed.",
            "Check time system, exposure time, quality flags, dilution, and instrument systematics before scientific interpretation.",
        ],
    }
    if errors is not None:
        result["normalized_uncertainty"] = [value / abs(baseline) for value in errors]
    if period is not None:
        try:
            p = float(period)
        except (TypeError, ValueError) as exc:
            raise AstronomyValidationError("period must be a positive finite number.") from exc
        if not math.isfinite(p) or p <= 0:
            raise AstronomyValidationError("period must be a positive finite number.")
        reference = times[0] if epoch is None else float(epoch)
        if not math.isfinite(reference):
            raise AstronomyValidationError("epoch must be finite.")
        phase = [((value - reference) / p + 0.5) % 1.0 - 0.5 for value in times]
        result["phase"] = phase
        result["period"] = p
        result["epoch"] = reference
        result["warnings"].append("Phase folding uses the supplied period and epoch; they are not estimated from the data.")
    return result


def analyze_spectrum(
    wavelength: Sequence[float],
    flux: Sequence[float],
    uncertainty: Sequence[float] | None = None,
) -> dict:
    """Summarize a one-dimensional spectrum and flag simple local line features.

    The continuum is approximated by the median flux. Feature flags use a
    robust MAD threshold and are not line identification or calibration.
    """
    wave = _series(wavelength, "wavelength")
    values = _series(flux, "flux")
    if len(wave) != len(values):
        raise AstronomyValidationError("wavelength and flux must have equal lengths.")
    if any(right <= left for left, right in zip(wave, wave[1:])):
        raise AstronomyValidationError("wavelength values must be strictly increasing.")
    errors = None
    if uncertainty is not None:
        errors = _series(uncertainty, "uncertainty")
        if len(errors) != len(values) or any(value < 0 for value in errors):
            raise AstronomyValidationError("uncertainty must match flux length and be non-negative.")
    continuum = median(values)
    if continuum == 0:
        raise AstronomyValidationError("Median flux is zero; continuum normalization is undefined.")
    normalized = [value / continuum for value in values]
    residual = [value - continuum for value in values]
    sigma = 1.4826 * _mad(residual)
    threshold = 3.0 * sigma
    features = []
    if sigma > 0:
        for index in range(1, len(values) - 1):
            local_peak = values[index] >= values[index - 1] and values[index] > values[index + 1]
            local_trough = values[index] <= values[index - 1] and values[index] < values[index + 1]
            if local_peak and residual[index] >= threshold:
                features.append({"index": index, "wavelength": wave[index], "kind": "emission_candidate", "residual": residual[index]})
            elif local_trough and residual[index] <= -threshold:
                features.append({"index": index, "wavelength": wave[index], "kind": "absorption_candidate", "residual": residual[index]})
    area = sum((values[i] + values[i + 1]) * (wave[i + 1] - wave[i]) / 2 for i in range(len(wave) - 1))
    result = {
        "schema": "spacemind.astronomy-spectrum.v1",
        "method": "median_continuum_normalization",
        "sample_count": len(wave),
        "wavelength_min": wave[0],
        "wavelength_max": wave[-1],
        "continuum_median": continuum,
        "integrated_flux_trapezoid": area,
        "peak_wavelength": wave[max(range(len(values)), key=values.__getitem__)],
        "normalized_flux": normalized,
        "robust_noise_mad_sigma": sigma,
        "feature_candidates": features,
        "uncertainty_provided": errors is not None,
        "warnings": [
            "Continuum is approximated by the global median; no continuum fitting, wavelength calibration, telluric correction, or line identification was performed.",
            "Feature candidates are simple local extrema above a robust threshold, not confirmed spectral lines.",
        ],
    }
    if errors is not None:
        result["normalized_uncertainty"] = [value / abs(continuum) for value in errors]
    return result
