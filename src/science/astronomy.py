"""Deterministic astronomy analysis for tabular light curves and 1-D spectra.

Pure standard library (no NumPy) so the identical module runs in CI and inside the
isolated Mission Lab Pyodide worker.  Everything here is *exploratory*: simple,
inspectable estimators with explicit assumptions and warnings.  None of it is a
physical transit-model fit, a calibrated spectral reduction, or a scientific
conclusion; see docs/astronomy-analysis.md for the assumptions and limits.

Units: time-valued inputs may declare ``time_unit`` (d, h, min, s) and are converted
to days; wavelength inputs may declare ``wavelength_unit`` (nm, angstrom, um, mm).
Every time-valued argument of one call (period, epoch, duration, ...) uses the
same ``time_unit`` as the time array.
"""
from __future__ import annotations

import math
from statistics import median
from typing import Sequence

__all__ = [
    "AstronomyValidationError",
    "analyze_light_curve",
    "analyze_transit",
    "search_transit_period",
    "analyze_variability",
    "analyze_spectrum",
    "TIME_UNITS_TO_DAYS",
    "WAVELENGTH_UNITS_TO_NM",
]

TIME_UNITS_TO_DAYS = {
    "d": 1.0, "day": 1.0, "days": 1.0,
    "h": 1.0 / 24, "hr": 1.0 / 24, "hour": 1.0 / 24, "hours": 1.0 / 24,
    "min": 1.0 / 1440, "minute": 1.0 / 1440, "minutes": 1.0 / 1440,
    "s": 1.0 / 86400, "sec": 1.0 / 86400, "second": 1.0 / 86400, "seconds": 1.0 / 86400,
}
WAVELENGTH_UNITS_TO_NM = {
    "nm": 1.0, "nanometer": 1.0, "nanometers": 1.0,
    "angstrom": 0.1, "angstroms": 0.1,
    "um": 1000.0, "micron": 1000.0, "microns": 1000.0, "micrometer": 1000.0,
    "mm": 1.0e6,
}
_G_SI = 6.6743e-11
_RHO_SUN_SI = 1408.0  # kg m^-3, mean solar density
_DAY_S = 86400.0
_SNR_DETECTION = 7.1  # conventional Kepler-style detection threshold


class AstronomyValidationError(ValueError):
    """Raised when an astronomy series is malformed or physically implausible."""


# --------------------------------------------------------------------------- helpers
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


def _unit_factor(unit, table: dict, quantity: str) -> float:
    if unit is None:
        return 1.0
    if not isinstance(unit, str):
        raise AstronomyValidationError(f"{quantity}_unit must be a string.")
    key = unit.strip().lower().replace("\u00e5", "angstrom").replace("\u00b5", "u").replace("\u03bc", "u")
    if key not in table:
        raise AstronomyValidationError(
            f"Unsupported {quantity} unit {unit!r}. Supported: {', '.join(sorted(table))}."
        )
    return table[key]


def _scalar(value, name: str, factor: float = 1.0, *, positive: bool = False) -> float:
    if isinstance(value, bool):
        raise AstronomyValidationError(f"{name} must be a finite number.")
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise AstronomyValidationError(f"{name} must be a finite number.") from exc
    if not math.isfinite(number) or (positive and number <= 0):
        raise AstronomyValidationError(f"{name} must be a positive finite number." if positive else f"{name} must be finite.")
    return number * factor


def _percentile(sorted_values: Sequence[float], q: float) -> float:
    position = q * (len(sorted_values) - 1)
    lower = int(math.floor(position))
    upper = min(lower + 1, len(sorted_values) - 1)
    return sorted_values[lower] + (sorted_values[upper] - sorted_values[lower]) * (position - lower)


