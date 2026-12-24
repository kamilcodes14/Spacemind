// Chat-to-calculator routing. Fully stated requests are read directly from the
// user's words; model-generated payloads are normalized and checked against them.
import { BODIES } from './orbital-calculations.js';

const ORBIT_KINDS = ['orbital_period', 'orbital_velocity', 'escape_velocity'];
const CHECKED_KINDS = [...ORBIT_KINDS, 'hohmann', 'unit_conversion'];
const NUMBER = String.raw`-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?`;
const UNIT = String.raw`R_(?:Earth|Moon|Mars|Sun)|km\/s|m\/s|km|kg|AU|au|min|day|yr|rad|deg|m|s|h|g|t`;
const toNumber = (text) => Number(text.replace(/,/g, ''));
const numbersIn = (text) =>
  (text.match(new RegExp(NUMBER, 'gi')) || []).map(toNumber);
const bodiesIn = (text) =>
  Object.keys(BODIES).filter((b) => new RegExp(`\\b${b}\\b`, 'i').test(text));
const ALTITUDE = /\b(?:altitudes?|above)\b/i;
const RADIUS = /\b(?:radius|radii|geocentric|cent(?:re|er))\b/i;
// Named orbits with a standard altitude, which the user has effectively stated.
const GEO = /\b(?:GEO|geostationary|geosynchronous)\b/i;
const NAMED_ORBIT = /\b(?:LEO|MEO|GTO|GEO|geostationary|geosynchronous)\b/i;
const GEO_ALTITUDE_KM = 35786;
const SURFACE = /\b(?:from|at)\b.{0,20}\bsurface\b|\bsurface of\b/i;

function kindsIn(question) {
  return [
    ['orbital_period', /\borbital period\b|\bperiod of\b.{0,60}\borbit\b/i],
    ['orbital_velocity', /\borbital (?:velocity|speed)\b/i],
    ['escape_velocity', /\bescape (?:velocity|speed)\b/i],
    ['hohmann', /\bhohmann\b/i],
    ['unit_conversion', /\bconvert\b|\bunit conversion\b/i],
  ]
    .filter(([, pattern]) => pattern.test(question))
    .map(([kind]) => kind);
}

export const CLARIFY = {
  body: 'Which central body should I use: Earth, Moon, Mars or Sun?',
  location:
    'What is the altitude above the surface, or the radius from the centre, in km?',
  which:
    'Is that distance the altitude above the surface or the radius from the centre?',
  hohmann:
    'What are the central body and the initial and final circular-orbit altitudes in km?',
  conversion:
    'What value, source unit and target unit should I convert (for example, 5 AU to km)?',
  other:
    'Which single calculation do you want, and what are its input values with units?',
};

const clarificationFor = (kind) =>
  kind === 'hohmann'
    ? CLARIFY.hohmann
    : kind === 'unit_conversion'
      ? CLARIFY.conversion
      : ORBIT_KINDS.includes(kind)
        ? CLARIFY.location
        : CLARIFY.other;

/** One user-facing question for a request that could not be calculated. */
export function clarification(question, tool) {
  const kinds = kindsIn(question);
  const kind = tool?.kind || (kinds.length === 1 ? kinds[0] : undefined);
  const body = tool?.params?.body;
  if (body !== undefined && !BODIES[body])
    return 'I can calculate this for Earth, the Moon, Mars or the Sun. Which of those should I use?';
  if (kind === 'unit_conversion' && tool?.params?.from && tool.params.to)
    return 'I can only convert between supported units of the same physical quantity. Which source and target units do you mean?';
  if (
    ORBIT_KINDS.includes(kind) &&
    tool?.params?.altitude !== undefined &&
    tool.params.radius !== undefined
  )
    return CLARIFY.which;
  if (
    ORBIT_KINDS.includes(kind) &&
    BODIES[body] &&
    tool.params.radius < BODIES[body].radius
  )
    return `That radius is inside ${body} (its radius is ${BODIES[body].radius} km). What radius from the centre, or altitude above the surface, do you mean?`;
  if (ORBIT_KINDS.includes(kind) && !bodiesIn(question).length)
    return CLARIFY.body;
  return clarificationFor(kind);
}

/**
 * Read a single, fully stated calculation from the question.
 * @returns {{tool: Object}|{ask: string}|null} null leaves the request to the model.
 */
