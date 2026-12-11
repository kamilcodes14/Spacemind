# Astronomy analysis in Mission Lab

Mission Lab loads the shared `src/science/astronomy.py` module in its isolated Pyodide runtime. Uploaded files remain in the temporary browser workspace unless explicitly saved elsewhere.

## Light curves

After uploading a CSV/FITS dataset, identify its time and flux columns and run:

```python
import csv
from spacemind_astronomy import analyze_light_curve
with open("lightcurve.csv", newline="", encoding="utf-8-sig") as stream:
    rows = list(csv.DictReader(stream))
time = [float(row["time"]) for row in rows]
flux = [float(row["flux"]) for row in rows]
result = analyze_light_curve(time, flux)
print(result)
```

Optionally provide `uncertainty=` with per-observation errors, and `period=` plus `epoch=` to calculate phase using supplied ephemeris.

## One-dimensional spectra

```python
import csv
from spacemind_astronomy import analyze_spectrum
with open("spectrum.csv", newline="", encoding="utf-8-sig") as stream:
    rows = list(csv.DictReader(stream))
wavelength = [float(row["wavelength"]) for row in rows]
flux = [float(row["flux"]) for row in rows]
result = analyze_spectrum(wavelength, flux)
print(result)
```

## Scientific limitations

These are exploratory, deterministic summaries. Light curves are median-normalized; there is no detrending, transit fitting, cadence correction, or uncertainty propagation. Spectra use a global median continuum and a simple robust local-extrema threshold; there is no wavelength calibration, continuum fitting, telluric correction, or line identification. Verify units, time systems, quality flags, calibration and domain-specific assumptions before interpreting results.