def _prepare(time, flux, uncertainty, time_unit, *, strict_errors: bool, minimum: int = 3) -> dict:
    """Validate a light curve and return days, normalized flux and normalized uncertainty."""
    factor = _unit_factor(time_unit, TIME_UNITS_TO_DAYS, "time")
    times = [value * factor for value in _series(time, "time", minimum=minimum)]
    values = _series(flux, "flux", minimum=minimum)
    if len(times) != len(values):
        raise AstronomyValidationError("time and flux must have equal lengths.")
    if any(right <= left for left, right in zip(times, times[1:])):
        raise AstronomyValidationError("time values must be strictly increasing.")
    errors = None
    if uncertainty is not None:
        errors = _series(uncertainty, "uncertainty", minimum=minimum)
        if len(errors) != len(values) or any(value < 0 for value in errors):
            raise AstronomyValidationError("uncertainty must match flux length and be non-negative.")
        if strict_errors and any(value == 0 for value in errors):
            raise AstronomyValidationError(
                "uncertainty must be strictly positive for weighted analysis (zero gives infinite weight)."
            )
    baseline = median(values)
    if baseline == 0:
        raise AstronomyValidationError("Flux median is zero; normalization is undefined.")
    if baseline < 0:
        raise AstronomyValidationError(
            "Median flux is negative; flux must be a positive physical flux (not magnitudes or background-subtracted residuals)."
        )
    normalized = [value / baseline for value in values]
    scatter = 1.4826 * _mad(normalized)
    gaps = [right - left for left, right in zip(times, times[1:])]
    return {
        "factor": factor,
        "times": times,
        "flux": normalized,
        "errors": None if errors is None else [value / baseline for value in errors],
        "baseline": baseline,
        "scatter": scatter,
        "median_cadence": median(gaps),
        "largest_gap": max(gaps),
        "raw_errors": errors,
    }


def _uncertainty_checks(prep: dict, warnings: list[str]) -> None:
    errors = prep["errors"]
    if errors is None or prep["scatter"] == 0:
        return
    typical = median(errors)
    if typical <= 0:
        return
    ratio = prep["scatter"] / typical
    if ratio > 3:
        warnings.append(
            f"Observed scatter is {ratio:.1f}x the stated uncertainties: uncertainties may be underestimated or the target is variable."
        )
    elif ratio < 0.3:
        warnings.append(
            f"Observed scatter is only {ratio:.2f}x the stated uncertainties: uncertainties may be overestimated."
        )


def _cadence_checks(prep: dict, warnings: list[str]) -> None:
    if prep["largest_gap"] > 5 * prep["median_cadence"]:
        warnings.append(
            f"Largest time gap ({prep['largest_gap']:.4g} d) exceeds 5x the median cadence ({prep['median_cadence']:.4g} d); gaps can bias folding and periodograms."
        )


# --------------------------------------------------------------------------- light curve
def analyze_light_curve(
    time: Sequence[float],
    flux: Sequence[float],
    uncertainty: Sequence[float] | None = None,
    *,
    period: float | None = None,
    epoch: float | None = None,
    time_unit: str | None = None,
) -> dict:
    """Normalize a flux time series and optionally calculate orbital phase.

    Flux normalization uses the median (which must be positive). Scatter is robust
    MAD scaled to a Gaussian-equivalent sigma. No transit/eclipse model is fitted.
    With ``time_unit`` the time array, ``period`` and ``epoch`` are converted to days.
    """
    prep = _prepare(time, flux, uncertainty, time_unit, strict_errors=False)
    times = prep["times"]
    factor = prep["factor"]
    warnings = [
        "Exploratory normalization only; no detrending, transit fitting, cadence correction, or uncertainty propagation was performed.",
        "Check time system, exposure time, quality flags, dilution, and instrument systematics before scientific interpretation.",
    ]
    _cadence_checks(prep, warnings)
    _uncertainty_checks(prep, warnings)
    result = {
        "schema": "spacemind.astronomy-light-curve.v1",
        "method": "median_flux_normalization",
        "observation_count": len(times),
        "time_unit": "d" if time_unit else "as supplied",
        "time_min": times[0],
        "time_max": times[-1],
        "median_cadence": prep["median_cadence"],
        "largest_gap": prep["largest_gap"],
        "baseline_flux_median": prep["baseline"],
        "normalized_flux": prep["flux"],
        "robust_scatter_mad_sigma": prep["scatter"],
        "uncertainty_provided": uncertainty is not None,
        "warnings": warnings,
    }
    if prep["errors"] is not None:
        result["normalized_uncertainty"] = [value for value in prep["errors"]]
        if any(value == 0 for value in prep["errors"]):
            warnings.append("Some uncertainties are zero; they cannot be used as weights.")
    if period is not None:
        p = _scalar(period, "period", factor, positive=True)
        reference = times[0] if epoch is None else _scalar(epoch, "epoch", factor)
        if p > (times[-1] - times[0]):
            warnings.append("Period exceeds the observed time span; phase coverage is incomplete.")
        result["phase"] = [((value - reference) / p + 0.5) % 1.0 - 0.5 for value in times]
        result["period"] = p
        result["epoch"] = reference
        warnings.append("Phase folding uses the supplied period and epoch; they are not estimated from the data.")
    return result


