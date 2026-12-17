// This schema is shared with the browser. Tool data is never executable JavaScript.
const number = (p, k, min, max) => {
  const v = p[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
    throw Error(`Invalid ${k}.`);
  return v;
};
const string = (p, k, max = 160) => {
  if (typeof p[k] !== 'string' || !p[k].trim() || p[k].length > max)
    throw Error(`Invalid ${k}.`);
  return p[k].trim();
};
export const TOOL_ORIGIN = 'spacemind-tool-v1';
export function validateTool(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    !value.params ||
    typeof value.params !== 'object'
  )
    throw Error('Invalid science tool.');
  const { kind, params: p } = value;
  let params = {};
  if (['orbit', 'hohmann'].includes(kind)) {
    if (!['Earth', 'Moon', 'Mars', 'Sun'].includes(p.body))
      throw Error('Unknown central body.');
    params.body = p.body;
    if (kind === 'orbit') {
      params.periapsis = number(p, 'periapsis', 1, 1e10);
      params.apoapsis = number(p, 'apoapsis', params.periapsis, 1e10);
      params.inclination = number(p, 'inclination', 0, 180);
    } else {
      params.start = number(p, 'start', 1, 1e10);
      params.end = number(p, 'end', 1, 1e10);
    }
  } else if (kind === 'rocket') {
    params = {
      isp: number(p, 'isp', 1, 100000),
      wet: number(p, 'wet', 1, 1e12),
      dry: number(p, 'dry', 1, 1e12),
    };
    if (params.dry > params.wet) throw Error('Dry mass exceeds wet mass.');
  } else if (kind === 'horizons' || kind === 'spice') {
    for (const key of ['target', 'observer']) {
      const s = string(p, key, 16);
      if (!/^-?\d{1,9}$/.test(s)) throw Error('Use a numeric NAIF ID.');
      params[key] = s;
    }
    params.epoch = string(p, 'epoch', 30);
    if (
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(params.epoch) ||
      !Number.isFinite(Date.parse(params.epoch))
    )
      throw Error('Use an ISO UTC epoch.');
  } else if (['gaia', 'esa', 'simbad', 'vizier'].includes(kind)) {
    params = {
      ra: number(p, 'ra', 0, 360),
      dec: number(p, 'dec', -90, 90),
      radius: number(p, 'radius', 0.001, 1),
    };
  } else if (kind === 'exoplanets') {
    params.query = string(p, 'query', 80);
  } else if (kind === 'mast') {
    params = {
      ra: number(p, 'ra', 0, 360),
      dec: number(p, 'dec', -90, 90),
      radius: number(p, 'radius', 0.001, 1),
    };
  } else if (kind === 'mast-products') {
    params.obsid = string(p, 'obsid', 30);
    if (!/^\d+$/.test(params.obsid)) throw Error('Invalid observation ID.');
  } else if (kind === 'pds') {
    params.query = string(p, 'query', 120);
  } else if (kind === 'asteroids') {
    params.start_date = string(p, 'start_date', 10);
    params.end_date = string(p, 'end_date', 10);
    const datePattern = /^\d{4}-\d{2}-\d{2}$/;
    const start = Date.parse(params.start_date + 'T00:00:00Z');
    const end = Date.parse(params.end_date + 'T00:00:00Z');
    if (!datePattern.test(params.start_date) || !datePattern.test(params.end_date) ||
        !Number.isFinite(start) || !Number.isFinite(end) ||
        new Date(start).toISOString().slice(0,10) !== params.start_date ||
        new Date(end).toISOString().slice(0,10) !== params.end_date ||
        end < start || end - start > 6 * 86400000)
      throw Error('Choose a valid UTC date range of up to seven calendar days.');
  } else if (kind === 'weather' || kind === 'space-weather' || kind === 'launches') {
    params = {};
  } else if (kind === 'lagrange') {
    if (!['Sun–Earth', 'Earth–Moon'].includes(p.system))
      throw Error('Unknown system.');
    params.system = p.system;
  } else if (kind === 'budget') {
    const burns = string(p, 'burns', 500);
    const values = burns.split(',').map((x) => Number(x.trim()));
    if (
      values.length > 30 ||
      values.some((v) => !Number.isFinite(v) || v < 0 || v > 1e6) ||
      burns.split(',').some((x) => !x.trim())
    )
      throw Error('Enter comma-separated nonnegative burns in m/s.');
    params = {
      burns,
      margin: number(p, 'margin', 0, 100),
      isp: number(p, 'isp', 1, 100000),
      wet: number(p, 'wet', 1, 1e12),
      dry: number(p, 'dry', 1, 1e12),
    };
    if (params.dry > params.wet) throw Error('Dry mass exceeds wet mass.');
  } else if (['lightcurve', 'transit', 'spectrum', 'hrdiagram'].includes(kind)) {
    params.filename = string(p, 'filename', 110);
    // Gaia HR diagrams read a SpaceMind CSV; the other tools accept CSV, JSON, XLSX and FITS tables.
    const pattern =
      kind === 'hrdiagram'
        ? /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}\.csv$/i
        : /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,100}\.(csv|json|xlsx|fits?)$/i;
    if (!pattern.test(params.filename))
      throw Error(
        kind === 'hrdiagram'
          ? 'Use a simple CSV filename.'
          : 'Use a simple CSV, JSON, XLSX or FITS filename.',
      );
    if (kind === 'transit') {
      params.minimum = number(p, 'minimum', 0.01, 1000);
      params.maximum = number(p, 'maximum', params.minimum + 0.001, 10000);
      params.duration = number(p, 'duration', 0.001, params.minimum * 0.5);
    }
    if (kind === 'spectrum') {
      if (!['Angstrom', 'nm', 'micron'].includes(p.unit))
        throw Error('Invalid unit.');
      params.unit = p.unit;
      params.line_center = number(p, 'line_center', 1e-3, 1e7);
      params.window = number(p, 'window', 1e-6, params.line_center);
      params.rest_wavelength = number(p, 'rest_wavelength', 0, 1e7);
    }
  } else if (kind === 'decay') {
    params = {
      altitude: number(p, 'altitude', 121, 1500),
      days: number(p, 'days', 0.1, 365),
      ballistic: number(p, 'ballistic', 1, 10000),
      density: number(p, 'density', 1e-16, 1e-7),
      scale: number(p, 'scale', 5, 200),
    };
  } else if (kind === 'python') {
    params.code = string(p, 'code', 16000);
  } else throw Error('Unsupported science tool.');
  return { kind, params };
}
export const scienceInstructions = `For requests to calculate, simulate, visualize, query ephemerides, browse mission data or inspect space weather/launch schedules, use mode="science" and tool={kind,params} with exactly one supported schema below. Include answer: a short introduction that STATES assumptions and units; never claim a calculation ran or invent its output. Missing inputs: use mode="chat" and ask one specific clarification. Never substitute an orbit illustration for a requested numerical calculation.
Supported tools:
budget: {burns:"comma separated m/s values",margin:number,isp:number,wet:number,dry:number}. Margin percent; Isp seconds; masses kg.
lightcurve: {filename:"uploaded.csv"}. Uploaded CSV, JSON, XLSX or FITS table with time in days and flux.
transit: {filename:"uploaded.csv",minimum:number,maximum:number,duration:number}. Same file formats. Trial periods and duration in days.
spectrum: {filename:"spectrum.csv",unit:"Angstrom"|"nm"|"micron",line_center:number,window:number,rest_wavelength:number}. Uploaded CSV, JSON, XLSX or FITS table with wavelength and flux. Fits one Gaussian line plus linear continuum within ±window of line_center (same unit as the wavelengths); rest_wavelength 0 skips the redshift. Ask for the line centre rather than guessing.
hrdiagram: {filename:"spacemind-gaia.csv"}. Gaia CSV from the archive tool, uploaded into Python.
decay: {altitude:number,days:number,ballistic:number,density:number,scale:number}. Earth altitude km, mass/(Cd*A) kg/m², density kg/m³ at initial altitude, exponential scale height km. Illustrative only; require user assumptions.
gaia, esa, simbad, vizier: {ra:number,dec:number,radius:number}. Cone coordinates in ICRS degrees; radius .001–1 degrees. ESA uses XMM-Newton archive; VizieR uses Gaia DR3 catalogue.
exoplanets: {query:"planet or host name"}. NASA Exoplanet Archive.
orbit: {body:"Earth"|"Moon"|"Mars"|"Sun",periapsis:number,apoapsis:number,inclination:number}. Altitudes in km above body surface, inclination in degrees. For a generic visualization only, you may explicitly propose a 400 km circular Earth orbit at 51.6 degrees as an editable example.
hohmann: {body,start:number,end:number}. Circular orbit ALTITUDES in km above the named central body's surface, coplanar impulsive transfer; requires both altitudes. For interplanetary orbit radii subtract Sun radius 695700 km. Never imply this includes planet escape/capture.
rocket: {isp:number,wet:number,dry:number}. Isp seconds, masses kg. Requires all three.
spice or horizons: {target:"numeric NAIF ID",observer:"numeric NAIF ID",epoch:"YYYY-MM-DDTHH:mm:ssZ"}. SPICE requires user-uploaded kernels. Horizons fetches state vectors in equatorial J2000, geometric, km/s and km. Planet centers: Earth 399, Moon 301, Mars 499, Sun 10. Must clarify target, observer and epoch if not clear. Use date context for "now".
mast: {ra:number,dec:number,radius:number}. ICRS degrees; cone radius .001–1 deg. Requires sky coordinates; do not invent target coordinates.
pds: {query:"short dataset or target keywords"}.
asteroids: {start_date:"YYYY-MM-DD",end_date:"YYYY-MM-DD"}. NASA NeoWs asteroid close approaches; maximum seven calendar days. Do not call NASA hazardous classification an impact prediction.\nweather or space-weather: {}. Fetch current NOAA GOES solar flares, solar-wind plasma, planetary Kp, solar-wind magnetic field (including GSM Bz), alerts and NASA DONKI CME records. Use only retrieved measurements for live claims; state observation timestamps/freshness, units and missing feeds. Kp is a 0–9 geomagnetic index (G1 begins at Kp 5); solar flare C/M/X class is not a geomagnetic storm category. Distinguish observations from forecasts and AI interpretation; never infer Earth impact from a flare alone.
launches: {}. Upcoming launch schedules; dates may change.
lagrange: {system:"Sun–Earth"|"Earth–Moon"}. Circular restricted three-body illustration.
python: {code:"Python script"}. Use for custom calculations unsupported above, only if requested. Available imports numpy, scipy, astropy, matplotlib, spiceypy; skyfield may need optional installation. No poliastro. Scripts run only after the user reviews and clicks Run. Avoid networking, shell/subprocess, package installs or filesystem writes outside /work. Include units, assumptions and numerical checks. No pretense that code has already run.`;
// Explicit date-bound catalogue requests do not need a model to invent inputs.
export function explicitAsteroidRequest(question) {
  if (!/\b(?:fetch|show|list|query|retrieve)\b/i.test(question) ||
      !/(?:\bneows\b|\basteroids?\b.*\bapproach(?:es)?\b)/i.test(question) ||
      /\b(?:not|never|without|don't)\b/i.test(question.split(/[.;]/)[0]) ||
      /^\s*(?:how|why|what)\b/i.test(question)) return null;
  const dates = question.match(/\b\d{4}-\d{2}-\d{2}\b/g) || [];
  if (dates.length < 1 || dates.length > 2) return null;
  return { kind: 'asteroids', params: { start_date: dates[0], end_date: dates[1] || dates[0] } };
}
export function toolResult(route) {
  const tool = validateTool(route.tool);
  return {
    answer:
      typeof route.answer === 'string'
        ? route.answer.slice(0, 2000)
        : 'Open the research tool below.',
    citations: [
      {
        origin: TOOL_ORIGIN,
        source_file: 'Research tool',
        snippet: JSON.stringify(tool),
        url: null,
      },
    ],
    follow_up_questions: [],
    confident: true,
    used_web: false,
    warnings: [],
  };
}
