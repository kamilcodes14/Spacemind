"""Validation of scripts/fit-tres2-transit.py on realistic synthetic TrES-2 b Kepler data.

The real Kepler Q1 file needs network access to MAST, so these tests inject a known
TrES-2 b-like signal (P = 2.47063 d, Rp/R* = 0.125, a/R* = 7.9, b = 0.84, 29.4244-min
cadence, ~350 ppm noise, slow instrumental trends, bad-quality cadences) and check the
*actual* pipeline: window selection + local baseline, physical model, MCMC, uncertainty
handling, residual quality, and the full main() report.  They validate the software, not
the astrophysics of the real target.
"""
import importlib.util
import json
import pathlib

import pytest

np = pytest.importorskip("numpy")
batman = pytest.importorskip("batman")
pytest.importorskip("emcee")
fits = pytest.importorskip("astropy.io.fits")
pytest.importorskip("matplotlib")

ROOT = pathlib.Path(__file__).resolve().parents[1]
_spec = importlib.util.spec_from_file_location("fit_tres2", ROOT / "scripts" / "fit-tres2-transit.py")
fit = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fit)

TRUE = dict(t0=134.0, per=2.47063, rp=0.125, a=7.9, b=0.84, u1=0.37, u2=0.27, jitter=1e-4)
Q1 = (TRUE["u1"] + TRUE["u2"]) ** 2
Q2 = TRUE["u1"] / (2 * (TRUE["u1"] + TRUE["u2"]))
THETA_TRUE = np.array([TRUE["t0"], TRUE["per"], TRUE["rp"], TRUE["a"], TRUE["b"], Q1, Q2, np.log(TRUE["jitter"])])
SIGMA = 3.5e-4
# starting ephemeris deliberately wrong, like a BLS candidate (+0.0016 d period, +0.01 d epoch)
EPOCH_GUESS, PERIOD_GUESS = TRUE["t0"] + 0.01, 2.4722


def transit_params(theta=THETA_TRUE):
    p = batman.TransitParams()
    p.t0, p.per, p.rp, p.a = theta[:4]
    p.inc = float(np.degrees(np.arccos(theta[4] / theta[3])))
    p.ecc, p.w, p.limb_dark = 0.0, 90.0, "quadratic"
    p.u = [float(v) for v in fit.transform_limb_darkening(theta[5], theta[6])]
    return p


def synthetic_q1(seed=1, noise_scale=1.0, with_trend=True):
    """Return time, flux (e-/s), flux_err, quality as in a Kepler PDCSAP table."""
    rng = np.random.default_rng(seed)
    cadence = fit.LONG_CADENCE_DAYS
    time = 131.5 + cadence * np.arange(int(33.0 / cadence))
    p = transit_params()
    model = batman.TransitModel(p, time, supersample_factor=fit.SUPERSAMPLE, exp_time=cadence).light_curve(p)
    noise = rng.normal(0.0, noise_scale * np.sqrt(SIGMA**2 + TRUE["jitter"] ** 2), len(time))
    trend = np.ones_like(time)
    if with_trend:
        trend = 1 + 4e-4 * np.sin(2 * np.pi * (time - 131.5) / 11.0) + 1.5e-4 * (time - 131.5) / 33.0
    flux = 1.6e5 * trend * (model + noise)
    error = np.full(len(time), SIGMA * 1.6e5)
    quality = np.zeros(len(time), dtype=int)
    bad = rng.choice(len(time), 25, replace=False)
    quality[bad[:15]] = 16
    flux[bad[15:20]] = np.nan
    error[bad[20:]] = 0.0
    return time, flux, error, quality


@pytest.fixture(scope="module")
def prepared():
    time, flux, error, quality = synthetic_q1()
    return fit.select_transit_windows(time, flux, error, quality, EPOCH_GUESS, PERIOD_GUESS)