# --------------------------------------------------------------------------- transit
def _box_measure(times, flux, weights, period, epoch, duration):
    """Weighted in/out-of-transit means for a box of full width ``duration``.

    In-transit: |dt| <= duration/2. Out-of-transit: |dt| > duration (a guard band of
    duration/2 on each side keeps ingress/egress out of the baseline).
    """
    s_in = f_in = s_out = f_out = 0.0
    n_in = n_out = 0
    for t, f, w in zip(times, flux, weights):
        dt = ((t - epoch + period / 2) % period) - period / 2
        if abs(dt) <= duration / 2:
            s_in += w; f_in += w * f; n_in += 1
        elif abs(dt) > duration:
            s_out += w; f_out += w * f; n_out += 1
    return s_in, f_in, n_in, s_out, f_out, n_out


def _weights(prep: dict) -> list[float]:
    if prep["errors"] is not None:
        return [1.0 / (value * value) for value in prep["errors"]]
    sigma = max(prep["scatter"], 1e-9)
    return [1.0 / (sigma * sigma)] * len(prep["flux"])


def analyze_transit(
    time: Sequence[float],
    flux: Sequence[float],
    uncertainty: Sequence[float] | None = None,
    *,
    period: float,
    epoch: float,
    duration: float,
    time_unit: str | None = None,
) -> dict:
    """Measure a box transit for a user-supplied ephemeris and check plausibility.

    Depth is (out-of-transit weighted mean) - (in-transit weighted mean) of the
    median-normalized flux.  The uncertainty is the formal weighted error, inflated by
    sqrt(reduced chi-square) of the out-of-transit scatter when that exceeds 1.
    ``radius_ratio = sqrt(depth)`` assumes a uniform stellar disk (no limb darkening,
    no grazing geometry, no dilution).  This is not a physical transit fit; see
    TrES-2 b (PR #11) for a limb-darkened model fit.
    """
    prep = _prepare(time, flux, uncertainty, time_unit, strict_errors=True, minimum=10)
    f = prep["factor"]
    p = _scalar(period, "period", f, positive=True)
    t_dur = _scalar(duration, "duration", f, positive=True)
    t0 = _scalar(epoch, "epoch", f)
    if t_dur >= p:
        raise AstronomyValidationError("duration must be shorter than the period.")
    times, flux_n = prep["times"], prep["flux"]
    weights = _weights(prep)
    s_in, f_in, n_in, s_out, f_out, n_out = _box_measure(times, flux_n, weights, p, t0, t_dur)
    if n_in < 3:
        raise AstronomyValidationError("Fewer than 3 in-transit observations for this period/epoch/duration.")
    if n_out < 10:
        raise AstronomyValidationError("Fewer than 10 out-of-transit observations (points more than one duration from mid-transit); the baseline is not constrained.")
    mean_in, mean_out = f_in / s_in, f_out / s_out
    depth = mean_out - mean_in
    chi2_out = 0.0
    for t, fl, w in zip(times, flux_n, weights):
        dt = ((t - t0 + p / 2) % p) - p / 2
        if abs(dt) > t_dur:
            chi2_out += w * (fl - mean_out) ** 2
    reduced_chi2 = chi2_out / (n_out - 1)
    inflation = max(1.0, math.sqrt(reduced_chi2))
    sigma_depth = math.sqrt(1.0 / s_in + 1.0 / s_out) * inflation
    snr = depth / sigma_depth

    # transit-by-transit coverage and odd/even consistency
    per_parity = {0: [0.0, 0.0, 0], 1: [0.0, 0.0, 0]}
    transits = set()
    for t, fl, w in zip(times, flux_n, weights):
        dt = ((t - t0 + p / 2) % p) - p / 2
        if abs(dt) <= t_dur / 2:
            number = math.floor((t - t0 + p / 2) / p)
            transits.add(number)
            bucket = per_parity[number % 2]
            bucket[0] += w; bucket[1] += w * fl; bucket[2] += 1
    odd_even = None
    if per_parity[0][2] >= 3 and per_parity[1][2] >= 3:
        d_even = mean_out - per_parity[0][1] / per_parity[0][0]
        d_odd = mean_out - per_parity[1][1] / per_parity[1][0]
        sig = math.sqrt(1 / per_parity[0][0] + 1 / per_parity[1][0] + 2 / s_out) * inflation
        odd_even = {"even_depth": d_even, "odd_depth": d_odd, "difference_sigma": abs(d_even - d_odd) / sig}

    warnings = [
        "Box model: no limb darkening, ingress/egress shape, impact-parameter or dilution modelling; depth is a lower-fidelity estimate.",
        "Period, epoch and duration are the supplied values; they are not fitted here.",
    ]
    _cadence_checks(prep, warnings)
    _uncertainty_checks(prep, warnings)
    if inflation > 1.0:
        warnings.append(f"Out-of-transit scatter exceeds stated errors (reduced chi2 {reduced_chi2:.2f}); depth uncertainty inflated by {inflation:.2f}.")
    if len(transits) < 2:
        warnings.append("Fewer than 2 distinct transits are covered; periodicity is unverified.")
    if odd_even and odd_even["difference_sigma"] > 3:
        warnings.append("Odd and even transit depths differ by more than 3 sigma; consider an eclipsing binary at twice the period.")

    result = {
        "schema": "spacemind.astronomy-transit.v1",
        "method": "box_depth_for_supplied_ephemeris",
        "period_days": p, "epoch_days": t0, "duration_days": t_dur,
        "in_transit_count": n_in, "out_of_transit_count": n_out,
        "transits_covered": len(transits),
        "baseline_flux_median": prep["baseline"],
        "depth": depth, "depth_uncertainty": sigma_depth, "depth_snr": snr,
        "reduced_chi2_out_of_transit": reduced_chi2,
        "odd_even": odd_even,
        "warnings": warnings,
    }
    if snr >= _SNR_DETECTION and depth > 0:
        result["detection"] = "transit_signal_detected"
    elif snr >= 3 and depth > 0:
        result["detection"] = "marginal"
        warnings.append(f"Depth SNR {snr:.1f} is below the conventional {_SNR_DETECTION} detection threshold.")
    else:
        result["detection"] = "no_significant_transit"
        warnings.append("No significant dip at the supplied ephemeris." if depth <= 0 else f"Depth SNR {snr:.1f} is below 3.")
    if depth > 0:
        k = math.sqrt(depth)
        result["radius_ratio"] = k
        result["radius_ratio_uncertainty"] = sigma_depth / (2 * k)
        if depth > 0.5:
            warnings.append("Depth > 50%: implausible for a planet; suspect eclipsing binary, wrong normalization, or bad data.")
        elif k > 0.3:
            warnings.append(f"Radius ratio {k:.2f} > 0.3 is larger than any known transiting planet around a main-sequence star; check dilution/blends.")
        frac = t_dur / p
        if frac > (1 + k) / math.pi:
            warnings.append("Duration/period implies a/R* < 1 (orbit inside the star): physically impossible; check period and duration units.")
        else:
            a_over_r_max = p * (1 + k) / (math.pi * t_dur)  # b = 0 gives the longest duration => upper limit
            rho = 3 * math.pi * a_over_r_max ** 3 / (_G_SI * (p * _DAY_S) ** 2) / _RHO_SUN_SI
            result["a_over_rstar_upper_limit"] = a_over_r_max
            result["stellar_density_upper_limit_solar"] = rho
            if rho < 0.02:
                warnings.append(f"Duration implies a stellar density below {rho:.3g} rho_sun even for a central transit: inconsistent with main-sequence or subgiant hosts; check period/duration.")
    return result


