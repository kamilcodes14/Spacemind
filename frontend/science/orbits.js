import {
  AU,
  BODIES,
  circularPeriodFromAltitude,
  circularVelocityFromAltitude,
  convertScientificUnits,
  elements,
  escapeVelocityFromAltitude,
  finite,
  hohmann,
  orbitalPeriodSeconds,
} from '../../supabase/functions/_shared/orbital-calculations.js';
export {
  AU,
  BODIES,
  circularPeriodFromAltitude,
  circularVelocityFromAltitude,
  convertScientificUnits,
  elements,
  escapeVelocityFromAltitude,
  finite,
  hohmann,
  orbitalPeriodSeconds,
};
/**
 * Solve elliptic Kepler's equation with at most 80 Newton steps and rotate the point.
 * Argument of periapsis is fixed at zero; inputs/convergence are not checked here.
 * @param {{a: number, e: number, inclination: number}} el - km, eccentricity, radians.
 * @param {number} meanAnomaly - Mean anomaly in radians.
 * @param {number} [raan=0] - Ascending-node longitude in radians.
 * @returns {number[]} Three Cartesian coordinates in km in the model reference frame.
 */
export function position(el, meanAnomaly, raan = 0) {
  const M = ((meanAnomaly % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  let E = el.e > 0.8 ? Math.PI : M;
  for (let j = 0; j < 80; j++) {
    const d = (E - el.e * Math.sin(E) - M) / (1 - el.e * Math.cos(E));
    E -= d;
    if (Math.abs(d) < 1e-12) break;
  }
  const x = el.a * (Math.cos(E) - el.e),
    y = el.a * Math.sqrt(1 - el.e ** 2) * Math.sin(E),
    c = Math.cos(raan),
    s = Math.sin(raan),
    ci = Math.cos(el.inclination);
  return [c * x - s * y * ci, s * x + c * y * ci, y * Math.sin(el.inclination)];
}
/**
 * Apply an impulsive burn at periapsis in the local radial/prograde frame.
 * @param {ReturnType<typeof elements>} el - Original orbital elements.
 * @param {number} radial - Radial delta-v component in km/s.
 * @param {number} prograde - Prograde delta-v component in km/s.
 * @returns {{deltaV: number, periapsis: number, apoapsis: number|null}}
 */
export function impulse(el, radial, prograde) {
  finite(radial, -100, 100, 'Radial delta-v');
  finite(prograde, -100, 100, 'Prograde delta-v');
  const vt = el.vp + prograde,
    energy = (vt * vt + radial * radial) / 2 - el.mu / el.rp,
    h = el.rp * vt;
  const e = Math.sqrt(Math.max(0, 1 + (2 * energy * h * h) / el.mu ** 2)),
    rp = (h * h) / el.mu / (1 + e);
  return {
    deltaV: Math.hypot(radial, prograde),
    periapsis: rp - el.radius,
    apoapsis: energy < 0 ? -el.mu / energy - rp - el.radius : null,
  };
}
/** Greenwich mean sidereal time in radians for a Date. */
export function gmst(date) {
  const jd =
    date.getTime() / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;
  let theta =
    280.46061837 +
    360.98564736629 * (jd - 2451545) +
    0.000387933 * T * T -
    (T * T * T) / 38710000;
  theta = ((theta % 360) + 360) % 360;
  return (theta * Math.PI) / 180;
}
/** Project a model-frame position to longitude/latitude given GMST. */
export function groundPoint(pos, theta) {
  const [x, y, z] = pos;
  const lon = Math.atan2(y, x) - theta;
  const lat = Math.atan2(z, Math.hypot(x, y));
  return {
    lon: ((((lon * 180) / Math.PI + 180) % 360) - 180),
    lat: (lat * 180) / Math.PI,
  };
}
/**
 * Collinear and triangular Lagrange points for a circular restricted three-body problem.
 * @param {number} mu - Secondary mass / total mass, from 1e-10 through 0.5.
 * @returns {number[][]} Five [x, y] points in rotating-frame units of separation.
 */
export function lagrange(mu) {
  finite(mu, 1e-10, 0.5, 'Mass ratio');
  const f = (x) =>
    x -
    ((1 - mu) * (x + mu)) / Math.abs(x + mu) ** 3 -
    (mu * (x - 1 + mu)) / Math.abs(x - 1 + mu) ** 3;
  const root = (lo, hi) => {
    let a = lo,
      b = hi;
    for (let i = 0; i < 80; i++) {
      const m = (a + b) / 2;
      if (f(a) * f(m) <= 0) b = m;
      else a = m;
    }
    return (a + b) / 2;
  };
  return [
    [root(-mu + 1e-8, 1 - mu - 1e-8), 0],
    [root(1 - mu + 1e-8, 3), 0],
    [root(-3, -mu - 1e-8), 0],
    [0.5 - mu, Math.sqrt(3) / 2],
    [0.5 - mu, -Math.sqrt(3) / 2],
  ];
}
/**
 * Sample the post-impulse trajectory in the original periapsis frame.
 * @param {ReturnType<typeof elements>} el - Original orbital elements.
 * @param {number} radial - Radial delta-v (km/s).
 * @param {number} prograde - Prograde delta-v (km/s).
 * @param {number} [samples=256] - Number of samples along the path.
 * @returns {number[][]} Cartesian points in km.
 */
export function impulsePath(el, radial, prograde, samples = 256) {
  finite(radial, -100, 100, 'Radial delta-v');
  finite(prograde, -100, 100, 'Prograde delta-v');
  const vt = el.vp + prograde,
    h = el.rp * vt,
    p = (h * h) / el.mu;
  if (p < 1e-10) return []; // Degenerate radial trajectory.
  const ex = (el.rp * vt * vt) / el.mu - 1,
    ey = (-el.rp * radial * vt) / el.mu,
    e = Math.hypot(ex, ey),
    arg = Math.atan2(ey, ex);
  const limit = e < 1 ? Math.PI : Math.acos(-1 / e) * 0.98,
    points = [];
  for (let k = 0; k <= samples; k++) {
    const f = -limit + (2 * limit * k) / samples,
      r = p / (1 + e * Math.cos(f)),
      theta = f + arg;
    points.push([
      r * Math.cos(theta),
      r * Math.sin(theta) * Math.cos(el.inclination),
      r * Math.sin(theta) * Math.sin(el.inclination),
    ]);
  }
  return points;
}
