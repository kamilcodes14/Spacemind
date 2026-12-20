# Research reliability checks

What the answer checks do, what they cannot do, and how they are tested. These are
automated consistency checks. They are **not** scientific validation, and none of them
has a measured accuracy.

## Citations

| Check | Where | Behaviour |
| --- | --- | --- |
| Answer has no citation | `research.js` (`valid`) and `answer-checks.js` (`citationGapWarning`) | Warning, and `confident` is false. |
| Some factual sentences have no `[n]` | `answer-checks.js` (`uncitedFactualSentences`) | Warning naming how many; `confident` is **not** changed by this check alone. |
| Cited claim not supported by its excerpt | `evidence.js` (`verifyClaims`) | Status `unsupported`, `partial` or `unverified`. |
| "Supported" claim without a matching quote | `evidence.js` (`verifyClaims`) | Downgraded to `unverified`. A quote counts only if it is at least 8 characters, names a source the claim cited, and is a verbatim substring of that source's snippet. |
| Number in a claim missing from its excerpt | `evidence-quality.js` (`guardClaimNumbers`) | "Supported" becomes `partial`. |

Limits: "factual-looking" means six or more words that are not a question, heading, table
row or statement about missing evidence. It cannot tell a fact from an opinion. A
sentence that carries a citation is never flagged here, even if the citation is wrong;
that is the claim verifier's job, and the verifier is itself a model call.

## Numbers in calculation explanations

When a user asks SpaceMind to explain executed Python (`input.execution`), every number
in the explanation is compared with the numbers in the supplied output, the code and the
question. A number matches when a supplied number rounds to it at the precision it is
written with: `58.81` matches `58.80678…`, `58.842` does not. Unmatched numbers produce
a warning that lists them and is shown to the reader verbatim.

Limits:

- Magnitudes only. A wrong sign is not detected.
- Integers below 100 and year-like integers (1900–2100) are skipped.
- A value the explanation derives itself (a percentage difference, a unit conversion) is
  listed as unmatched. Treat the warning as "check these", not as proof of an error.
- This covers the explanation of supplied Python output. Answers from the replayable
  science tools take their numbers from the tool, and ordinary research answers are
  covered only by the per-claim numeric guard above.

Origin: a live Auto-mode test printed `mu/r` as `58.842` where the calculation gave
`58.80678448960238`; the final speed (7.67 km/s) was correct.

## Raw TeX in answers

Models write maths as `\( … \)`, `\[ … \]`, `$$ … $$` or `$ … $`. SpaceMind does not
bundle a TeX renderer, so the delimiters used to appear literally.

`frontend/evidence-view.js` now converts common TeX to plain text before the answer is
shown: Greek letters, `\frac` (as `a/b`), `\sqrt` (as `√(…)`), superscripts and
subscripts (Unicode where one exists, otherwise `^(…)` or `_…`), `\times`, `\cdot`,
`\approx`, `\text{…}` and similar. Saved answers are converted when they are displayed;
stored text and "Copy answer" keep the original TeX.

**This is a readable fallback, not typesetting.** Unfamiliar commands are shown as their
bare name; matrices, aligned equations and stacked fractions are flattened to one line.
A single-dollar span is converted only if it contains a TeX command, `^`, `_`, braces or
is one short identifier, so `$5 and $10` is left alone. Full rendering would need a
vetted maths library bundled into `dist/` under the existing CSP; that is not done.

## Tests

`tests/supabase/research-reliability.test.mjs` (run by `npm test`) covers: an uncited
answer, a partly cited answer, a citation that does not support its claim, a quote that
is not in the snippet, a quote attached to the wrong source, the `58.842` versus
`58.80678` case, matching roundings, and the TeX conversions. The orbit regression
tests are untouched.

## Not measured

These checks have not been run against the live providers, and no false-positive rate
for the uncited-sentence or number-matching heuristics has been measured.