# ----------------------------------------------------------------------------- data selection
def test_window_selection_drops_bad_cadences_and_normalises_each_event(prepared):
    t, y, dy, event, *_ = prepared
    assert len(np.unique(event)) == 14  # every transit in the 33-day quarter
    assert np.all(np.diff(t) > 0) and np.all(np.isfinite(y)) and np.all(dy > 0)
    # out-of-transit points (> 0.1 d from the true mid-transit) must be normalised to unity
    phase = ((t - TRUE["t0"] + TRUE["per"] / 2) % TRUE["per"]) - TRUE["per"] / 2
    oot = np.abs(phase) > 0.1
    assert abs(np.mean(y[oot]) - 1.0) < 5e-5
    assert np.std(y[oot]) == pytest.approx(SIGMA, rel=0.25)
    # propagated errors include the baseline-fit uncertainty, so they exceed the raw photometric ones
    assert np.median(dy) > SIGMA * 1.05


def test_window_selection_rejects_flagged_and_nonfinite_cadences():
    time, flux, error, quality = synthetic_q1()
    t, *_ = fit.select_transit_windows(time, flux, error, quality, EPOCH_GUESS, PERIOD_GUESS)
    clean = fit.select_transit_windows(time, np.nan_to_num(flux, nan=1.6e5), np.where(error > 0, error, 5.6e1),
                                      np.zeros_like(quality), EPOCH_GUESS, PERIOD_GUESS)[0]
    assert len(t) < len(clean)  # flagged / NaN / zero-error cadences were removed
    with pytest.raises(RuntimeError, match="No significant dip"):
        fit.select_transit_windows(time, flux, error, quality, EPOCH_GUESS + 1.2, PERIOD_GUESS)  # epoch misses every transit


# ----------------------------------------------------------------------------- physics kernel
def test_limb_darkening_parameterisation_is_always_physical():
    q = np.linspace(0.01, 0.99, 25)
    for q1 in q:
        for q2 in q:
            u1, u2 = fit.transform_limb_darkening(q1, q2)
            assert u1 >= 0 and u1 + u2 <= 1 + 1e-12 and u1 + 2 * u2 >= -1e-12  # Kipping (2013) positivity/monotonic bounds
    u1, u2 = fit.transform_limb_darkening(Q1, Q2)
    assert (u1, u2) == pytest.approx((TRUE["u1"], TRUE["u2"]), abs=1e-9)


def test_model_depth_matches_analytic_uniform_disk_limit():
    p = batman.TransitParams()
    p.t0, p.per, p.rp, p.a, p.inc, p.ecc, p.w, p.u, p.limb_dark = 0.0, 2.47063, 0.1, 7.9, 90.0, 0.0, 90.0, [0.0, 0.0], "quadratic"
    flux = batman.TransitModel(p, np.linspace(-0.01, 0.01, 11), supersample_factor=fit.SUPERSAMPLE, exp_time=fit.LONG_CADENCE_DAYS).light_curve(p)
    assert 1 - flux.min() == pytest.approx(0.1**2, abs=2e-5)


def test_total_duration_formula_matches_numerical_contact_times():
    for b, k in [(0.0, 0.1), (0.5, 0.125), (0.84, 0.125), (0.95, 0.09)]:
        theta = THETA_TRUE.copy(); theta[2], theta[4] = k, b
        p = transit_params(theta)
        grid = np.linspace(-0.2, 0.2, 400001)
        flux = batman.TransitModel(p, grid + theta[0]).light_curve(p)
        inside = grid[flux < 1.0 - 1e-12]
        numeric = inside.max() - inside.min()
        analytic = float(fit.total_duration_days(theta[1], k, theta[3], b))
        assert analytic == pytest.approx(numeric, rel=2e-3), (b, k)
    # TrES-2 b literature total duration is ~1.8 h
    assert 24 * float(fit.total_duration_days(TRUE["per"], TRUE["rp"], TRUE["a"], TRUE["b"])) == pytest.approx(1.8, abs=0.15)


