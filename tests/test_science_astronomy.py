"""Scientific regression tests for src/science/astronomy.py.

Synthetic data are generated from fixed seeds with known injected parameters, so each
test asserts a *scientific* property (recovery within stated uncertainty, rejection of
non-physical input, calibrated warnings) rather than only code paths.
"""
import math
import random

import pytest

from src.science.astronomy import (
    AstronomyValidationError,
    analyze_light_curve,
    analyze_spectrum,
    analyze_transit,
    analyze_variability,
    search_transit_period,
)

# ----------------------------------------------------------------------------- fixtures
PERIOD, DURATION, EPOCH, DEPTH, SIGMA = 3.0, 0.12, 1.05, 0.01, 0.0008


def cadence(days=30.0, step=1.0 / 48):
    return [i * step for i in range(int(days / step))]


def box(t, period=PERIOD, epoch=EPOCH, duration=DURATION, depth=DEPTH, odd_depth=None):
    dt = ((t - epoch + period / 2) % period) - period / 2
    if abs(dt) > duration / 2:
        return 1.0
    number = math.floor((t - epoch + period / 2) / period)
    return 1.0 - (odd_depth if (odd_depth is not None and number % 2) else depth)


def transit_curve(seed=11, sigma=SIGMA, **kw):
    rng = random.Random(seed)
    t = cadence()
    return t, [box(x, **kw) + rng.gauss(0, sigma) for x in t], [sigma] * len(t)


# ----------------------------------------------------------------------------- light curve
def test_light_curve_median_normalization_and_phase():
    result = analyze_light_curve(
        [0, 1, 2, 3, 4], [10, 10, 8, 10, 10], [0.1, 0.1, 0.2, 0.1, 0.1], period=2, epoch=0
    )
    assert result["baseline_flux_median"] == 10
    assert result["normalized_flux"] == [1, 1, 0.8, 1, 1]
    assert result["normalized_uncertainty"][2] == pytest.approx(0.02)
    assert result["phase"] == [0, -0.5, 0, -0.5, 0]
    assert "no detrending, transit fitting" in result["warnings"][0]


def test_light_curve_time_unit_conversion_gives_identical_phase():
    days = [i * 0.25 for i in range(40)]
    flux = [1.0 + 0.001 * (i % 3) for i in range(40)]
    in_days = analyze_light_curve(days, flux, period=1.5, epoch=0.5)
    in_hours = analyze_light_curve([d * 24 for d in days], flux, period=36, epoch=12, time_unit="h")
    assert in_hours["time_unit"] == "d"
    assert in_hours["time_max"] == pytest.approx(in_days["time_max"])
    assert in_hours["period"] == pytest.approx(1.5)
    assert in_hours["phase"] == pytest.approx(in_days["phase"], abs=1e-12)


def test_light_curve_warns_about_gaps_and_misstated_uncertainties():
    t = [i * 0.1 for i in range(30)] + [10 + i * 0.1 for i in range(30)]
    rng = random.Random(4)
    flux = [1 + rng.gauss(0, 0.01) for _ in t]
    result = analyze_light_curve(t, flux, [0.001] * len(t))
    joined = " ".join(result["warnings"])
    assert "Largest time gap" in joined
    assert "uncertainties may be underestimated" in joined
    assert result["largest_gap"] == pytest.approx(10 - 2.9 + 0.1 - 0.1 + 0.0, abs=0.2)
    overestimated = analyze_light_curve(t, flux, [0.1] * len(t))
    assert "overestimated" in " ".join(overestimated["warnings"])


@pytest.mark.parametrize(
    "time,flux,kwargs",
    [
        ([0, 1, 1], [1, 2, 3], {}),  # duplicate timestamp
        ([0, 2, 1], [1, 2, 3], {}),  # unsorted
        ([0, 1, 2], [1, float("nan"), 3], {}),
        ([0, 1, 2], [1, float("inf"), 3], {}),
        ([0, 1], [1, 2], {}),  # too short
        ([0, 1, 2], [1, 2], {}),  # length mismatch
        ([0, 1, 2], [0, 0, 0], {}),  # zero median
        ([0, 1, 2], [-5, -6, -7], {}),  # negative physical flux
        ([0, 1, 2], [1, True, 3], {}),
        ([0, 1, 2], [1, "x", 3], {}),
        ([0, 1, 2], [1, 2, 3], {"uncertainty": [0.1, -0.1, 0.1]}),
        ([0, 1, 2], [1, 2, 3], {"uncertainty": [0.1, 0.1]}),
        ([0, 1, 2], [1, 2, 3], {"period": -1}),
        ([0, 1, 2], [1, 2, 3], {"period": float("nan")}),
        ([0, 1, 2], [1, 2, 3], {"time_unit": "fortnights"}),
    ],
)
def test_light_curve_rejects_invalid_input(time, flux, kwargs):
    with pytest.raises(AstronomyValidationError):
        analyze_light_curve(time, flux, **kwargs)


