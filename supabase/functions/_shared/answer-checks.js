// Pure answer checks used by research.js. No network, no model calls.
// These are lexical/numeric consistency checks, not scientific validation:
//  - uncitedFactualSentences / citationGapWarning find factual-looking sentences with no [n].
//  - unmatchedNumbers finds numbers in an explanation that appear nowhere in the supplied
//    output, code or question (to within the rounding the explanation itself implies).

const SENTENCE_BOUNDARY =
  /[.!?](?=\s|$)(?:[ \t]*\[\d+\])*(?:[ \t]+|$)|\n+/g;
// Statements about missing evidence are honest limitations, not unsupported facts.
const LIMITATION =
  /\b(?:insufficient|not enough|no (?:direct )?evidence|cannot|can't|could not|couldn't|unable to|not (?:stated|provided|mentioned|available|found|specified)|does not (?:say|state|mention|provide|specify)|do not (?:say|state|mention|provide|specify)|unclear)\b/i;

function splitSentences(text) {
  const out = [];
  let start = 0;
  const push = (end) => {
    const sentence = text.slice(start, end).trim();
    start = end;
    if (sentence) out.push(sentence);
  };
  for (const match of text.matchAll(SENTENCE_BOUNDARY))
    push(match.index + match[0].length);
  push(text.length);
  return out;
}

function looksFactual(sentence) {
  if (/\[\d+\]/.test(sentence)) return false;
  if (/^(?:#{1,6}\s|```|\|)/.test(sentence)) return false;
  if (/\?\s*$/.test(sentence)) return false;
  if (LIMITATION.test(sentence)) return false;
  const words = sentence.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length >= 6;
}

/**
 * List factual-looking sentences that carry no [n] citation.
 * Short fragments, questions, headings, table rows and statements of missing
 * evidence are ignored. This is a heuristic: it cannot tell a fact from an opinion.
 * @param {string} answer - Generated answer text.
 * @returns {string[]} Uncited sentences, in order.
 */
export function uncitedFactualSentences(answer) {
  return splitSentences(String(answer ?? '')).filter(looksFactual);
}

/**
 * Build a user-facing warning for uncited factual statements.
 * The wording contains "could not be verified" so the existing frontend notice
 * treats the answer as uncertain.
 * @param {string} answer - Generated answer text.
 * @returns {string|null} Warning text, or null when every factual sentence is cited.
 */
export function citationGapWarning(answer) {
  const gaps = uncitedFactualSentences(answer);
  if (!gaps.length) return null;
  const any = /\[\d+\]/.test(String(answer));
  if (!any)
    return 'This answer has no citations, so its factual statements could not be verified.';
  return `${gaps.length} factual ${gaps.length === 1 ? 'statement has' : 'statements have'} no citation and could not be verified.`;
}

// Magnitudes only: a sign error would not be detected. A trailing sentence period is
// allowed; "58.842." is the number 58.842.
const NUMBER = /(?<![\w.])(\d+(?:\.\d+)?|\.\d+)(?:[eE]([+-]?\d+))?(?!\w|\.\d)/g;

function numericMentions(text) {
  const clean = String(text ?? '')
    .replace(/\u2212/g, '-')
    .replace(/\[\d+\]/g, ' ')
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  const out = [];
  for (const match of clean.matchAll(NUMBER)) {
    const mantissa = match[1];
    const exponent = match[2] ? Number(match[2]) : 0;
    const dot = mantissa.indexOf('.');
    const decimals = dot === -1 ? 0 : mantissa.length - dot - 1;
    const value = Number(mantissa) * 10 ** exponent;
    if (!Number.isFinite(value)) continue;
    out.push({
      raw: match[0],
      value,
      // Half a unit in the last written digit: the rounding the writer implies.
      tolerance: 0.5 * 10 ** (exponent - decimals),
      plainInteger: dot === -1 && !match[2],
    });
  }
  return out;
}

/**
 * Find numbers in an explanation that match nothing in the supplied ground texts.
 * A number matches when a ground number rounds to it at the precision it is written
 * with, so 58.81 matches 58.80678 but 58.842 does not. Small integers (under 100) and
 * year-like integers are skipped. Derived values the explanation computes itself will
 * also be listed; treat the result as "check these", not as proof of error.
 * @param {string} answer - Explanation text to check.
 * @param {string[]} groundTexts - Output, code, question or other supplied text.
 * @returns {string[]} Distinct unmatched number strings as written, in order.
 */
export function unmatchedNumbers(answer, groundTexts) {
  const ground = (groundTexts || []).flatMap(numericMentions);
  const seen = new Set();
  const unmatched = [];
  for (const n of numericMentions(answer)) {
    if (n.plainInteger && n.value < 100) continue;
    if (n.plainInteger && n.value >= 1900 && n.value <= 2100) continue;
    const slack = 1e-9 * Math.max(1, n.value);
    if (ground.some((g) => Math.abs(n.value - g.value) <= n.tolerance + slack))
      continue;
    if (!seen.has(n.raw)) {
      seen.add(n.raw);
      unmatched.push(n.raw);
    }
  }
  return unmatched;
}

/**
 * Build a user-facing warning for unmatched numbers in an execution explanation.
 * @param {string[]} unmatched - Result of unmatchedNumbers.
 * @returns {string|null} Warning text, or null when nothing is unmatched.
 */
export function numberMismatchWarning(unmatched) {
  if (!unmatched?.length) return null;
  return `Numbers in the explanation do not match the supplied output or code: ${unmatched.slice(0, 5).join(', ')}. Check them against the output; they could not be verified.`;
}
