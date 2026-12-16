// km, seconds, radians. Fixed gravitational parameters; educational two-body model.
/**
 * Fixed central-body parameters for educational calculations, not live ephemerides.
 * @type {Object<string, {mu: number, radius: number, j2: number}>}
 * mu is in km^3/s^2, radius in km, and j2 is dimensionless.
 */
export const BODIES = {
  Earth: { mu: 398600.4418, radius: 6378.137, j2: 1.08262668e-3 },
  Moon: { mu: 4902.800066, radius: 1737.4, j2: 0 },
  Mars: { mu: 42828.375214, radius: 3396.19, j2: 0 },
  Sun: { mu: 132712440041.9394, radius: 695700, j2: 0 },
};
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
  // Explicit T = 2π √(a³/μ) — do not invert mean motion in a separate step.
  return 2 * Math.PI * Math.sqrt((semiMajorAxisKm ** 3) / muKm3s2);
}

/**
 * Circular-orbit period above a named central body.
 * Converts altitude to orbital radius: r = R_body + h, then T = 2π √(r³/μ).
 * @param {number} altitudeKm - Altitude above the body surface in km (not geocentric radius).
 * @param {string} [bodyName='Earth'] - Key in BODIES.
 * @returns {{radiusKm: number, periodSeconds: number, periodMinutes: number, mu: number, bodyRadiusKm: number}}
 * @throws {Error} For unknown bodies or invalid altitude.
 */
export function circularPeriodFromAltitude(altitudeKm, bodyName = 'Earth') {
  const body = BODIES[bodyName];
  if (!body) throw new Error('Choose a supported central body.');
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
 * Derive elliptic two-body elements plus an approximate secular J2 node rate.
 * Altitudes are above the selected body's fixed radius; inclination input is degrees.
 * Period uses T = 2π √(a³/μ) with a = (r_p + r_a)/2 and r = R_body + altitude.
 * @param {{body: string, periapsis: number, apoapsis: number, inclination: number}} p
 *   Central body, periapsis/apoapsis altitudes in km, and inclination in degrees.
 * @returns {{mu: number, radius: number, j2: number, rp: number, ra: number,
 *   a: number, e: number, inclination: number, n: number, period: number,
 *   raanRate: number, vp: number, va: number}} Distances in km, speeds in km/s,
 *   period in seconds, angles in radians and angular rates in rad/s.
 * @throws {Error} For unsupported bodies, invalid inputs or apoapsis below periapsis.
 */
export function elements(p) {
  const body = BODIES[p.body];
  if (!body) throw new Error('Choose a supported central body.');
  // Altitude → geocentric radius. Never treat altitude as a radius by itself.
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