# ----------------------------------------------------------------------------- transit
def test_transit_depth_and_radius_ratio_recovered_within_uncertainty():
    t, f, e = transit_curve()
    r = analyze_transit(t, f, e, period=PERIOD, epoch=EPOCH, duration=DURATION)
    assert r["detection"] == "transit_signal_detected"
    assert abs(r["depth"] - DEPTH) < 3 * r["depth_uncertainty"]
    assert r["depth_uncertainty"] < 0.0003  # ~10 transits x ~6 points / sigma 8e-4
    assert r["radius_ratio"] == pytest.approx(math.sqrt(DEPTH), rel=0.05)
    assert r["transits_covered"] == 10
    assert r["odd_even"]["difference_sigma"] < 3
    # Sun-like host (P=3 d, T=0.12 d): density upper limit ~ 1 rho_sun, no plausibility warning
    assert 0.5 < r["stellar_density_upper_limit_solar"] < 2.0
    assert not any("density" in w or "a/R*" in w or "Depth >" in w for w in r["warnings"])


def test_transit_depth_unbiased_across_noise_realisations():
    pulls = []
    for seed in range(20, 40):
        t, f, e = transit_curve(seed=seed)
        r = analyze_transit(t, f, e, period=PERIOD, epoch=EPOCH, duration=DURATION)
        pulls.append((r["depth"] - DEPTH) / r["depth_uncertainty"])
    mean = sum(pulls) / len(pulls)
    rms = math.sqrt(sum(p * p for p in pulls) / len(pulls))
    assert abs(mean) < 0.7  # SE of the mean of 20 unit-variance pulls is 0.22
    assert 0.6 < rms < 1.5  # uncertainties are calibrated (rms of pulls ~ 1)


def test_transit_null_and_wrong_ephemeris_are_not_detections():
    rng = random.Random(5)
    t = cadence()
    flat = [1 + rng.gauss(0, SIGMA) for _ in t]
    null = analyze_transit(t, flat, [SIGMA] * len(t), period=PERIOD, epoch=EPOCH, duration=DURATION)
    assert null["detection"] == "no_significant_transit"
    _, f, e = transit_curve()
    wrong = analyze_transit(t, f, e, period=PERIOD, epoch=EPOCH + PERIOD / 2, duration=DURATION)
    assert wrong["detection"] == "no_significant_transit"


def test_transit_uncertainty_inflated_when_stated_errors_are_too_small():
    t, f, _ = transit_curve()  # true noise 8e-4
    honest = analyze_transit(t, f, [SIGMA] * len(t), period=PERIOD, epoch=EPOCH, duration=DURATION)
    understated = analyze_transit(t, f, [SIGMA / 2] * len(t), period=PERIOD, epoch=EPOCH, duration=DURATION)
    assert understated["reduced_chi2_out_of_transit"] == pytest.approx(4.0, rel=0.25)
    assert understated["depth_uncertainty"] == pytest.approx(honest["depth_uncertainty"], rel=0.15)
    assert any("inflated" in w for w in understated["warnings"])


def test_transit_flags_odd_even_depth_mismatch():
    t, f, e = transit_curve(depth=0.01, odd_depth=0.02)
    r = analyze_transit(t, f, e, period=PERIOD, epoch=EPOCH, duration=DURATION)
    assert r["odd_even"]["difference_sigma"] > 3
    assert any("eclipsing binary" in w for w in r["warnings"])


