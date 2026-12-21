// km, seconds, radians. Fixed gravitational parameters; educational two-body model.
/**
 * Fixed central-body parameters for educational calculations, not live ephemerides.
 * @type {Object<string, {mu: number, radius: number, j2: number}>}
 * mu is in km^3/s^2, radius in km, and j2 is dimensionless.
 */
export const BODIES = Object.freeze({
  Earth: Object.freeze({
    mu: 398600.4418,
    radius: 6378.137,
    j2: 1.08262668e-3,
  }),
  Moon: Object.freeze({ mu: 4902.800066, radius: 1737.4, j2: 0 }),
  Mars: Object.freeze({ mu: 42828.375214, radius: 3396.19, j2: 0 }),
  Sun: Object.freeze({ mu: 132712440041.9394, radius: 695700, j2: 0 }),
});
/** Astronomical unit in kilometres. @type {number} */
export const AU = 149597870.7;

/**
 * Require a finite number within inclusive bounds, without coercing strings.
 * @param {number} v - Value to validate.
 * @param {number} min - Inclusive lower bound.
 * @param {number} max - Inclusive upper bound.
 * @param {string} label - Quantity name used in the error message.
 * @returns {number} The original value.
 * @throws {Error} If the value is nonnumeric, nonfinite or outside the bounds.
 */
export function finite(v, min, max, label) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max)
    throw new Error(`${label} must be between ${min} and ${max}.`);
  return v;
}
function centralBody(name) {
  if (!Object.hasOwn(BODIES, name))
    throw new Error('Choose a supported central body.');
  return BODIES[name];
}

/**
 * Two-body orbital period from Kepler's third law: T = 2π √(a³/μ).
 * Semi-major axis and μ must already use consistent length units (km here).
 * @param {number} semiMajorAxisKm - Orbit semi-major axis from the central body centre (km).
 * @param {number} muKm3s2 - Gravitational parameter μ in km³/s².
 * @returns {number} Sidereal period in seconds.
 * @throws {Error} If inputs are nonfinite or non-positive.
 */
export function orbitalPeriodSeconds(semiMajorAxisKm, muKm3s2) {
  finite(semiMajorAxisKm, 1e-6, 1e12, 'Semi-major axis (km)');
  finite(muKm3s2, 1e-6, 1e15, 'Gravitational parameter');
  return 2 * Math.PI * Math.sqrt(semiMajorAxisKm ** 3 / muKm3s2);
}

/**
 * Circular-orbit period above a named central body.
 * @param {number} altitudeKm - Altitude above the body surface in km.
 * @param {string} [bodyName='Earth'] - Key in BODIES.
 * @returns {{radiusKm: number, periodSeconds: number, periodMinutes: number, mu: number, bodyRadiusKm: number}}
 */
export function circularPeriodFromAltitude(altitudeKm, bodyName = 'Earth') {
  const body = centralBody(bodyName);
  const h = finite(altitudeKm, 1, 1e10, 'Altitude (km)');
  const radiusKm = body.radius + h;
  const periodSeconds = orbitalPeriodSeconds(radiusKm, body.mu);
  return {
    bodyRadiusKm: body.radius,
    radiusKm,
    mu: body.mu,
    periodSeconds,
    periodMinutes: periodSeconds / 60,
  };
}

/**
 * Circular-orbit speed at altitude above a named central body.
 * @param {number} altitudeKm - Altitude above the body surface in km.
 * @param {string} bodyName - Key in BODIES.
 * @returns {{radiusKm: number, speedKmS: number, mu: number, bodyRadiusKm: number}}
 */
export function circularVelocityFromAltitude(altitudeKm, bodyName) {
  const body = centralBody(bodyName);
  const h = finite(altitudeKm, 1, 1e10, 'Altitude (km)');
  const radiusKm = body.radius + h;
  return {
    radiusKm,
    speedKmS: Math.sqrt(body.mu / radiusKm),
    mu: body.mu,
    bodyRadiusKm: body.radius,
  };
}

/**
 * Newtonian escape speed at or above a named spherical body's surface.
 * @param {number} altitudeKm - Altitude above the body surface in km.
 * @param {string} bodyName - Key in BODIES.
 * @returns {{radiusKm: number, speedKmS: number, mu: number, bodyRadiusKm: number}}
 */
export function escapeVelocityFromAltitude(altitudeKm, bodyName) {
  const body = centralBody(bodyName);
  const h = finite(altitudeKm, 0, 1e10, 'Altitude (km)');
  const radiusKm = body.radius + h;
  return {
    radiusKm,
    speedKmS: Math.sqrt((2 * body.mu) / radiusKm),
    mu: body.mu,
    bodyRadiusKm: body.radius,
  };
}