def search_transit_period(
    time: Sequence[float],
    flux: Sequence[float],
    uncertainty: Sequence[float] | None = None,
    *,
    min_period: float,
    max_period: float,
    durations: Sequence[float],
    time_unit: str | None = None,
    max_points: int = 800,
    oversample: int = 3,
    max_periods: int = 20000,
) -> dict:
    """Weighted box-least-squares period search over a uniform frequency grid.

    Large series are first binned in time to at most ``max_points`` to bound cost.
    Reports the best box (period, epoch, duration, depth, SNR) and the signal
    detection efficiency SDE = (peak - mean)/std of the per-period best SNR.
    Alias periods (P/2, 2P) frequently score highly; verify with analyze_transit.
    """
    prep = _prepare(time, flux, uncertainty, time_unit, strict_errors=True, minimum=20)
    f = prep["factor"]
    pmin = _scalar(min_period, "min_period", f, positive=True)
    pmax = _scalar(max_period, "max_period", f, positive=True)
    if not isinstance(durations, (list, tuple)) or not durations:
        raise AstronomyValidationError("durations must be a non-empty list.")
    dur = sorted(_scalar(d, "duration", f, positive=True) for d in durations)
    if pmin >= pmax:
        raise AstronomyValidationError("min_period must be smaller than max_period.")
    if dur[-1] >= pmin / 2:
        raise AstronomyValidationError("Every duration must be shorter than half of min_period.")
    if not isinstance(oversample, int) or oversample < 1:
        raise AstronomyValidationError("oversample must be a positive integer.")
    times, flux_n, weights = prep["times"], prep["flux"], _weights(prep)
    span = times[-1] - times[0]
    if pmax > span:
        raise AstronomyValidationError("max_period exceeds the observed span; at least one full cycle is required.")
    counts = [1] * len(times)
    if len(times) > max_points:
        width = span / max_points
        grouped: dict[int, list] = {}
        for t, fl, w in zip(times, flux_n, weights):
            b = min(int((t - times[0]) / width), max_points - 1)
            g = grouped.setdefault(b, [0.0, 0.0, 0.0, 0])
            g[0] += w * t; g[1] += w * fl; g[2] += w; g[3] += 1
        keys = sorted(grouped)
        bt = [grouped[k][0] / grouped[k][2] for k in keys]
        bf = [grouped[k][1] / grouped[k][2] for k in keys]
        bw = [grouped[k][2] for k in keys]
        counts = [grouped[k][3] for k in keys]
    else:
        bt, bf, bw = times, flux_n, weights
    t0 = bt[0]
    df = dur[0] / (oversample * span * span)
    fmin, fmax = 1.0 / pmax, 1.0 / pmin
    n_freq = int((fmax - fmin) / df) + 1
    if n_freq > max_periods:
        raise AstronomyValidationError(
            f"Period grid needs {n_freq} trial periods (> {max_periods}); narrow the period range or use longer durations."
        )
    per_period = []
    best = (-math.inf, None)
    total_w = sum(bw)
    total_wf = sum(w * fl for w, fl in zip(bw, bf))
    for i in range(n_freq):
        period = 1.0 / (fmin + i * df)
        m = max(8, int(math.ceil(period * oversample / dur[0])))
        sw = [0.0] * m; swf = [0.0] * m; cnt = [0] * m
        for t, fl, w, c in zip(bt, bf, bw, counts):
            b = int(((t - t0) % period) / period * m)
            if b >= m:
                b = m - 1
            sw[b] += w; swf[b] += w * fl; cnt[b] += c
        period_best = -math.inf
        for d in dur:
            nw = max(1, int(round(d / period * m)))
            if nw >= m:
                continue
            s = sum(sw[:nw]); fsum = sum(swf[:nw]); c_in = sum(cnt[:nw])
            for start in range(m):
                if start:
                    leave, enter = start - 1, (start - 1 + nw) % m
                    s += sw[enter] - sw[leave]; fsum += swf[enter] - swf[leave]; c_in += cnt[enter] - cnt[leave]
                s_out = total_w - s
                if s <= 0 or s_out <= 0 or c_in < 3:
                    continue
                depth = (total_wf - fsum) / s_out - fsum / s
                if depth <= 0:
                    continue
                snr = depth / math.sqrt(1.0 / s + 1.0 / s_out)
                if snr > period_best:
                    period_best = snr
                if snr > best[0]:
                    best = (snr, (period, d, start, nw, m, depth))
        per_period.append(period_best if period_best > -math.inf else 0.0)
    if best[1] is None:
        raise AstronomyValidationError("No candidate box with at least 3 in-transit points and positive depth was found.")
    period, d, start, nw, m, depth = best[1]
    mean = sum(per_period) / len(per_period)
    std = math.sqrt(sum((v - mean) ** 2 for v in per_period) / len(per_period))
    sde = (best[0] - mean) / std if std > 0 else 0.0
    epoch = t0 + ((start + nw / 2) / m) * period
    # refine the epoch on the unbinned data (box centre scan across +/- one bin)
    refined = (-math.inf, epoch)
    for step in range(-10, 11):
        e = epoch + step * (period / m) / 10
        s_in, f_in, n_in, s_out, f_out, n_out = _box_measure(times, flux_n, weights, period, e, d)
        if n_in >= 3 and n_out >= 10 and s_in > 0 and s_out > 0:
            snr = (f_out / s_out - f_in / s_in) / math.sqrt(1 / s_in + 1 / s_out)
            if snr > refined[0]:
                refined = (snr, e)
    epoch = refined[1]
    warnings = [
        "Box-least-squares search: period aliases (P/2, 2P) can score highly; confirm with analyze_transit and odd/even checks.",
        "Detection significance is empirical (SDE over the searched grid), not a calibrated false-alarm probability.",
    ]
    if sde < 7:
        warnings.append(f"SDE {sde:.1f} < 7: no significant periodic transit signal.")
    if len(times) > max_points:
        warnings.append(f"Series binned to {len(bt)} points for the search.")
    return {
        "schema": "spacemind.astronomy-transit-search.v1",
        "method": "box_least_squares",
        "periods_searched": n_freq,
        "best_period_days": period,
        "best_epoch_days": epoch,
        "best_duration_days": d,
        "best_depth": depth,
        "best_snr": best[0],
        "refined_snr": refined[0],
        "sde": sde,
        "warnings": warnings,
    }