def test_transit_flags_physically_implausible_signals():
    rng = random.Random(3)
    t = cadence()
    # 19 h duration on a 3 d orbit: stellar density < 0.02 rho_sun even for b = 0
    long_dur = [box(x, duration=0.8) + rng.gauss(0, SIGMA) for x in t]
    r = analyze_transit(t, long_dur, [SIGMA] * len(t), period=PERIOD, epoch=EPOCH, duration=0.8)
    assert r["stellar_density_upper_limit_solar"] < 0.02
    assert any("stellar density" in w for w in r["warnings"])
    # 60% deep: cannot be a planet
    deep = [box(x, depth=0.6) + rng.gauss(0, SIGMA) for x in t]
    d = analyze_transit(t, deep, [SIGMA] * len(t), period=PERIOD, epoch=EPOCH, duration=DURATION)
    assert any("Depth > 50%" in w for w in d["warnings"])
    # duration that implies a/R* < 1 (orbit inside the star)
    rng2 = random.Random(8)
    p, dur = 1.0, 0.4  # duration/period = 0.4 > (1+k)/pi = 0.35
    star = [box(x, period=p, duration=dur, epoch=0.5, depth=0.01) + rng2.gauss(0, SIGMA) for x in t]
    s = analyze_transit(t, star, [SIGMA] * len(t), period=p, epoch=0.5, duration=dur)
    assert any("a/R* < 1" in w for w in s["warnings"])


@pytest.mark.parametrize(
    "kwargs",
    [
        {"period": 0, "epoch": EPOCH, "duration": DURATION},
        {"period": -3, "epoch": EPOCH, "duration": DURATION},
        {"period": PERIOD, "epoch": EPOCH, "duration": 0},
        {"period": PERIOD, "epoch": EPOCH, "duration": PERIOD},  # duration >= period
        {"period": PERIOD, "epoch": float("nan"), "duration": DURATION},
        {"period": PERIOD, "epoch": EPOCH, "duration": 0.12, "time_unit": "years"},
        {"period": 1000.0, "epoch": 500.0, "duration": DURATION},  # ephemeris predicts no transit inside the data
    ],
)
def test_transit_rejects_invalid_ephemeris(kwargs):
    t, f, e = transit_curve()
    with pytest.raises(AstronomyValidationError):
        analyze_transit(t, f, e, **kwargs)


def test_transit_single_event_is_reported_with_unverified_periodicity_warning():
    t, f, e = transit_curve()
    r = analyze_transit(t, f, e, period=1000.0, epoch=EPOCH, duration=DURATION)
    assert r["transits_covered"] == 1
    assert any("Fewer than 2 distinct transits" in w for w in r["warnings"])


def test_transit_rejects_zero_uncertainty_and_negative_flux():
    t, f, e = transit_curve()
    with pytest.raises(AstronomyValidationError, match="strictly positive"):
        analyze_transit(t, f, [0.0] + e[1:], period=PERIOD, epoch=EPOCH, duration=DURATION)
    with pytest.raises(AstronomyValidationError, match="negative"):
        analyze_transit(t, [-x for x in f], e, period=PERIOD, epoch=EPOCH, duration=DURATION)


def test_transit_time_unit_conversion_matches_days():
    t, f, e = transit_curve()
    days = analyze_transit(t, f, e, period=PERIOD, epoch=EPOCH, duration=DURATION)
    hours = analyze_transit([x * 24 for x in t], f, e, period=PERIOD * 24, epoch=EPOCH * 24, duration=DURATION * 24, time_unit="h")
    assert hours["depth"] == pytest.approx(days["depth"], rel=1e-9)
    assert hours["period_days"] == pytest.approx(PERIOD)


def test_bls_recovers_injected_period_epoch_duration():
    t, f, e = transit_curve()
    s = search_transit_period(t, f, e, min_period=1.5, max_period=6.0, durations=[0.08, 0.12, 0.16])
    assert s["best_period_days"] == pytest.approx(PERIOD, rel=0.005)
    assert s["best_duration_days"] == pytest.approx(DURATION)
    offset = ((s["best_epoch_days"] - EPOCH + PERIOD / 2) % PERIOD) - PERIOD / 2
    assert abs(offset) < 0.03
    assert s["best_depth"] == pytest.approx(DEPTH, rel=0.15)
    assert s["sde"] > 7
    # the search result is directly usable for the measurement step
    r = analyze_transit(t, f, e, period=s["best_period_days"], epoch=s["best_epoch_days"], duration=s["best_duration_days"])
    assert r["detection"] == "transit_signal_detected"


