/**
 * Document-only numeric integrity: every number stated about a source document
 * must appear in that document's text. Inventing 4000 when the PDF says 50 fails.
 */

const numTokens = (s) =>
  [
    ...String(s)
      .replace(/\[\d+\]/g, ' ')
      .replace(/(\d),(?=\d{3}\b)/g, '$1')
      .replace(/\u2212/g, '-')
      .matchAll(
        /(?<![\w.])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?![\w.])/g,
      ),
  ].map((m) => Number(m[0]));

export function extractNumericTokens(text) {
  return numTokens(text);
}

export function missingNumbersInEvidence(claimText, evidenceText) {
  const available = new Set(numTokens(evidenceText));
  return [...new Set(numTokens(claimText).filter((n) => !available.has(n)))];
}

export function numbersSupportedByEvidence(claimText, evidenceText) {
  return missingNumbersInEvidence(claimText, evidenceText).length === 0;
}

export function ungroundedAnswerNumbers(answer, sources) {
  const corpus = (Array.isArray(sources) ? sources : [])
    .map((s) => {
      const quotes = Array.isArray(s.supporting_quotes)
        ? s.supporting_quotes.join(' ')
        : '';
      return `${s.snippet || ''} ${quotes}`;
    })
    .join(' ');
  return missingNumbersInEvidence(answer || '', corpus);
}

/**
 * Wrap/override claim number guards for document-only mode.
 */
export function guardClaimNumbersStrict(claims, sources, baseGuard) {
  const stepped = baseGuard
    ? baseGuard(claims, sources)
    : claims.map((c) => ({ ...c }));
  return stepped.map((c, i) => {
    const evidence = String(
      (claims[i].citations || [])
        .filter((n) => sources[n - 1])
        .map((n) => sources[n - 1].snippet || '')
        .join(' '),
    );
    const missing = missingNumbersInEvidence(claims[i].text, evidence);
    if (
      missing.length &&
      (c.status === 'supported' || c.status === 'partial')
    ) {
      return {
        ...c,
        status: 'unsupported',
        support_basis: 'numeric_guard',
        reason: `Number(s) not found in the cited excerpt: ${missing.slice(0, 6).join(', ')}. Document-derived values must match the source text.`,
      };
    }
    return c;
  });
}