# --------------------------------------------------------------------------- variability
def analyze_variability(
    time: Sequence[float],
    flux: Sequence[float],
    uncertainty: Sequence[float] | None = None,
    *,
    min_period: float | None = None,
    max_period: float | None = None,
    oversample: int = 5,
    time_unit: str | None = None,
    max_frequencies: int = 10000,
) -> dict:
    """Amplitude statistics plus a floating-mean (generalized) Lomb-Scargle periodogram.

    Power is 1 - chi2(model)/chi2(constant) for y = a + b cos(wt) + c sin(wt).
    False-alarm probability uses the single-frequency analytic form
    (1-p)^((N-3)/2) scaled by the number of independent frequencies; it assumes
    white Gaussian noise and is approximate for unevenly sampled or red-noise data.
    """
    prep = _prepare(time, flux, uncertainty, time_unit, strict_errors=True, minimum=10)
    times, flux_n = prep["times"], prep["flux"]
    n = len(times)
    if n > 5000:
        raise AstronomyValidationError("Variability analysis supports at most 5000 points; bin the series first.")
    span = times[-1] - times[0]
    errors = prep["errors"]
    weights = [1.0 / (e * e) for e in errors] if errors else [1.0] * n
    total_w = sum(weights)
    mean = sum(w * v for w, v in zip(weights, flux_n)) / total_w
    rms = math.sqrt(sum((v - mean) ** 2 for v in flux_n) / n)
    ordered = sorted(flux_n)
    warnings = [
        "Periodogram peaks are candidates: aliases, red noise, and window-function structure can mimic periodicity.",
        "Amplitude statistics are relative to the median flux; instrumental systematics are not removed.",
    ]
    _cadence_checks(prep, warnings)
    _uncertainty_checks(prep, warnings)
    result = {
        "schema": "spacemind.astronomy-variability.v1",
        "method": "generalized_lomb_scargle",
        "observation_count": n,
        "rms": rms,
        "robust_scatter_mad_sigma": prep["scatter"],
        "peak_to_peak_5_95": _percentile(ordered, 0.95) - _percentile(ordered, 0.05),
        "warnings": warnings,
    }
    if errors:
        mean_err2 = sum(e * e for e in errors) / n
        excess = rms ** 2 - mean_err2
        result["reduced_chi2_constant"] = sum(((v - mean) / e) ** 2 for v, e in zip(flux_n, errors)) / (n - 1)
        result["fractional_rms_amplitude"] = math.sqrt(excess) / mean if excess > 0 else 0.0
    if rms == 0:
        result["variable"] = False
        warnings.append("Flux is constant; no periodogram computed.")
        return result

    f = prep["factor"]
    longest = _scalar(max_period, "max_period", f, positive=True) if max_period is not None else span / 2
    shortest = _scalar(min_period, "min_period", f, positive=True) if min_period is not None else 2 * prep["median_cadence"]
    if shortest >= longest:
        raise AstronomyValidationError("min_period must be smaller than max_period.")
    df = 1.0 / (oversample * span)
    fmin, fmax = 1.0 / longest, 1.0 / shortest
    n_freq = int((fmax - fmin) / df) + 1
    if n_freq > max_frequencies:
        raise AstronomyValidationError(
            f"Frequency grid needs {n_freq} points (> {max_frequencies}); raise min_period, lower max_period, or bin the data."
        )
    tc = [t - times[0] for t in times]
    y = [v - mean for v in flux_n]
    yy = sum(w * v * v for w, v in zip(weights, y))
    powers, amps = [], []
    for k in range(n_freq):
        omega = 2 * math.pi * (fmin + k * df)
        sc = ss = scc = sss = scs = syc = sys_ = 0.0
        for t, v, w in zip(tc, y, weights):
            c, s = math.cos(omega * t), math.sin(omega * t)
            sc += w * c; ss += w * s; scc += w * c * c; sss += w * s * s; scs += w * c * s
            syc += w * v * c; sys_ += w * v * s
        # solve [[W sc ss],[sc scc scs],[ss scs sss]] [a b c]^T = [0 syc sys]^T by Cramer's rule
        det = total_w * (scc * sss - scs * scs) - sc * (sc * sss - scs * ss) + ss * (sc * scs - scc * ss)
        if abs(det) < 1e-12 * total_w ** 3:
            powers.append(0.0); amps.append(0.0); continue
        det_b = total_w * (syc * sss - scs * sys_) - 0 * (sc * sss - scs * ss) + ss * (sc * sys_ - syc * ss)
        det_c = total_w * (scc * sys_ - syc * scs) - sc * (sc * sys_ - syc * ss) + 0 * (sc * scs - scc * ss)
        b, c_coef = det_b / det, det_c / det
        powers.append(max(0.0, (b * syc + c_coef * sys_) / yy))
        amps.append(math.hypot(b, c_coef))
    best = max(range(n_freq), key=powers.__getitem__)
    freq = fmin + best * df
    p_best = min(powers[best], 1.0 - 1e-15)
    n_eff = max(1.0, span * (fmax - fmin))
    single = (1.0 - p_best) ** ((n - 3) / 2)
    fap = -math.expm1(n_eff * math.log1p(-single)) if single < 1 else 1.0
    peaks = [i for i in range(1, n_freq - 1) if powers[i] >= powers[i - 1] and powers[i] > powers[i + 1]]
    top = sorted(peaks, key=powers.__getitem__, reverse=True)[:5]
    result.update({
        "best_period_days": 1.0 / freq,
        "best_power": powers[best],
        "semi_amplitude": amps[best],
        "false_alarm_probability": fap,
        "periodic_signal_significant": fap < 0.01,
        "frequencies_searched": n_freq,
        "top_peaks": [{"period_days": 1.0 / (fmin + i * df), "power": powers[i]} for i in top],
        "variable": fap < 0.01,
    })
    if 1.0 / freq > span / 2:
        warnings.append("Best period exceeds half the time span: fewer than two cycles observed, period unconstrained.")
    if fap >= 0.01:
        warnings.append(f"False-alarm probability {fap:.2g} >= 0.01: no significant periodicity.")
    return result