export function parseCalculationRequest(question) {
  const kinds = kindsIn(question);
  if (kinds.length !== 1) return null;
  const [kind] = kinds;
  if (
    /\b(?:not|never|without|don[’']?t|compare|versus|elliptic\w*|apoapsis|periapsis|eccentric\w*)\b/i.test(
      question,
    )
  )
    return null;
  const command = /\b(?:calculate|compute|determine|find|convert)\b/i.test(
    question,
  );
  if (!command && !/\bwhat(?:\s+is|['’]s)\b/i.test(question)) return null;
  if (NAMED_ORBIT.test(question)) return null;
  const numbers = numbersIn(question);

  if (kind === 'unit_conversion') {
    const full = question.match(
      new RegExp(
        `\\b[Cc]onvert\\s+(${NUMBER})\\s*(${UNIT})\\s+(?:to|into|in)\\s+(${UNIT})(?![\\w/^])`,
      ),
    );
    if (full && numbers.length === 1) {
      const unit = (u) => (u === 'au' ? 'AU' : u);
      return {
        tool: {
          kind,
          params: {
            value: toNumber(full[1]),
            from: unit(full[2]),
            to: unit(full[3]),
          },
        },
      };
    }
    const partial = new RegExp(
      `\\b[Cc]onvert\\s+${NUMBER}\\s*(?:${UNIT})\\s*[.?!]?\\s*$`,
    ).test(question);
    return partial ? { ask: CLARIFY.conversion } : null;
  }

  const distances = [
    ...question.matchAll(
      new RegExp(`(${NUMBER})\\s*(?:km|kilomet(?:re|er)s?)\\b(?![/^])`, 'gi'),
    ),
  ];
  // Other units or extra numbers need interpretation: never guess here.
  if (distances.length !== numbers.length) return null;
  const bodies = bodiesIn(question);
  if (bodies.length > 1) return null;

  if (kind === 'hohmann') {
    if (!bodies.length || distances.length < 2)
      return command ? { ask: CLARIFY.hohmann } : null;
    const [first, second] = distances;
    const between = question.slice(first.index + first[0].length, second.index);
    if (
      distances.length !== 2 ||
      !ALTITUDE.test(question) ||
      RADIUS.test(question) ||
      !/\bto\b/i.test(between)
    )
      return null;
    return {
      tool: {
        kind,
        params: {
          body: bodies[0],
          start: toNumber(first[1]),
          end: toNumber(second[1]),
        },
      },
    };
  }

  if (distances.length > 1) return null;
  if (
    /\b(?:jupiter|saturn|venus|mercury|uranus|neptune|pluto)\b/i.test(question)
  )
    return null;
  if (!bodies.length) return command ? { ask: CLARIFY.body } : null;
  const body = bodies[0];
  if (!distances.length) {
    if (numbers.length) return null;
    if (
      kind === 'escape_velocity' &&
      SURFACE.test(question) &&
      !ALTITUDE.test(question)
    )
      return { tool: { kind, params: { body, altitude: 0 } } };
    return command ? { ask: CLARIFY.location } : null;
  }
  const altitude = ALTITUDE.test(question),
    radius = RADIUS.test(question);
  const distance = toNumber(distances[0][1]);
  // A distance smaller than the body itself can only be an altitude.
  const low = !altitude && !radius && distance < BODIES[body].radius;
  if (altitude === radius && !low) return { ask: CLARIFY.which };
  return {
    tool: {
      kind,
      params: { body, [radius ? 'radius' : 'altitude']: distance },
    },
  };
}

/** When the last turn asked for one input, combine a short reply with that request. */
export function resumeCalculation(reply, history) {
  const last = history.at(-1);
  if (
    !last ||
    !Object.values(CLARIFY).includes(last.answer) ||
    reply.length > 80 ||
    reply.includes('?')
  )
    return null;
  return parseCalculationRequest(`${last.question} ${reply}`);
}

/** Accept the common envelope shapes models produce. Values are never added. */
export function normalizeTool(route) {
  const raw = route.tool && typeof route.tool === 'object' ? route.tool : route;
  const kind =
    raw.kind ?? (typeof route.tool === 'string' ? route.tool : route.kind);
  if (!CHECKED_KINDS.includes(kind)) return route.tool;
  const {
    kind: _kind,
    params,
    parameters,
    mode: _mode,
    answer: _answer,
    tool: _tool,
    ...flat
  } = raw;
  const source = params ?? parameters ?? flat;
  if (!source || typeof source !== 'object') return route.tool;
  const clean = { ...source };
  for (const key of ['altitude', 'radius', 'start', 'end'])
    if (clean[`${key}_km`] !== undefined && clean[key] === undefined)
      clean[key] = clean[`${key}_km`];
  for (const key of ['altitude', 'radius', 'start', 'end', 'value'])
    if (
      typeof clean[key] === 'string' &&
      new RegExp(`^\\s*${NUMBER}\\s*$`, 'i').test(clean[key])
    )
      clean[key] = toNumber(clean[key].trim());
  return { kind, params: clean };
}

/** True unless a deterministic payload contains inputs the user never stated. */
export function isGrounded(tool, question, history = []) {
  if (!CHECKED_KINDS.includes(tool?.kind) || !tool.params) return true;
  const said = [...history.slice(-6).map((m) => m.question), question].join(
    '\n',
  );
  const numbers = numbersIn(said);
  const p = tool.params;
  const stated = ['altitude', 'radius', 'start', 'end', 'value']
    .filter((key) => p[key] !== undefined)
    .every(
      (key) =>
        numbers.includes(p[key]) ||
        (p[key] === GEO_ALTITUDE_KM && GEO.test(said)) ||
        (key === 'altitude' && p[key] === 0 && SURFACE.test(said)),
    );
  if (!stated) return false;
  // LEO, MEO, GTO and GEO are Earth orbits by definition.
  const bodies = [
    ...bodiesIn(said),
    ...(NAMED_ORBIT.test(said) ? ['Earth'] : []),
  ];
  if (p.body !== undefined && !bodies.includes(p.body)) return false;
  if (p.altitude > 0 && RADIUS.test(said) && !ALTITUDE.test(said)) return false;
  if (p.radius !== undefined && ALTITUDE.test(said) && !RADIUS.test(said))
    return false;
  return true;
}