def test_bls_does_not_claim_a_signal_in_pure_noise():
    rng = random.Random(9)
    t = cadence()
    flat = [1 + rng.gauss(0, SIGMA) for _ in t]
    s = search_transit_period(t, flat, [SIGMA] * len(t), min_period=1.5, max_period=6.0, durations=[0.08, 0.12, 0.16])
    assert s["sde"] < 7 or s["best_snr"] < 7.1
    assert any("SDE" in w or "aliases" in w for w in s["warnings"])


def test_bls_rejects_unsearchable_requests():
    t, f, e = transit_curve()
    with pytest.raises(AstronomyValidationError, match="trial periods"):
        search_transit_period(t, f, e, min_period=0.5, max_period=20, durations=[0.02])
    with pytest.raises(AstronomyValidationError, match="observed span"):
        search_transit_period(t, f, e, min_period=1, max_period=100, durations=[0.1])
    with pytest.raises(AstronomyValidationError, match="shorter than half"):
        search_transit_period(t, f, e, min_period=0.2, max_period=5, durations=[0.2])
    with pytest.raises(AstronomyValidationError):
        search_transit_period(t, f, e, min_period=5, max_period=2, durations=[0.1])


# ----------------------------------------------------------------------------- variability
def sine_series(period=2.5, amp=0.02, sigma=0.005, n=250, seed=7, span=40.0):
    rng = random.Random(seed)
    t = sorted(rng.uniform(0, span) for _ in range(n))
    return t, [1 + amp * math.sin(2 * math.pi * x / period + 0.7) + rng.gauss(0, sigma) for x in t], [sigma] * n


def test_variability_recovers_period_and_amplitude_of_uneven_sine():
    t, f, e = sine_series()
    r = analyze_variability(t, f, e)
    assert r["best_period_days"] == pytest.approx(2.5, rel=0.02)  # grid step df=1/(5*span)
    assert r["semi_amplitude"] == pytest.approx(0.02, rel=0.08)
    assert r["false_alarm_probability"] < 1e-10
    assert r["variable"] is True
    assert r["fractional_rms_amplitude"] == pytest.approx(0.02 / math.sqrt(2), rel=0.1)
    assert r["reduced_chi2_constant"] > 5


def test_variability_matches_independent_least_squares():
    np = pytest.importorskip("numpy")
    t, f, e = sine_series()
    r = analyze_variability(t, f, e)
    w = 2 * math.pi / r["best_period_days"]
    tt = np.array(t)
    design = np.c_[np.ones(len(t)), np.cos(w * tt), np.sin(w * tt)]
    y = np.array(f) / np.median(f)
    coef, *_ = np.linalg.lstsq(design, y, rcond=None)
    reference = 1 - ((y - design @ coef) ** 2).sum() / ((y - y.mean()) ** 2).sum()
    assert r["best_power"] == pytest.approx(reference, abs=1e-9)
    assert r["semi_amplitude"] == pytest.approx(math.hypot(coef[1], coef[2]), rel=1e-9)