def test_log_probability_enforces_physical_support_and_prefers_truth(prepared):
    t, y, dy, _, e0, p0 = prepared
    params, model = fit.make_model(t)
    lp = lambda th: fit.log_probability(th, t, y, dy, model, params, e0, p0)
    assert np.isfinite(lp(THETA_TRUE))
    bad = {
        "negative impact": (4, -0.1), "impact above 1+k": (4, 1.2), "impact>a": (3, 0.5),
        "rp too small": (2, 0.01), "q1 out of range": (5, 1.2), "period outside prior": (1, 2.6), "jitter too large": (7, 0.0),
    }
    for label, (index, value) in bad.items():
        theta = THETA_TRUE.copy(); theta[index] = value
        assert lp(theta) == -np.inf, label
    # the injected truth fits better than a depth-biased or shifted model
    for index, delta in [(2, 0.02), (0, 0.01), (1, 3e-4)]:
        theta = THETA_TRUE.copy(); theta[index] += delta
        assert lp(theta) < lp(THETA_TRUE) - 5, index


# ----------------------------------------------------------------------------- sampling
@pytest.fixture(scope="module")
def chain(prepared):
    t, y, dy, _, e0, p0 = prepared
    sampler, samples, names, params, model = fit.run_sampler(
        t, y, dy, e0, p0, n_walkers=40, n_steps=9000, burn_in=3000, thin=10, progress=False
    )
    return sampler, samples, names, params, model


def model_depth_percent(theta):
    p = transit_params(theta)
    grid = np.linspace(theta[0] - 0.05, theta[0] + 0.05, 201)
    flux = batman.TransitModel(p, grid, supersample_factor=fit.SUPERSAMPLE, exp_time=fit.LONG_CADENCE_DAYS).light_curve(p)
    return 100.0 * (1.0 - flux.min())


TRUE_DEPTH_PERCENT = model_depth_percent(THETA_TRUE)  # ~1.405 %


def test_mcmc_recovers_the_well_constrained_observables(chain):
    _, samples, names, *_ = chain
    q16, q50, q84 = np.quantile(samples, [0.16, 0.5, 0.84], axis=0)
    sigma = (q84 - q16) / 2
    # epoch and period are tightly constrained and (see the slow calibration test) calibrated
    assert abs(q50[0] - TRUE["t0"]) < 0.002 and sigma[0] < 0.001
    assert abs(q50[1] - TRUE["per"]) < 3e-4 and sigma[1] < 1e-4
    low, high = np.quantile(samples[:, :2], [0.005, 0.995], axis=0)
    assert np.all(low <= THETA_TRUE[:2]) and np.all(THETA_TRUE[:2] <= high)
    # the starting period was biased by +1.6e-3 d (~40 sigma); the chain must have left it
    assert abs(q50[1] - PERIOD_GUESS) > 1e-3
    # the transit *depth* is an observable and is recovered even though Rp/R*, b, a/R* and limb
    # darkening individually are prior/degeneracy dominated for this near-grazing geometry
    draws = samples[np.linspace(0, len(samples) - 1, 150).astype(int)]
    depths = np.array([model_depth_percent(row) for row in draws])
    assert abs(np.median(depths) - TRUE_DEPTH_PERCENT) < 0.1
    # the unconstrained parameters must NOT be reported as tightly measured
    assert q84[3] - q16[3] > 0.5  # a/R* 68% interval is broad
    assert (q84[5] - q16[5]) > 0.2 and (q84[6] - q16[6]) > 0.2  # limb darkening stays broad


def test_posterior_shows_expected_grazing_degeneracy(chain):
    _, samples, *_ = chain
    corr = np.corrcoef(samples[:, 2], samples[:, 4])[0, 1]  # Rp/R* vs impact parameter
    assert corr > 0.3  # larger planet <-> larger impact parameter at fixed depth/duration


