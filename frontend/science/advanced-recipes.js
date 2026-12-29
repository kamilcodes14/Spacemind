import { DATA_FILENAME, LOADER_PY } from './loaders.js';
export const advancedDefaults = {
  budget: {
    burns: '1200, 850, 300',
    margin: 10,
    isp: 320,
    wet: 10000,
    dry: 4000,
  },
  lightcurve: { filename: 'lightcurve.csv' },
  transit: {
    filename: 'lightcurve.csv',
    minimum: 1,
    maximum: 10,
    duration: 0.1,
  },
  spectrum: {
    filename: 'spectrum.csv',
    unit: 'Angstrom',
    line_center: 6562.8,
    window: 40,
    rest_wavelength: 0,
  },
  hrdiagram: { filename: 'spacemind-gaia.csv' },
  decay: { altitude: 400, days: 30, ballistic: 100, density: 4e-12, scale: 50 },
};
export const advancedTitles = {
  budget: 'Mission delta-v budget',
  lightcurve: 'Light curve analysis',
  transit: 'Transit search (BLS)',
  spectrum: 'Spectrum line analysis',
  hrdiagram: 'Gaia HR diagram',
  decay: 'Orbit decay estimate',
};
export function advancedRecipe(kind, p) {
  const file = (pattern = DATA_FILENAME) => {
    if (typeof p.filename !== 'string' || !pattern.test(p.filename))
      throw Error(
        pattern === DATA_FILENAME
          ? 'Use a simple .csv, .json, .xlsx or .fits filename.'
          : 'Use a simple .csv filename.',
      );
    return JSON.stringify('/work/' + p.filename);
  };
  if (kind === 'budget')
    return `# Ideal rocket performance; user-specified burn budget. No automatic loss model.
import numpy as np
burns = np.array(${JSON.stringify(p.burns.split(',').map(Number))}, dtype=float)
margin = ${p.margin}/100
available = ${p.isp}*9.80665*np.log(${p.wet}/${p.dry})
required = burns.sum()*(1+margin)
propellant = ${p.wet}*(1-np.exp(-required/(${p.isp}*9.80665)))
assert np.all(burns >= 0) and available >= 0
result_rows = [{'required_m_s':float(required),'available_m_s':float(available),'reserve_m_s':float(available-required),'propellant_kg':float(propellant)}]
print(result_rows[0])
print('Feasible under these assumptions:', bool(available >= required))
print('Add gravity, drag and steering losses to the burn list if applicable.')
`;
  if (['lightcurve', 'transit'].includes(kind))
    return `# Upload a CSV, JSON, XLSX or FITS table with time (days) and flux. No synthetic observations.
import numpy as np
import matplotlib.pyplot as plt
from astropy.timeseries import LombScargle, BoxLeastSquares
${LOADER_PY}cols = load_table(${file()})
tn = pick(cols, ('time', 'bjd', 'btjd', 'bkjd', 'mjd', 'jd', 'hjd', 't'))
fn = pick(cols, ('flux', 'pdcsap_flux', 'sap_flux', 'flux_norm', 'relative_flux'))
if tn is None or fn is None:
    raise ValueError('Need time and flux columns. Columns found: ' + ', '.join(sorted(cols)))
en = pick(cols, (fn + '_err', 'flux_err', 'pdcsap_flux_err', 'sap_flux_err', 'flux_error', 'e_flux'))
t, f = cols[tn], cols[fn]
err = cols[en] if en else None
print('Columns used: time =', tn, '| flux =', fn, '| flux_err =', en)
valid = np.isfinite(t) & np.isfinite(f)
if err is not None: valid &= np.isfinite(err) & (err>0)
for flag in ('quality','sap_quality'):
    if flag in cols: valid &= cols[flag]==0
print('Input rows:',len(t),'quality/finite rows:',int(valid.sum()))
t, f = t[valid], f[valid]
if err is not None: err=err[valid]
if len(t)<30 or len(t)>20000 or np.ptp(t)<=0 or np.median(f)==0:
    raise ValueError('Use 30–20,000 finite measurements with nonzero time span and median flux.')
order=np.argsort(t); t=t[order]; median=float(np.median(f));f=f[order]/median
if err is not None: err=err[order]/abs(median)
print('Time values are preserved from the input table. Supply the time system and reference epoch in your provenance; no UTC/TDB conversion is performed.')
print('No detrending is applied. Flux errors supplied:',err is not None)
plt.figure();plt.plot(t,f,'.',ms=2);plt.xlabel('Time (days)');plt.ylabel('Relative flux');plt.title('Uploaded light curve')
${
  kind === 'transit'
    ? `periods=np.linspace(${p.minimum},${p.maximum},2000)
if ${p.maximum}>np.ptp(t)/2:
    raise ValueError('Maximum period must allow at least two cycles in the observed baseline.')
model=BoxLeastSquares(t,f,dy=err)
if np.any(np.diff(t)<=0): raise ValueError('Repeated timestamps. Resolve duplicate measurements before a transit search.')
if np.ptp(f)==0: raise ValueError('Constant flux has no measurable transit.')
power=model.power(periods,${p.duration})
i=int(np.nanargmax(power.power)); period=float(power.period[i]); epoch=float(power.transit_time[i])
print('Candidate period (days):',period,'depth:',float(power.depth[i]),'duration (days):',float(power.duration[i]))
print('Epoch in input time system (days):',epoch)
print('Period grid step (days), NOT a confidence interval:',float(periods[1]-periods[0]))
if err is not None: print('Conditional box-depth standard error:',float(power.depth_err[i]),'; excludes correlated noise, detrending and model uncertainty.')
else: print('Flux errors absent: no calibrated depth uncertainty is reported.')
phase=((t-epoch+period/2)%period)-period/2
duration=float(power.duration[i])
inside=np.abs(phase)<duration/2
cycle=np.rint((t-epoch)/period).astype(int)
events,counts=np.unique(cycle[inside],return_counts=True)
print('Sampled transit windows:',len(events),'with at least three points:',int(np.sum(counts>=3)))
if np.sum(counts>=3)<3: print('Sparse coverage. More observations are needed.')
if np.any(~inside):
    baseline=np.median(f[~inside])
    for tag,mask in [('even',cycle%2==0),('odd',cycle%2!=0),('opposite phase',np.abs(phase)>period/2-duration/2)]:
        use=mask if tag=='opposite phase' else mask & inside
        if np.sum(use)>=3:
            print(tag,'median fractional depth:',float(baseline-np.median(f[use])),'points:',int(np.sum(use)))
        else: print(tag,'insufficient samples')
print('Inspect differing odd/even depths and any opposite-phase dip for a possible eclipsing binary. These diagnostic medians are unweighted.')
print('Alias checks (days):',period/2,period*2)

plt.figure();plt.plot(phase,f,'.',ms=2);plt.xlabel('Phase time (days)');plt.ylabel('Relative flux');plt.title('BLS candidate — not a confirmed planet')
result_rows=[{'period_days':float(x),'bls_power':float(y)} for x,y in zip(power.period,power.power)]
print('Inspect aliases, systematics and eclipsing binaries; no detection significance or planet confirmation is inferred.')`
    : `frequency,power=LombScargle(t,f,dy=err).autopower(samples_per_peak=5,maximum_frequency=min(20,10*len(t)/np.ptp(t)))
i=int(np.nanargmax(power));print('Strongest sampled period (days):',float(1/frequency[i]))
plt.figure();plt.plot(1/frequency,power);plt.xscale('log');plt.xlabel('Period (days)');plt.ylabel('Lomb–Scargle power')
result_rows=[{'time_days':float(x),'relative_flux':float(y)} for x,y in zip(t,f)]
print('No detrending, instrumental correction or false-alarm significance is inferred.')`
}
`;
  if (kind === 'spectrum') {
    const unit = JSON.stringify(p.unit);
    return `# Single-line analysis of an uploaded 1-D spectrum (CSV, JSON, XLSX or FITS table).
# Model: Gaussian line + linear continuum, least squares over a window. Not a full spectral fit.
import numpy as np
import matplotlib.pyplot as plt
from scipy.optimize import curve_fit
from scipy.signal import find_peaks, medfilt
from scipy.integrate import trapezoid
${LOADER_PY}cols = load_table(${file()})
unit = ${unit}
line_center = float(${p.line_center}); window = float(${p.window}); rest = float(${p.rest_wavelength})
wn = pick(cols, ('wavelength', 'wave', 'lambda', 'wl', 'lam'))
if wn is not None: lam = cols[wn]
elif 'loglam' in cols:
    lam = 10.0**cols['loglam']
    if unit != 'Angstrom': raise ValueError('loglam columns are log10(Angstrom); choose the Angstrom unit.')
    wn = 'loglam'
else: raise ValueError('Need a wavelength (or loglam) column. Columns found: ' + ', '.join(sorted(cols)))
fn = pick(cols, ('flux', 'flux_density', 'f_lambda', 'flam'))
if fn is None: raise ValueError('Need a flux column. Columns found: ' + ', '.join(sorted(cols)))
flux = cols[fn]
en = pick(cols, ('flux_err', 'error', 'err', 'sigma', 'e_flux', 'flux_error'))
if en is not None: err = cols[en]
elif 'ivar' in cols:
    with np.errstate(divide='ignore', invalid='ignore'): err = 1.0/np.sqrt(cols['ivar'])
    en = 'ivar'
else: err = None
print('Columns used: wavelength =', wn, '| flux =', fn, '| uncertainty =', en, '| wavelength unit =', unit)
valid = np.isfinite(lam) & np.isfinite(flux)
if err is not None: valid &= np.isfinite(err) & (err > 0)
print('Input rows:', len(lam), 'finite rows:', int(valid.sum()))
lam, flux = lam[valid], flux[valid]
if err is not None: err = err[valid]
if len(lam) < 50 or len(lam) > 200000: raise ValueError('Use 50 to 200,000 finite spectral samples.')
order = np.argsort(lam); lam, flux = lam[order], flux[order]
if err is not None: err = err[order]
if np.any(np.diff(lam) <= 0): raise ValueError('Wavelengths must be strictly increasing after sorting (duplicate wavelengths found).')
# Candidate features: running-median continuum, robust (MAD) noise, 5-sigma prominence. Not line identifications.
kernel = max(5, min(501, len(lam)//10) | 1)
continuum = medfilt(flux, kernel)
resid = flux - continuum
noise = 1.4826*np.median(np.abs(resid - np.median(resid)))
print('Robust noise (MAD, flux units):', float(noise))
candidates = []
if noise > 0:
    for sign, label in ((1, 'emission'), (-1, 'absorption')):
        idx, _ = find_peaks(sign*resid, prominence=5*noise)
        candidates += [(float(lam[i]), label, float(abs(resid[i])/noise)) for i in idx]
candidates.sort(key=lambda c: -c[2])
print('Candidate features (wavelength, type, |residual|/noise):', [(round(w, 4), k, round(s, 1)) for w, k, s in candidates[:10]])
sel = np.abs(lam - line_center) <= window
x, y = lam[sel], flux[sel]
dy = err[sel] if err is not None else None
if len(x) < 8: raise ValueError('Fewer than 8 samples inside the fit window; widen the window or check the line centre and unit.')
edge = np.abs(x - line_center) > 0.6*window
base = float(np.median(y[edge])) if edge.sum() >= 3 else float(np.median(y))
dev = y - base
k = int(np.argmax(np.abs(dev)))
amp0 = float(dev[k]); mu0 = float(x[k]); sig0 = window/5.0
def model(xx, amp, mu, sig, b, m): return amp*np.exp(-0.5*((xx-mu)/sig)**2) + b + m*(xx-line_center)
lo = [-np.inf, x.min(), (x.max()-x.min())/(10*len(x)), -np.inf, -np.inf]
hi = [np.inf, x.max(), window, np.inf, np.inf]
popt, pcov = curve_fit(model, x, y, p0=[amp0, mu0, sig0, base, 0.0], sigma=dy, absolute_sigma=dy is not None, bounds=(lo, hi), maxfev=20000)
perr = np.sqrt(np.diag(pcov))
if not np.all(np.isfinite(perr)): raise ValueError('The fit did not converge to finite uncertainties; adjust the window or line centre.')
amp, mu, sig, b, m = popt
fwhm = 2*np.sqrt(2*np.log(2))*abs(sig)
cont = b + m*(x - line_center)
fit = model(x, *popt)
dof = len(x) - 5
chi2r = float(np.sum(((y-fit)/dy)**2)/dof) if dy is not None and dof > 0 else None
print('Line type:', 'emission' if amp > 0 else 'absorption')
print(f'Centre: {mu:.5f} +/- {perr[1]:.5f} {unit}')
print(f'FWHM: {fwhm:.5f} {unit}  (velocity width {299792.458*fwhm/mu:.1f} km/s, includes instrumental broadening)')
print(f'Amplitude above continuum: {amp:.6g} (flux units)')
if np.all(cont > 0):
    ew = float(trapezoid(1.0 - y/cont, x)); print(f'Equivalent width (positive = absorption): {ew:.5f} {unit}')
else: print('Equivalent width not reported: fitted continuum is not positive.')
if chi2r is not None:
    print('Reduced chi-square (uses supplied uncertainties):', chi2r)
    if chi2r > 2: print('Warning: reduced chi-square > 2, so the quoted uncertainties are probably underestimated or the model is inadequate.')
else: print('No uncertainties supplied: centre error is scaled by the fit residual scatter; no chi-square reported.')
if rest > 0:
    print(f'Redshift z = centre/rest - 1 = {mu/rest - 1:.7f} +/- {perr[1]/rest:.7f}  (rest wavelength {rest} {unit}; no heliocentric or air/vacuum correction applied)')
print('Assumes one Gaussian line plus a linear continuum in the window; blends, instrumental profile and wavelength-system conversions are not modelled.')
plt.figure(); plt.plot(lam, flux, lw=0.6, color='0.5'); plt.plot(x, fit, color='C3'); plt.axvspan(line_center-window, line_center+window, alpha=.1)
plt.xlabel('Wavelength (' + unit + ')'); plt.ylabel('Flux (input units)'); plt.title('Spectrum and Gaussian line fit')
plt.figure(); plt.plot(x, y, '.', ms=3); plt.plot(x, fit, color='C3'); plt.plot(x, cont, '--', color='C2'); plt.xlabel('Wavelength (' + unit + ')'); plt.ylabel('Flux (input units)'); plt.title('Fit window')
result_rows = [{'wavelength': float(a), 'flux': float(c), 'flux_err': (float(e) if e is not None else None), 'model': float(d), 'continuum': float(g)} for a, c, e, d, g in zip(x, y, (dy if dy is not None else [None]*len(x)), fit, cont)]
`;
  }
  if (kind === 'hrdiagram')
    return `# Gaia DR3 colour–magnitude diagram. Positive precise parallaxes only; no extinction correction.
import numpy as np
import matplotlib.pyplot as plt
from astropy.table import Table
data=Table.read(${file(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}\.csv$/)},format='ascii.csv')
required={'parallax','parallax_over_error','phot_g_mean_mag','bp_rp'}
if not required.issubset(data.colnames):
    raise ValueError('Use a SpaceMind Gaia CSV with parallax, parallax_over_error, phot_g_mean_mag and bp_rp.')
p=np.asarray(data['parallax'],float);snr=np.asarray(data['parallax_over_error'],float)
g=np.asarray(data['phot_g_mean_mag'],float);colour=np.asarray(data['bp_rp'],float)
valid=np.isfinite(p)&np.isfinite(g)&np.isfinite(colour)&np.isfinite(snr)&(p>0)&(snr>10)
if 'ruwe' in data.colnames:
    ruwe=np.asarray(data['ruwe'],float);valid &= np.isfinite(ruwe)&(ruwe<1.4)
    print('Additional quality cut: finite RUWE < 1.4 (selection criterion, not a guarantee of reliability).')
else: print('RUWE unavailable; astrometric-fit quality cut not applied.')
print('Input stars:',len(p),'accepted:',int(valid.sum()))
sigma_parallax=5/np.log(10)/snr[valid]
p,g,colour=p[valid],g[valid],colour[valid]
if len(p)<2: raise ValueError('At least two quality-filtered stars are needed.')
absolute=g+5*np.log10(p)-10
assert np.all(np.isfinite(absolute))
plt.figure();plt.scatter(colour,absolute,s=8,alpha=.7);plt.gca().invert_yaxis();plt.xlabel('Gaia BP − RP (mag)');plt.ylabel('Absolute G (mag)');plt.title('Gaia colour–magnitude diagram (uncorrected extinction)')
result_rows=[{'bp_rp':float(c),'absolute_g':float(m),'parallax_mas':float(q),'absolute_g_parallax_error_mag':float(s)} for c,m,q,s in zip(colour,absolute,p,sigma_parallax)]
print('Reported magnitude errors propagate parallax only; exclude photometric error, zero-point and extinction systematics.');print('Quality-filtered stars:',len(p));print('Distances use inverse parallax; no parallax zero-point or extinction correction. This is a sampled colour–magnitude diagram, not a complete stellar population.')
`;
  if (kind === 'decay')
    return `# Illustrative circular Earth-orbit decay; constant ballistic coefficient and exponential density.
# Not suitable for operational re-entry prediction. Atmospheric activity can dominate uncertainty.
import numpy as np
import matplotlib.pyplot as plt
from scipy.integrate import solve_ivp
mu=3.986004418e14; R=6378137.; h0=${p.altitude}*1000
B=${p.ballistic} # mass/(Cd*A), kg/m^2
rho0=${p.density}; H=${p.scale}*1000
# Energy balance: da/dt = -rho*sqrt(mu*a)/B for a circular orbit.
def rate(t,a):
    rho=rho0*np.exp(np.clip((h0-(a[0]-R))/H,-50,50))
    return [-rho*np.sqrt(mu*max(a[0],R))/B]
def stop(t,a): return a[0]-R-120000
stop.terminal=True;stop.direction=-1
sol=solve_ivp(rate,[0,${p.days}*86400],[R+h0],events=stop,rtol=1e-8,atol=.01,max_step=3600,dense_output=True)
if not sol.success: raise ValueError(sol.message)
t=np.linspace(0,sol.t[-1],400);alt=(sol.sol(t)[0]-R)/1000
assert np.all(np.diff(alt)<=1e-5)
plt.figure();plt.plot(t/86400,alt);plt.xlabel('Elapsed days');plt.ylabel('Altitude (km)');plt.title('Simplified atmospheric-drag scenario')
result_rows=[{'days':float(x/86400),'altitude_km':float(y)} for x,y in zip(t,alt)]
print('Final model altitude (km):',float(alt[-1]));print('Stopped at 120 km boundary:',bool(len(sol.t_events[0])))
print('Assumes a circular orbit, stationary atmosphere and prescribed density. No solar activity, winds, lift, tumbling or third-body perturbations.')
`;
  throw Error('Unknown advanced recipe.');
}