# --------------------------------------------------------------------------- spectrum
def _running_median(values: Sequence[float], window: int) -> list[float]:
    half = window // 2
    return [median(values[max(0, i - half): i + half + 1]) for i in range(len(values))]


def analyze_spectrum(
    wavelength: Sequence[float],
    flux: Sequence[float],
    uncertainty: Sequence[float] | None = None,
    *,
    wavelength_unit: str | None = None,
    continuum_window: int | None = None,
    min_significance: float = 3.0,
) -> dict:
    """Summarize a 1-D spectrum and flag simple local line-feature candidates.

    Continuum: global median, or a running median over ``continuum_window`` pixels
    (odd, >= 5).  Noise sigma is the larger of the robust residual MAD sigma and the
    median stated uncertainty, so understated errors cannot inflate significance.
    A candidate is a strict local extremum beyond ``min_significance`` sigma.  Feature
    flags are not line identification; with white Gaussian noise the expected number of
    false candidates is reported.
    """
    factor = _unit_factor(wavelength_unit, WAVELENGTH_UNITS_TO_NM, "wavelength")
    wave = _series(wavelength, "wavelength")
    values = _series(flux, "flux")
    if len(wave) != len(values):
        raise AstronomyValidationError("wavelength and flux must have equal lengths.")
    if any(right <= left for left, right in zip(wave, wave[1:])):
        raise AstronomyValidationError("wavelength values must be strictly increasing.")
    if wave[0] <= 0:
        raise AstronomyValidationError("wavelength values must be positive.")
    if isinstance(min_significance, bool) or not isinstance(min_significance, (int, float)) or not math.isfinite(min_significance) or min_significance <= 0:
        raise AstronomyValidationError("min_significance must be a positive finite number.")
    warnings = [
        "Continuum is a global or running median; no continuum fitting, wavelength calibration, telluric correction, or line identification was performed.",
        "Feature candidates are simple local extrema above a robust threshold, not confirmed spectral lines.",
    ]
    nm_min, nm_max = wave[0] * factor, wave[-1] * factor
    if wavelength_unit is None:
        warnings.append("wavelength_unit not provided; unit conversion and plausibility checks were skipped.")
    elif nm_min < 0.1 or nm_max > 1.0e7:
        raise AstronomyValidationError(
            f"Wavelength range {nm_min:.4g}-{nm_max:.4g} nm is outside 0.1 nm to 10 mm; check wavelength_unit."
        )
    errors = None
    if uncertainty is not None:
        errors = _series(uncertainty, "uncertainty")
        if len(errors) != len(values) or any(value < 0 for value in errors):
            raise AstronomyValidationError("uncertainty must match flux length and be non-negative.")
    if continuum_window is None:
        level = median(values)
        continuum = [level] * len(values)
    else:
        if isinstance(continuum_window, bool) or not isinstance(continuum_window, int) or continuum_window < 5 or continuum_window % 2 == 0 or continuum_window > len(values):
            raise AstronomyValidationError("continuum_window must be an odd integer between 5 and the number of samples.")
        continuum = _running_median(values, continuum_window)
    if any(value == 0 for value in continuum):
        raise AstronomyValidationError("Median flux is zero; continuum normalization is undefined.")
    if any(value < 0 for value in continuum):
        raise AstronomyValidationError("Continuum is negative; flux must be a positive physical flux for normalization.")
    normalized = [v / c for v, c in zip(values, continuum)]
    residual = [v - c for v, c in zip(values, continuum)]
    sigma_mad = 1.4826 * _mad(residual)
    sigma_unc = median(errors) if errors else 0.0
    floor = 1e-9 * max(abs(c) for c in continuum)
    noise = max(sigma_mad, sigma_unc)
    noise_free = noise <= floor
    noise_used = max(noise, floor)
    threshold = min_significance * noise_used
    features = []
    for index in range(1, len(values) - 1):
        local_peak = values[index] >= values[index - 1] and values[index] > values[index + 1]
        local_trough = values[index] <= values[index - 1] and values[index] < values[index + 1]
        if local_peak and residual[index] > threshold:
            kind = "emission_candidate"
        elif local_trough and residual[index] < -threshold:
            kind = "absorption_candidate"
        else:
            continue
        features.append({
            "index": index, "wavelength": wave[index], "kind": kind, "residual": residual[index],
            "significance_sigma": None if noise_free else abs(residual[index]) / noise_used,
        })
    area = sum((values[i] + values[i + 1]) * (wave[i + 1] - wave[i]) / 2 for i in range(len(wave) - 1))
    snr = None if noise_free else median(continuum) / noise_used
    if noise_free:
        warnings.append("Spectrum is noise-free at float precision (robust MAD and uncertainties are ~0); any strict extremum is flagged.")
    elif snr < 5:
        warnings.append(f"Continuum SNR {snr:.1f} < 5: noisy spectrum; features near the threshold are unreliable.")
    if errors and sigma_mad > 3 * sigma_unc > 0:
        warnings.append("Residual scatter far exceeds stated uncertainties; the larger observed scatter was used as noise.")
    result = {
        "schema": "spacemind.astronomy-spectrum.v1",
        "method": "median_continuum_normalization",
        "sample_count": len(wave),
        "wavelength_unit": wavelength_unit or "as supplied",
        "wavelength_min": wave[0],
        "wavelength_max": wave[-1],
        "continuum_median": median(continuum),
        "continuum_window": continuum_window,
        "integrated_flux_trapezoid": area,
        "peak_wavelength": wave[max(range(len(values)), key=values.__getitem__)],
        "normalized_flux": normalized,
        "robust_noise_mad_sigma": sigma_mad,
        "noise_sigma_used": noise_used,
        "continuum_snr": snr,
        "min_significance": float(min_significance),
        "expected_false_candidates_gaussian_noise": None if noise_free else (len(values) - 2) * math.erfc(min_significance / math.sqrt(2)),
        "feature_candidates": features,
        "uncertainty_provided": errors is not None,
        "warnings": warnings,
    }
    if factor != 1.0 or wavelength_unit:
        result["wavelength_range_nm"] = [nm_min, nm_max]
    if errors is not None:
        result["normalized_uncertainty"] = [e / abs(c) for e, c in zip(errors, continuum)]
    return result