def test_highest_posterior_sample_fits_white_noise_data_but_component_median_may_not(chain, prepared):
    sampler, samples, names, params, model = chain
    t, y, dy, *_ = prepared
    log_prob = sampler.get_log_prob(discard=3000, thin=10, flat=True)
    best = samples[int(np.argmax(log_prob))]
    median = np.median(samples, axis=0)

    def diagnostics(theta):
        params.t0, params.per, params.rp, params.a = theta[:4]
        params.inc = float(np.degrees(np.arccos(theta[4] / theta[3])))
        params.u = [float(v) for v in fit.transform_limb_darkening(theta[5], theta[6])]
        return fit.fit_diagnostics(y, dy, model.light_curve(params), theta[7], len(names))

    good, mid = diagnostics(best), diagnostics(median)
    assert 0.8 < good["reduced_chi_square"] < 1.2
    assert abs(good["normalized_residual_lag1_autocorrelation"]) < good["lag1_autocorrelation_3sigma_bound"]
    assert good["warnings"] == []
    assert good["fraction_beyond_3_sigma"] < 0.02
    assert abs(good["residual_mean"]) < 1e-4
    assert mid["chi_square"] >= good["chi_square"]  # the median never fits better than the best sample


def test_convergence_summary_never_claims_convergence_for_a_short_chain(chain):
    sampler, *_ = chain
    autocorr, max_tau, required, meets, effective, status, message, steps = fit.convergence_summary(sampler, 3000, 40)
    assert steps == 6000
    assert meets is False and status in {"autocorrelation_time_unreliable", "chain_too_short"}
    assert "autocorrelation" in message.lower() or "heuristic" in message.lower()


def test_chain_depends_only_on_the_seed_not_on_global_numpy_state(prepared):
    # emcee draws proposals from the global NumPy state unless given one; a reproducible
    # chain must not depend on it (this differs between processes in practice).
    t, y, dy, _, e0, p0 = prepared
    kw = dict(n_walkers=16, n_steps=400, burn_in=0, thin=1, progress=False)
    np.random.seed(111)
    a = fit.run_sampler(t, y, dy, e0, p0, seed=5, **kw)[1]
    np.random.seed(222)
    b = fit.run_sampler(t, y, dy, e0, p0, seed=5, **kw)[1]
    c = fit.run_sampler(t, y, dy, e0, p0, seed=6, **kw)[1]
    assert np.array_equal(a, b)
    assert not np.array_equal(a, c)


# ----------------------------------------------------------------------------- uncertainty handling
def test_underestimated_errors_are_absorbed_by_the_jitter_term():
    time, flux, error, quality = synthetic_q1(seed=3, noise_scale=2.0)  # true scatter 2x the stated errors
    t, y, dy, _, e0, p0 = fit.select_transit_windows(time, flux, error, quality, EPOCH_GUESS, PERIOD_GUESS)
    _, samples, *_ = fit.run_sampler(t, y, dy, e0, p0, n_walkers=40, n_steps=6000, burn_in=2000, thin=10, progress=False)
    extra = np.exp(np.quantile(samples[:, 7], [0.16, 0.5, 0.84]))
    expected = np.sqrt((2.0 * np.sqrt(SIGMA**2 + TRUE["jitter"] ** 2)) ** 2 - np.median(dy) ** 2)  # missing variance
    assert extra[0] < expected < extra[2] * 1.3  # fitted jitter brackets the injected missing noise
    honest = fit.run_sampler(*fit.select_transit_windows(*synthetic_q1(seed=3), EPOCH_GUESS, PERIOD_GUESS)[:3],
                             EPOCH_GUESS, PERIOD_GUESS, n_walkers=40, n_steps=6000, burn_in=2000, thin=10, progress=False)[1]
    assert np.std(samples[:, 2]) > 1.2 * np.std(honest[:, 2])  # noisier data -> wider radius-ratio posterior


