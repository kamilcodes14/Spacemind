# TrES-2 b physical transit fit

This analysis extends the existing BLS period-recovery check with a physical
quadratic-limb-darkened transit model. It is a separate research script and does
not change the Mission Lab UI or hosted application.

## Run

From the repository root, with the documented Python environment:

```bash
npm ci
python -m venv .venv
# Activate .venv, then:
python -m pip install -r requirements-science.txt
python scripts/fetch-observational.py
python scripts/validate-observational.py
python scripts/fit-tres2-transit.py
```

The fetch and validation steps create/check the Q1 FITS file and reference record.
The fit writes:

- `validation/observational/transit-fit/fit-results.json`
- `validation/observational/transit-fit/posterior-samples.csv`
- `validation/observational/transit-fit/folded-transit-fit.png`

## Model and inference

- Input: Kepler Q1 long-cadence PDCSAP flux for TrES-2 b (KIC 11446443).
- Time: BKJD = BJD_TDB − 2454833 days, verified against FITS headers.
- Cadences: finite flux/error, positive error, SAP_QUALITY = 0.
- Per-event baseline: weighted local linear fit to out-of-transit data; its
  formal uncertainty is propagated into normalized point errors.
- Transit: `batman-package`, quadratic limb darkening, exposure integration
  with 7 sub-samples over the 29.4244-minute Kepler long cadence.
- Orbit: circular (`e=0`) is fixed; epoch and period are fitted freely.
- Limb darkening: q1/q2 parameterization with uniform [0,1] priors, mapping
  into physically allowed quadratic coefficients.
- Noise: Gaussian likelihood using supplied photometric errors plus fitted
  extra white-noise jitter.
- Uncertainties: 16th/50th/84th posterior percentiles from `emcee` MCMC. Total duration is derived from each posterior sample for a circular orbit.

The period prior is uniform from 2.45 to 2.49 days; this is deliberately broad
enough to test the Q1 observations against the archive ephemeris rather than
forcing the catalogue period. The reference archive period, transit depth, radius ratio, impact parameter and transit duration (when populated by the archive query) are recorded in the comparison section of the output JSON. Catalogue depth is
contextual: it may represent a different data combination and model.

## Scientific cautions

TrES-2 b is a near-grazing system. Published work emphasizes strong correlations
between the radius ratio, impact parameter and limb-darkening assumptions.
The posterior intervals are conditional on this one-quarter dataset, selected
baseline model, circular orbit, limb-darkening prior and white-noise likelihood.
They do not include a complete systematic-error budget, time-correlated noise,
third-light dilution or model-selection uncertainty.

The script does not claim a new measurement or discovery. The output must be
reviewed for MCMC convergence (chain length versus autocorrelation time,
acceptance fraction, posterior shape and residual structure) before quoting
numbers in a CV or research abstract. An astronomy researcher should review the
method and literature comparison.

## References

- Kreidberg (2015), `batman`: https://lkreidberg.github.io/batman/docs/html/index.html
- Kreidberg, `batman` quickstart and exposure integration API:
  https://lkreidberg.github.io/batman/docs/html/quickstart.html
- A consistent analysis of three years of ground- and space-based photometry
  of TrES-2: https://doi.org/10.1051/0004-6361/201118536
- Photometrically derived masses and radii of the planet and star in the
  TrES-2 system: https://doi.org/10.1088/0004-637X/761/1/53
- NASA Exoplanet Archive, TrES-2 b:
  https://exoplanetarchive.ipac.caltech.edu/overview/TrES-2


## Posterior diagnostic audit

After a fit has completed, run the separate audit without rerunning the sampler:

```bash
python scripts/diagnose-tres2-posterior.py
```

It reconstructs the saved walker trajectories from the flattened CSV and writes
`posterior-diagnostics.json`. The report includes rank-normalized and folded
split-\hat{R}, an approximate rank-normalized bulk effective sample size,
selected posterior correlations and walker-median outliers. It is intended to
make chain disagreement visible rather than relying on a single acceptance
fraction or a single autocorrelation-time estimate.

**Interpretation caveat:** walkers in an `emcee` ensemble are coupled and are
not independent chains in the usual MCMC sense. Therefore the split-\hat{R}
and ESS values produced here are screening diagnostics, not formally calibrated
convergence guarantees. A strong follow-up is to run multiple independently
initialized ensembles, compare their posterior distributions, inspect residuals
and test sensitivity to plausible baseline/noise and orbital assumptions.
Do not discard an outlying walker or narrow priors merely to improve a metric.


## Model assumptions and fitted parameters

| Parameter | Prior | Notes |
|---|---|---|
| `t0_bkjd_tdb` | uniform, guess ± 0.2 d | mid-transit epoch near the BLS guess |
| `period_days` | uniform 2.45–2.49 d | fitted freely, archive period not imposed |
| `rp_over_rstar` | uniform 0.05–0.20 | |
| `a_over_rstar` | uniform 4–20 | |
| `impact_parameter` | uniform 0 – 1+k, and < a/R* | inclination = arccos(b / (a/R*)) |
| `q1`, `q2` | uniform 0–1 | Kipping (2013): u1 = 2√q1·q2, u2 = √q1·(1−2q2) |
| `ln_jitter` | uniform −16 – −5 | extra white noise added in quadrature to the stated errors |