def test_variability_periodogram_matches_astropy_generalized_lomb_scargle():
    pytest.importorskip("numpy")
    LombScargle = pytest.importorskip("astropy.timeseries").LombScargle
    t, f, e = sine_series()
    r = analyze_variability(t, f, e)
    y = [v / sorted(f)[len(f) // 2 - 1] for v in f]  # any positive scaling: power is scale-free
    frequency = 1.0 / r["best_period_days"]
    power = LombScargle(t, y, [x for x in e], fit_mean=True, center_data=True).power(frequency, normalization="standard")
    assert r["best_power"] == pytest.approx(float(power), rel=1e-6)


def test_variability_white_noise_is_not_significant():
    t, _, e = sine_series()
    for seed in range(1, 7):
        rng = random.Random(seed)
        f = [1 + rng.gauss(0, 0.005) for _ in t]
        r = analyze_variability(t, f, e)
        assert r["periodic_signal_significant"] is False, seed
        assert r["false_alarm_probability"] > 0.01
        assert r["fractional_rms_amplitude"] < 0.003  # excess variance over stated noise ~ 0


def test_variability_constant_flux_and_long_period_handling():
    t = [i * 0.5 for i in range(40)]
    constant = analyze_variability(t, [2.0] * 40)
    assert constant["variable"] is False and "best_period_days" not in constant
    # period of 30 d in a 20 d window: fewer than two cycles
    f = [1 + 0.05 * math.sin(2 * math.pi * x / 30) for x in t]
    r = analyze_variability(t, f, max_period=25)
    assert any("fewer than two cycles" in w for w in r["warnings"])


def test_variability_rejects_invalid_requests():
    t, f, e = sine_series()
    with pytest.raises(AstronomyValidationError, match="strictly positive"):
        analyze_variability(t, f, [0.0] + e[1:])
    with pytest.raises(AstronomyValidationError, match="at least 10"):
        analyze_variability(t[:5], f[:5])
    with pytest.raises(AstronomyValidationError, match="min_period"):
        analyze_variability(t, f, min_period=10, max_period=5)
    with pytest.raises(AstronomyValidationError, match="Frequency grid"):
        analyze_variability(t, f, min_period=0.001, max_period=19)
    with pytest.raises(AstronomyValidationError):
        analyze_variability(t, f, time_unit="parsecs")


# ----------------------------------------------------------------------------- spectrum
def spectrum(amp=0.3, sigma=0.02, seed=5, slope=0.0, centre=550.0):
    rng = random.Random(seed)
    wl = [500 + 0.1 * i for i in range(1000)]
    flux = [1 + slope * (x - 500) / 100 + amp * math.exp(-0.5 * ((x - centre) / 0.3) ** 2) + rng.gauss(0, sigma) for x in wl]
    return wl, flux


def test_spectrum_integral_and_feature_candidates_on_clean_spectrum():
    result = analyze_spectrum([400, 401, 402, 403, 404, 405, 406], [1, 1, 1, 8, 1, 1, 1])
    assert result["integrated_flux_trapezoid"] == pytest.approx(13)
    assert result["feature_candidates"] == [
        {"index": 3, "wavelength": 403.0, "kind": "emission_candidate", "residual": 7.0, "significance_sigma": None}
    ]
    assert any("noise-free" in w for w in result["warnings"])
    assert "not confirmed spectral lines" in result["warnings"][1]
    absorption = analyze_spectrum([1, 2, 3, 4, 5, 6, 7], [1, 1, 1, 0.2, 1, 1, 1])
    assert [f["kind"] for f in absorption["feature_candidates"]] == ["absorption_candidate"]


def test_noisy_spectrum_recovers_injected_line_with_significance():
    wl, flux = spectrum()
    r = analyze_spectrum(wl, flux, wavelength_unit="nm")
    strongest = max(r["feature_candidates"], key=lambda f: f["significance_sigma"])
    assert abs(strongest["wavelength"] - 550.0) <= 0.1 + 1e-9  # within one pixel
    assert strongest["kind"] == "emission_candidate"
    assert strongest["significance_sigma"] > 10
    assert r["noise_sigma_used"] == pytest.approx(0.02, rel=0.1)
    assert r["continuum_snr"] == pytest.approx(50, rel=0.1)


def test_pure_noise_false_candidate_rate_matches_gaussian_expectation():
    counts, expected = [], None
    for seed in range(100, 160):
        wl, flux = spectrum(amp=0.0, seed=seed)
        r = analyze_spectrum(wl, flux, wavelength_unit="nm")
        counts.append(len(r["feature_candidates"]))
        expected = r["expected_false_candidates_gaussian_noise"]
    mean = sum(counts) / len(counts)
    assert expected == pytest.approx(998 * math.erfc(3 / math.sqrt(2)))
    assert 0.6 * expected < mean < 1.5 * expected  # estimate is approximate (MAD-noise fluctuation, heavy tail)


def test_low_snr_spectrum_is_flagged_and_stronger_threshold_reduces_candidates():
    wl, flux = spectrum(amp=0.0, sigma=0.4, seed=2)
    r = analyze_spectrum(wl, flux, wavelength_unit="nm")
    assert r["continuum_snr"] < 5
    assert any("noisy spectrum" in w for w in r["warnings"])
    strict = analyze_spectrum(wl, flux, wavelength_unit="nm", min_significance=4.5)
    assert len(strict["feature_candidates"]) <= len(r["feature_candidates"])
    assert strict["expected_false_candidates_gaussian_noise"] < r["expected_false_candidates_gaussian_noise"]


def test_sloped_continuum_needs_running_median():
    wl, flux = spectrum(amp=0.3, slope=1.0, seed=6)
    flat = analyze_spectrum(wl, flux, wavelength_unit="nm")
    windowed = analyze_spectrum(wl, flux, wavelength_unit="nm", continuum_window=51)
    # a global median mistakes the slope for noise: noise estimate is ~10x too large
    assert flat["noise_sigma_used"] > 5 * windowed["noise_sigma_used"]
    best = max(windowed["feature_candidates"], key=lambda f: f["significance_sigma"])
    assert abs(best["wavelength"] - 550.0) <= 0.1 + 1e-9 and best["significance_sigma"] > 8


def test_understated_uncertainties_cannot_inflate_significance():
    wl, flux = spectrum(amp=0.0, seed=21)
    honest = analyze_spectrum(wl, flux, [0.02] * len(wl), wavelength_unit="nm")
    understated = analyze_spectrum(wl, flux, [1e-4] * len(wl), wavelength_unit="nm")
    assert understated["noise_sigma_used"] == pytest.approx(honest["noise_sigma_used"], rel=0.1)
    assert len(understated["feature_candidates"]) == len(honest["feature_candidates"])
    assert any("far exceeds stated uncertainties" in w for w in understated["warnings"])


def test_spectrum_wavelength_units_and_plausibility():
    wl, flux = spectrum()
    angstrom = analyze_spectrum([x * 10 for x in wl], flux, wavelength_unit="Å")
    nm = analyze_spectrum(wl, flux, wavelength_unit="nm")
    assert angstrom["wavelength_range_nm"] == pytest.approx(nm["wavelength_range_nm"])
    assert analyze_spectrum([x / 1000 for x in wl], flux, wavelength_unit="µm")["wavelength_range_nm"] == pytest.approx(nm["wavelength_range_nm"])
    with pytest.raises(AstronomyValidationError, match="outside 0.1 nm"):
        analyze_spectrum([x * 1e8 for x in wl], flux, wavelength_unit="nm")
    with pytest.raises(AstronomyValidationError, match="Unsupported wavelength unit"):
        analyze_spectrum(wl, flux, wavelength_unit="keV")
    assert any("wavelength_unit not provided" in w for w in analyze_spectrum(wl, flux)["warnings"])


@pytest.mark.parametrize(
    "wave,flux,kwargs",
    [
        ([1, 3, 2], [1, 2, 1], {}),  # not increasing (message asserted below)
        ([0, 1, 2], [1, 2, 1], {}),  # non-positive wavelength
        ([-1, 1, 2], [1, 2, 1], {}),
        ([1, 2, 3], [1, 2], {}),
        ([1, 2, 3], [1, float("nan"), 1], {}),
        ([1, 2, 3], [-1, -2, -1], {}),  # negative continuum
        ([1, 2, 3], [0, 0, 0], {}),
        ([1, 2, 3], [1, 2, 1], {"uncertainty": [0.1, -0.1, 0.1]}),
        ([1, 2, 3], [1, 2, 1], {"uncertainty": [0.1]}),
        ([1, 2, 3, 4, 5, 6, 7], [1] * 7, {"continuum_window": 4}),
        ([1, 2, 3, 4, 5, 6, 7], [1] * 7, {"continuum_window": 3}),
        ([1, 2, 3, 4, 5, 6, 7], [1] * 7, {"continuum_window": 9}),
        ([1, 2, 3, 4, 5, 6, 7], [1] * 7, {"min_significance": 0}),
        ([1, 2, 3, 4, 5, 6, 7], [1] * 7, {"min_significance": float("nan")}),
    ],
)
def test_spectrum_rejects_invalid_input(wave, flux, kwargs):
    with pytest.raises(AstronomyValidationError):
        analyze_spectrum(wave, flux, **kwargs)


def test_spectrum_rejects_non_monotonic_wavelength():
    with pytest.raises(AstronomyValidationError, match="strictly increasing"):
        analyze_spectrum([1, 3, 2], [1, 2, 1])