# ----------------------------------------------------------------------------- end to end
def test_main_end_to_end_writes_a_complete_honest_report(tmp_path, monkeypatch):
    data = tmp_path / "observational"
    data.mkdir()
    time, flux, error, quality = synthetic_q1(seed=2)
    columns = [
        fits.Column(name="TIME", format="D", array=time),
        fits.Column(name="PDCSAP_FLUX", format="D", array=flux),
        fits.Column(name="PDCSAP_FLUX_ERR", format="D", array=error),
        fits.Column(name="SAP_QUALITY", format="J", array=quality),
    ]
    hdu = fits.BinTableHDU.from_columns(columns)
    hdu.header["TIMESYS"], hdu.header["BJDREFI"] = "TDB", 2454833
    fits.HDUList([fits.PrimaryHDU(), hdu]).writeto(data / "tres2-q1.fits")
    (data / "results.json").write_text(json.dumps({"transit": {
        "epoch_bkjd_tdb_days": EPOCH_GUESS, "period_days": PERIOD_GUESS,
        "reference": {"pl_orbper": 2.47063, "pl_trandep": 1.6, "pl_ratror": 0.125, "pl_imppar": 0.84, "pl_trandur": 1.8},
    }}))
    for name, value in dict(DATA=data, FIT=data / "transit-fit", N_WALKERS=24, N_STEPS=2500, BURN_IN=500, THIN=10).items():
        monkeypatch.setattr(fit, name, value)
    fit.main()
    report = json.loads((data / "transit-fit" / "fit-results.json").read_text())
    assert (data / "transit-fit" / "folded-transit-fit.png").stat().st_size > 10_000
    assert (data / "transit-fit" / "posterior-samples.csv").read_text().splitlines()[0].startswith("t0_bkjd_tdb,period_days")
    assert report["data"]["transit_events_used"] == 14
    assert report["fit_quality"]["point_estimate"] == "highest-posterior sample"
    assert report["fit_quality"]["warnings"] == [] and 0.8 < report["fit_quality"]["reduced_chi_square"] < 1.25
    assert report["sampler"]["convergence_diagnostics"]["meets_50_tau_heuristic"] is False  # 2000-step chain must not claim convergence
    assert abs(report["literature_comparison"]["period_difference_days"]) < 5e-4
    assert abs(report["derived"]["fitted_model_depth_percent"] - 1.6) < 0.35
    depth = report["derived"]["model_depth_percent_posterior"]
    assert depth["q16"] < depth["median"] < depth["q84"]
    assert 1.5 < report["derived"]["total_transit_duration_hours"]["median"] < 2.1
    assert report["limitations"] and "circular" in " ".join(report["limitations"]).lower()
    # the reported point estimate must be the highest-posterior saved sample, not the component-wise median
    saved = np.loadtxt(data / "transit-fit" / "posterior-samples.csv", delimiter=",", skiprows=1)
    t, y, dy, *_ = fit.select_transit_windows(time, flux, error, quality, EPOCH_GUESS, PERIOD_GUESS)
    params, model = fit.make_model(t)
    logp = np.array([fit.log_probability(row, t, y, dy, model, params, EPOCH_GUESS, PERIOD_GUESS) for row in saved])
    assert report["fit_quality"]["log_probability"] == pytest.approx(logp.max(), abs=1e-6)
    assert logp.max() > fit.log_probability(np.median(saved, axis=0), t, y, dy, model, params, EPOCH_GUESS, PERIOD_GUESS)


@pytest.mark.skipif(not __import__("os").environ.get("RUN_SLOW"), reason="~4-5 min; set RUN_SLOW=1 for the multi-realisation calibration run")
def test_epoch_period_and_depth_uncertainties_are_calibrated_across_realisations():
    pulls, depth_errors = [], []
    for seed in range(101, 109):
        time, flux, error, quality = synthetic_q1(seed=seed)
        t, y, dy, _, e0, p0 = fit.select_transit_windows(time, flux, error, quality, EPOCH_GUESS, PERIOD_GUESS)
        _, samples, *_ = fit.run_sampler(t, y, dy, e0, p0, n_walkers=40, n_steps=6000, burn_in=2000, thin=10, progress=False)
        q16, q50, q84 = np.quantile(samples[:, :2], [0.16, 0.5, 0.84], axis=0)
        pulls.append((q50 - THETA_TRUE[:2]) / ((q84 - q16) / 2))
        draws = samples[np.linspace(0, len(samples) - 1, 100).astype(int)]
        depth_errors.append(np.median([model_depth_percent(row) for row in draws]) - TRUE_DEPTH_PERCENT)
    rms = np.sqrt(np.mean(np.square(pulls), axis=0))
    assert np.all((0.6 < rms) & (rms < 1.6)), rms  # pull rms ~ 1 means the quoted errors are honest
    assert np.max(np.abs(depth_errors)) < 0.1