Fixed: circular orbit (e = 0), quadratic limb darkening, no third light, 29.4244-min exposure integrated with 7 sub-samples. Likelihood: Gaussian, σ² = σ_stated² + jitter². Each transit window (±0.16 d) is divided by a weighted, 3σ-clipped linear fit to its out-of-transit points (|Δt| 0.095–0.16 d); the baseline-fit uncertainty is propagated into the point errors.

## Fit-quality output (`fit_quality` in `fit-results.json`)

The model curve, residual plot, `fitted_model_depth_percent` and `fit_quality` use the **highest-posterior sample**, not the component-wise medians. Medians of a degenerate posterior are not a point the sampler visited and can fit markedly worse (on the validation data: χ² 240.6 vs 193.0, Δln P = −24). `fit_quality` reports χ², reduced χ², residual rms/mean, lag-1 residual autocorrelation (bound 3/√N) and the fraction of points beyond 3σ, with warnings. `model_depth_percent_posterior` gives the depth distribution from 300 posterior draws.

## Validation (`tests/test_tres2_fit.py`)

The real Kepler file requires MAST access, so the suite injects a TrES-2 b-like signal (P = 2.47063 d, Rp/R* = 0.125, a/R* = 7.9, b = 0.84, u = 0.37/0.27, 350 ppm noise, slow trends, flagged/NaN cadences, deliberately wrong starting ephemeris) and runs the *actual* pipeline. `python -m pytest tests/test_tres2_fit.py` (~2 min; `RUN_SLOW=1` adds an ~4-min calibration run over 8 noise realisations). Results for one seeded run (40 walkers, 9000 steps, 3000 burn-in):

| parameter | injected | posterior median | ±1σ (half 16–84) |
|---|---|---|---|
| `t0_bkjd_tdb` | 134.0 | 134.0000 | 0.00027 |
| `period_days` | 2.47063 | 2.47072 | 0.000036 |
| `rp_over_rstar` | 0.125 | 0.115 | 0.017 |
| `a_over_rstar` | 7.9 | 9.3 | 1.7 |
| `impact_parameter` | 0.84 | 0.66 | 0.26 |
| `q1`, `q2` | 0.41, 0.29 | 0.83, 0.87 | 0.16, 0.15 (bounded, non-Gaussian) |

Fit quality at the highest-posterior sample: χ² = 193.0 for N = 214 (reduced 0.94), lag-1 residual autocorrelation 0.10 (3σ bound 0.21), 0.5 % of points beyond 3σ.

**What is and is not recovered.** Over 8 independent noise realisations the epoch and period pulls have rms ≈ 1 (calibrated), and the model transit depth is recovered to ±0.03 percentage points (injected 1.405 %). The individual `Rp/R*`, `a/R*`, `b` and limb-darkening values are **not** reliably recovered: in 3 of 7 realisations the injected `Rp/R*` lies outside the posterior, the total duration is biased low by ≈ 0.1 h (injected 1.80 h), and the limb-darkening posteriors are broad and prior-shaped. This is the near-grazing degeneracy combined with uniform priors; treat those parameters, and any literature comparison built on them, as prior-dependent. Informative priors (e.g. stellar density, limb-darkening tables) and longer data would be needed to constrain them.

**Convergence.** The 9000-step validation chain has ~6000 post-burn-in steps against integrated autocorrelation times of 340–630 steps (≈ 10–18 τ), below the 50 τ heuristic; the script correctly reports `autocorrelation_time_unreliable`/`chain_too_short`. The production setting (110 000 steps) has not been run on the real data in this environment.

## Defects found and fixed during validation

1. `requirements-science.txt` was missing `setuptools`; `import batman` fails on a clean Python 3.12 environment (`No module named 'distutils'`), so the documented install could not run the script.
2. The chain was not reproducible: `random_seed` seeded only the initial positions, while emcee draws proposals from the global NumPy state. The seed is now passed through an `emcee.State`.
3. The plotted/derived model used component-wise medians (see above); it now uses the highest-posterior sample and the report states so. The reported inclination median is now the posterior median of per-sample inclinations.
4. A wrong epoch/period guess produced "complete" baseline-only windows and the fit silently modelled noise; `select_transit_windows` now requires a ≥ 5σ central dip.
5. The transit duration used the median period for every sample; it now uses each sample's period (`total_duration_days`, checked against numerical first/fourth contact times).

## Not validated

Real Kepler data, the 110 000-step production run, `diagnose-tres2-posterior.py` on a fresh posterior, eccentric orbits, third light, correlated noise, and the literature-comparison fields beyond their arithmetic.
