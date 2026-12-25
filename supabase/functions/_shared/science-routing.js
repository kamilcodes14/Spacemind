// Chat-to-calculator routing. Fully stated requests are read directly from the
// user's words; model-generated payloads are normalized and checked against them.
import { BODIES } from './orbital-calculations.js';

const ORBIT_KINDS = ['orbital_period', 'orbital_velocity', 'escape_velocity'];
const CHECKED_KINDS = [...ORBIT_KINDS, 'hohmann', 'unit_conversion'];
const NUMBER = String.raw`-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:e[+-]?\d+)?`;
const UNIT = String.raw`R_(?:Earth|Moon|Mars|Sun)|km\/s|m\/s|km|kg|AU|au|min|day|yr|rad|deg|m|s|h|g|t`;
const DISTANCE = new RegExp(
  '(?<![\\w.,−])(' + NUMBER + ')\\s*(?:km|kilomet(?:re|er)s?)\\b(?!\\s*[/^²³])',
  'gi',
);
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
    [
      'orbital_period',
      /\borbital period\b|\bperiod (?:of|for)\b.{0,60}\borbit\b/i,
    ],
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
  if (kind !== 'unit_conversion' && /[−–]\s*\d|\d\s*[-–]\s*\d/.test(question))
    return { ask: clarificationFor(kind) };
  // Remove only explicitly labelled, matching body constants. Never silently
  // substitute our two-body parameters for a different user-supplied model.
  const [central] = bodiesIn(question);
  if (central && kind !== 'unit_conversion') {
    const mu = question.match(new RegExp(
      String.raw`(?:\bmu|μ)\s*=\s*(${NUMBER})\s*km(?:\^3|³)\s*\/\s*s(?:\^2|²)(?![\w./^])`, 'i',
    ));
    const radius = question.match(new RegExp(
      String.raw`\bradius\s*=\s*(${NUMBER})\s*km\b(?!\s*[/^²³])`, 'i',
    ));
    if (mu && radius && /\baltitudes?\b/i.test(question)) {
      const body = BODIES[central];
      if (toNumber(mu[1]) !== body.mu || toNumber(radius[1]) !== body.radius)
        return { ask: 'The supplied constants differ from the built-in ' + central +
          ' model. Can I use μ = ' + body.mu + ' km³/s² and radius = ' + body.radius + ' km?' };
      question = question.replace(mu[0], ' ').replace(radius[0], ' ');
    }
  }
  const numbers = numbersIn(question);

  if (kind === 'unit_conversion') {
    if (/[−–]\s*\d/.test(question)) return { ask: CLARIFY.conversion };
    const full = question.match(
      new RegExp(
        `\\b[Cc]onvert\\s+(${NUMBER})\\s*(${UNIT})\\s+(?:to|into|in)\\s+(${UNIT})(?![\\w/^²³])`,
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

  const distances = [...question.matchAll(DISTANCE)];
  // Other units or extra numbers need interpretation: never guess here.
  if (distances.length !== numbers.length)
    return { ask: kind === 'hohmann' ? CLARIFY.hohmann : CLARIFY.location };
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
      !(/\bto\b/i.test(between) ||
        (/\bbetween\b/i.test(question.slice(0, first.index)) &&
          /^\s*(?:altitude\s+)?and\s*$/i.test(between)))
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
  if (!route || typeof route !== 'object') return null;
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
  for (const key of ['altitude', 'radius', 'start', 'end']) {
    const alias = clean[key + '_km'];
    if (
      alias !== undefined &&
      clean[key] !== undefined &&
      toNumber(String(alias)) !== toNumber(String(clean[key]))
    )
      return null;
  }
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

// Short replies to our own clarifications are handled by resumeCalculation.
// Other history can describe different bodies, units and measurements.
export function isGrounded(tool, question) {
  if (!CHECKED_KINDS.includes(tool?.kind)) return true;
  if (!tool.params || Array.isArray(tool.params)) return false;
  const requested = kindsIn(question);
  if (requested.length !== 1 || requested[0] !== tool.kind) return false;
  const p = tool.params;
  if (tool.kind === 'unit_conversion') {
    if (/[−–]\s*\d/.test(question)) return false;
    const match = question.match(
      new RegExp(
        '(?<![\\w.,−])(' +
          NUMBER +
          ')\\s*(' +
          UNIT +
          ')\\s+(?:into|to|in)\\s+(' +
          UNIT +
          ')(?![\\w/^²³])',
      ),
    );
    const unit = (u) => (u === 'au' ? 'AU' : u);
    return Boolean(
      match &&
      numbersIn(question).length === 1 &&
      toNumber(match[1]) === p.value &&
      unit(match[2]) === p.from &&
      unit(match[3]) === p.to,
    );
  }
  if (
    /\b(?:elliptic\w*|eccentric\w*|apoapsis|periapsis|compare|versus|not|never)\b/i.test(
      question,
    ) ||
    /[−–]\s*\d|\d\s*[-–]\s*\d/.test(question)
  )
    return false;
  const bodies = new Set(bodiesIn(question));
  if (NAMED_ORBIT.test(question)) bodies.add('Earth');
  if (bodies.size !== 1 || !bodies.has(p.body)) return false;
  if (p.unit !== undefined && p.unit !== 'km') return false;
  if (p.units !== undefined && p.units !== 'km') return false;
  const distances = [...question.matchAll(DISTANCE)];
  if (distances.length !== numbersIn(question).length) return false;
  const values = distances.map((match) => toNumber(match[1]));
  if (GEO.test(question)) {
    if (question.search(GEO) < (distances[0]?.index ?? Infinity))
      values.unshift(GEO_ALTITUDE_KM);
    else values.push(GEO_ALTITUDE_KM);
  }
  if (tool.kind === 'hohmann')
    return (
      !RADIUS.test(question) &&
      (ALTITUDE.test(question) || GEO.test(question)) &&
      values.length === 2 &&
      values[0] === p.start &&
      values[1] === p.end
    );
  if (values.length === 0)
    return (
      tool.kind === 'escape_velocity' &&
      p.altitude === 0 &&
      SURFACE.test(question)
    );
  if (values.length !== 1) return false;
  if (RADIUS.test(question))
    return !ALTITUDE.test(question) && p.radius === values[0];
  return (
    p.altitude === values[0] &&
    (ALTITUDE.test(question) ||
      GEO.test(question) ||
      values[0] < BODIES[p.body].radius)
  );
}
