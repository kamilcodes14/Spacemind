/**
 * Document-only numeric integrity helpers.
 * Implementation lives in evidence-quality.js; this module re-exports for
 * callers that imported the standalone document-grounding path.
 */
export {
  extractNumericTokens,
  missingNumbersInEvidence,
  numbersSupportedByEvidence,
  ungroundedAnswerNumbers,
  guardClaimNumbers,
} from './evidence-quality.js';

import { guardClaimNumbers } from './evidence-quality.js';

/** @deprecated Prefer guardClaimNumbers(..., { strictDocument: true }) */
export function guardClaimNumbersStrict(claims, sources, baseGuard) {
  const stepped = baseGuard
    ? baseGuard(claims, sources)
    : claims.map((c) => ({ ...c }));
  return guardClaimNumbers(stepped, sources, { strictDocument: true });
}