/**
 * Derive elliptic two-body elements plus an approximate secular J2 node rate.
 * Altitudes are above the selected body's fixed radius; inclination input is degrees.
 * @param {{body: string, periapsis: number, apoapsis: number, inclination: number}} p
 * @returns {{mu: number, radius: number, j2: number, rp: number, ra: number,
 *   a: number, e: number, inclination: number, n: number, period: number,
 *   raanRate: number, vp: number, va: number}}
 */
export function elements(p) {
  const body = centralBody(p.body);
  const rp =
      body.radius + finite(p.periapsis, 1, 1e10, 'Periapsis altitude (km)'),
    ra = body.radius + finite(p.apoapsis, 1, 1e10, 'Apoapsis altitude (km)');
  if (ra < rp) throw new Error('Apoapsis must be at least periapsis.');
  const inclination =
      (finite(p.inclination, 0, 180, 'Inclination') * Math.PI) / 180,
    a = (rp + ra) / 2,
    e = (ra - rp) / (ra + rp),
    period = orbitalPeriodSeconds(a, body.mu),
    n = (2 * Math.PI) / period;
  const raanRate =
    -1.5 *
    body.j2 *
    n *
    (body.radius / (a * (1 - e * e))) ** 2 *
    Math.cos(inclination);
  return {
    ...body,
    rp,
    ra,
    a,
    e,
    inclination,
    n,
    period,
    raanRate,
    vp: Math.sqrt(body.mu * (2 / rp - 1 / a)),
    va: Math.sqrt(body.mu * (2 / ra - 1 / a)),
  };
}

/**
 * Compute an ideal coplanar transfer between circular orbits, without perturbations.
 * @param {number} mu - Central gravitational parameter in km^3/s^2.
 * @param {number} r1 - Initial radius from the body's centre in km.
 * @param {number} r2 - Final radius from the body's centre in km.
 * @returns {{dv1: number, dv2: number, total: number, seconds: number}}
 */
export function hohmann(mu, r1, r2) {
  finite(mu, 1, 1e15, 'Gravitational parameter');
  finite(r1, 1, 1e12, 'Initial radius');
  finite(r2, 1, 1e12, 'Final radius');
  const a = (r1 + r2) / 2,
    dv1 = Math.sqrt(mu * (2 / r1 - 1 / a)) - Math.sqrt(mu / r1),
    dv2 = Math.sqrt(mu / r2) - Math.sqrt(mu * (2 / r2 - 1 / a));
  return {
    dv1,
    dv2,
    total: Math.abs(dv1) + Math.abs(dv2),
    seconds: Math.PI * Math.sqrt(a ** 3 / mu),
  };
}

const SCIENTIFIC_UNITS = {
  m: { dimension: 'length', toSI: 1 },
  km: { dimension: 'length', toSI: 1e3 },
  AU: { dimension: 'length', toSI: AU * 1e3 },
  R_Earth: { dimension: 'length', toSI: BODIES.Earth.radius * 1e3 },
  R_Moon: { dimension: 'length', toSI: BODIES.Moon.radius * 1e3 },
  R_Mars: { dimension: 'length', toSI: BODIES.Mars.radius * 1e3 },
  R_Sun: { dimension: 'length', toSI: BODIES.Sun.radius * 1e3 },
  'm/s': { dimension: 'speed', toSI: 1 },
  'km/s': { dimension: 'speed', toSI: 1e3 },
  s: { dimension: 'time', toSI: 1 },
  min: { dimension: 'time', toSI: 60 },
  h: { dimension: 'time', toSI: 3600 },
  day: { dimension: 'time', toSI: 86400 },
  yr: { dimension: 'time', toSI: 31557600 },
  rad: { dimension: 'angle', toSI: 1 },
  deg: { dimension: 'angle', toSI: Math.PI / 180 },
  kg: { dimension: 'mass', toSI: 1 },
  g: { dimension: 'mass', toSI: 1e-3 },
  t: { dimension: 'mass', toSI: 1e3 },
};

/**
 * Convert among the explicitly supported scientific units.
 * @param {number} value - Finite input value.
 * @param {string} from - Supported source unit.
 * @param {string} to - Supported target unit of the same dimension.
 * @returns {number}
 */
export function convertScientificUnits(value, from, to) {
  finite(value, -1e15, 1e15, 'Value');
  const source = Object.hasOwn(SCIENTIFIC_UNITS, from)
      ? SCIENTIFIC_UNITS[from]
      : undefined,
    target = Object.hasOwn(SCIENTIFIC_UNITS, to)
      ? SCIENTIFIC_UNITS[to]
      : undefined;
  if (!source || !target) throw new Error('Choose supported scientific units.');
  if (source.dimension !== target.dimension)
    throw new Error('Convert between units of the same physical quantity.');
  const converted = (value * source.toSI) / target.toSI;
  if (!Number.isFinite(converted))
    throw new Error('Converted value is outside the supported range.');
  return converted;
}
