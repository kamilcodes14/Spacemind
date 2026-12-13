# Astronomy analysis in Mission Lab

Mission Lab loads the shared `src/science/astronomy.py` module (pure standard library) in its isolated Pyodide worker as `spacemind_astronomy`. Uploaded files stay in the temporary browser workspace.

All functions are deterministic, exploratory estimators with explicit assumptions. They return a dict containing a `warnings` list that must be shown to the user. Invalid input raises `AstronomyValidationError` (rendered as the run error).

## Units
`time_unit` (`d`, `h`, `min`, `s`) converts the time array **and** every time-valued argument of the same call (period, epoch, duration, min/max_period) to days. `wavelength_unit` (`nm`, `angstrom`/`Å`, `um`/`µm`, `mm`) is checked against a 0.1 nm – 10 mm plausibility range. Without a unit nothing is converted and a warning says so. Flux must be a positive physical flux (negative or zero medians are rejected).

## Functions
| Function | What it does | Key validation / plausibility |
|---|---|---|
| `analyze_light_curve` | median normalisation, robust MAD scatter, optional phase for a supplied period/epoch | strictly increasing finite time, ≥3 points, non-negative uncertainties, cadence-gap and stated-vs-observed-scatter warnings |
| `analyze_transit` | box depth for a **supplied** period/epoch/duration; depth error from weighted means, inflated by √(reduced χ²) of out-of-transit scatter; odd/even depths; `radius_ratio = √depth` | zero uncertainty rejected; duration < period; ≥3 in-transit and ≥10 out-of-transit points; flags depth > 50 %, k > 0.3, duration implying a/R* < 1, implied stellar-density upper limit < 0.02 ρ☉ (b = 0), single transit, odd/even mismatch |
| `search_transit_period` | weighted box-least-squares over a uniform frequency grid, epoch refinement, SDE | grid capped (20 000 periods), series binned to ≤800 points, at least one full cycle required; aliases (P/2, 2P) warned |
| `analyze_variability` | RMS, 5–95 % range, fractional rms amplitude (excess variance), generalized Lomb–Scargle (floating mean) with analytic false-alarm probability | ≥10 points, ≤5000 points, ≤10 000 frequencies, <2 cycles warning, constant flux handled |
| `analyze_spectrum` | continuum (global or running median), noise = max(MAD σ, median stated σ), strict local-extremum candidates with significance, expected false-candidate count | positive increasing wavelength, unit range check, understated uncertainties cannot inflate significance, low-SNR warning, noise-free spectra flagged |

## Example
```python
from spacemind_astronomy import search_transit_period, analyze_transit
s = search_transit_period(t, f, e, min_period=1.5, max_period=6, durations=[0.08, 0.12, 0.16])
r = analyze_transit(t, f, e, period=s["best_period_days"], epoch=s["best_epoch_days"], duration=s["best_duration_days"])
print(r["depth"], r["depth_uncertainty"], r["warnings"])
```

## Scientific limitations
- Transit depth is a **box** estimate: no limb darkening, ingress/egress, impact parameter, dilution or detrending. Use the TrES-2 b fit (PR #11) for a physical model. `radius_ratio` assumes a uniform disk.
- BLS aliases are common; SDE is empirical, not a calibrated false-alarm probability. Epoch resolution is a fraction of the shortest duration.
- Lomb–Scargle FAP assumes white Gaussian noise and is approximate for red noise or irregular sampling. Power was cross-checked against NumPy least squares and `astropy.timeseries.LombScargle`.
- Spectral features are strict local extrema, not identified lines; no wavelength calibration, telluric or continuum fitting. The expected-false-candidate count assumes white Gaussian noise; measured rates on 300 simulated pure-noise spectra were ~8 % above it and over-dispersed.
- Time systems (BJD/TDB vs MJD), quality flags and barycentric corrections are not handled.
- Only synthetic data with injected signals were used for validation; no real mission light curves or spectra have been run.
