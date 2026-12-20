import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import {
  uncitedFactualSentences,
  citationGapWarning,
  unmatchedNumbers,
  numberMismatchWarning,
} from '../../supabase/functions/_shared/answer-checks.js';
import { verifyClaims } from '../../supabase/functions/_shared/evidence.js';
import { research } from '../../supabase/functions/_shared/research.js';

const id = '33333333-3333-4333-8333-333333333333';
const input = { question: 'Mars', chatId: id, depth: 'technical', useWeb: false };
const paper = {
  source_file: 'Mars paper',
  origin: 'arxiv',
  url: 'https://arxiv.org/abs/1234',
  snippet: 'Mars has ice',
};
const response = (data) =>
  new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
const model = (answer) => async (_url, options) => {
  const body = options ? JSON.parse(options.body) : null;
  if (body?.messages?.[0]?.content.startsWith('Verify each')) {
    const { claims } = JSON.parse(body.messages[1].content);
    return response({
      choices: [
        {
          message: {
            content: JSON.stringify({
              claims: claims.map((c) => ({
                id: c.id,
                status: 'supported',
                evidence: c.snippets.map((s) => ({
                  citation: s.citation,
                  quote: s.text,
                })),
              })),
            }),
          },
        },
      ],
    });
  }
  return response({
    choices: [
      {
        message: {
          content: JSON.stringify({
            answer,
            confident: true,
            follow_up_questions: [],
          }),
        },
      },
    ],
  });
};
const sources = [
  {
    source_file: 'Mars',
    snippet: 'Mars has polar ice. Its atmosphere is thin.',
    url: 'https://nasa.gov/mars',
  },
  { source_file: 'Sun', snippet: 'The Sun is a star.', url: 'https://nasa.gov/sun' },
];
const complete = (object) => async () => JSON.stringify(object);

// --- Citation presence -------------------------------------------------------------------

test('uncited factual sentences are found; short, question and limitation sentences are not', () => {
  assert.equal(
    uncitedFactualSentences(
      'Mars has polar ice and a thin atmosphere. It is the fourth planet from the Sun.',
    ).length,
    2,
  );
  assert.deepEqual(
    uncitedFactualSentences(
      'Mars has ice [1]. Hope that helps! There is not enough evidence to say more about Phobos. Why is Mars red and cold at this time of year?',
    ),
    [],
  );
  assert.deepEqual(
    uncitedFactualSentences('Mars has polar ice and a thin atmosphere. [1]'),
    [],
  );
  // A decimal point is not a sentence boundary.
  assert.equal(
    uncitedFactualSentences(
      'The mass is 1.5 solar masses and the radius is large enough today.',
    ).length,
    1,
  );
});

test('citation gap warning distinguishes no citations from some uncited statements', () => {
  const none = citationGapWarning(
    'Mars has polar ice caps and a very thin atmosphere made of carbon dioxide.',
  );
  assert.match(none, /no citations/);
  assert.match(none, /could not be verified/);
  const some = citationGapWarning(
    'Mars has ice [1]. It also has a very thin atmosphere made mostly of carbon dioxide.',
  );
  assert.match(some, /^1 factual statement has no citation and could not be verified\.$/);
  assert.equal(citationGapWarning('Mars has polar ice caps today [1].'), null);
});

test('an answer with no citations is flagged and not confident', async () => {
  const r = await research(input, [], {
    env: { GROQ_API_KEY: 'test' },
    lookupPapers: async () => [paper],
    fetcher: model(
      'Mars has polar ice caps and a very thin atmosphere made of carbon dioxide.',
    ),
  });
  assert.equal(r.confident, false);
  assert.ok(r.warnings.some((w) => /no citations/.test(w)));
});

test('a partly cited answer keeps its citations but warns about the uncited sentence', async () => {
  const r = await research(input, [], {
    env: { GROQ_API_KEY: 'test' },
    lookupPapers: async () => [paper],
    fetcher: model(
      'Mars has ice [1]. It also has a very thin atmosphere made mostly of carbon dioxide.',
    ),
  });
  assert.ok(
    r.warnings.some((w) => /1 factual statement has no citation/.test(w)),
  );
});

// --- Verified claims must carry a matching quote ------------------------------------------

test('no cited claims means nothing is verified', async () => {
  const r = await verifyClaims('Mars has polar ice.', sources, complete({ claims: [] }));
  assert.equal(r.complete, false);
  assert.deepEqual(r.claims, []);
});

test('a citation that does not support the claim is not marked supported', async () => {
  const unsupported = await verifyClaims(
    'The Sun is cold [1].',
    sources,
    complete({
      claims: [{ id: 0, status: 'unsupported', reason: 'Source 1 is about Mars.', evidence: [] }],
    }),
  );
  assert.equal(unsupported.claims[0].status, 'unsupported');
  assert.equal(unsupported.claims[0].evidence.length, 0);
  // The model says "supported" but quotes a source the claim did not cite.
  const wrongSource = await verifyClaims(
    'The Sun is a star [1].',
    sources,
    complete({
      claims: [
        {
          id: 0,
          status: 'supported',
          evidence: [{ citation: 2, quote: 'The Sun is a star.' }],
        },
      ],
    }),
  );
  assert.equal(wrongSource.claims[0].status, 'unverified');
  assert.equal(wrongSource.claims[0].evidence.length, 0);
  // The model quotes text that exists, but in a different source than the one it names.
  const mislabelled = await verifyClaims(
    'The Sun is a star [1].',
    sources,
    complete({
      claims: [
        {
          id: 0,
          status: 'supported',
          evidence: [{ citation: 1, quote: 'The Sun is a star.' }],
        },
      ],
    }),
  );
  assert.equal(mislabelled.claims[0].status, 'unverified');
});

test('a quote that is not in the snippet is dropped and the claim is not supported', async () => {
  const r = await verifyClaims(
    'Mars has polar ice [1].',
    sources,
    complete({
      claims: [
        {
          id: 0,
          status: 'supported',
          evidence: [{ citation: 1, quote: 'Mars has vast subsurface oceans' }],
        },
      ],
    }),
  );
  assert.equal(r.claims[0].status, 'unverified');
  assert.equal(r.claims[0].evidence.length, 0);
});

test('a supported claim without any quote is downgraded', async () => {
  const r = await verifyClaims(
    'Mars has polar ice [1].',
    sources,
    complete({ claims: [{ id: 0, status: 'supported', evidence: [] }] }),
  );
  assert.equal(r.claims[0].status, 'unverified');
});

test('a supported claim with a real quote from its cited source stays supported', async () => {
  const r = await verifyClaims(
    'Mars has polar ice [1].',
    sources,
    complete({
      claims: [
        {
          id: 0,
          status: 'supported',
          evidence: [{ citation: 1, quote: 'Mars has polar ice.' }],
        },
      ],
    }),
  );
  assert.equal(r.claims[0].status, 'supported');
  assert.equal(r.claims[0].evidence[0].quote, 'Mars has polar ice.');
});

// --- Numbers in calculation explanations must match the supplied output -------------------

const OUTPUT = 'mu_over_r = 58.80678448960238 km^2/s^2\nv = 7.668558175407055 km/s';

test('the 58.842 versus 58.80678 case is flagged; correct roundings are not', () => {
  assert.deepEqual(
    unmatchedNumbers(
      'The intermediate value mu/r is 58.842 km²/s², so v is about 7.67 km/s.',
      [OUTPUT],
    ),
    ['58.842'],
  );
  assert.deepEqual(
    unmatchedNumbers('mu/r is 58.81 km²/s² and v ≈ 7.669 km/s.', [OUTPUT]),
    [],
  );
  // A number ending the sentence still counts, and rounds to the written precision.
  assert.deepEqual(unmatchedNumbers('The value is 58.80678.', [OUTPUT]), []);
});

test('numbers from the question and code count as supplied; tiny integers and years are skipped', () => {
  assert.deepEqual(
    unmatchedNumbers('At 1,000 km the period is 105.12 minutes.', [
      'period=105.1234 minutes',
      'altitude 1000 km',
    ]),
    [],
  );
  assert.deepEqual(unmatchedNumbers('Step 1 uses 3 values in 2026.', ['x']), []);
  assert.deepEqual(
    unmatchedNumbers('mu is 3.986e5 km³/s²', ['MU = 398600.4418']),
    [],
  );
  assert.deepEqual(unmatchedNumbers('The value is 999.5 here.', ['x = 12.3']), ['999.5']);
});

test('number mismatch warning lists the numbers and is null when nothing is unmatched', () => {
  const warning = numberMismatchWarning(['58.842']);
  assert.match(warning, /^Numbers in the explanation do not match/);
  assert.match(warning, /58\.842/);
  assert.equal(numberMismatchWarning([]), null);
});

const execution = {
  code: 'mu=398600.4418\nr=6778.137\nprint(mu/r)',
  output: '58.80678448960238\n7.668558175407055\n',
};
const explain = (answer) => ({
  env: { GROQ_API_KEY: 'test' },
  lookupPapers: () => assert.fail('execution explanations never query papers'),
  fetcher: async () =>
    response({ choices: [{ message: { content: answer }, finish_reason: 'stop' }] }),
});

test('an execution explanation that misquotes the output carries a warning', async () => {
  const r = await research(
    { ...input, question: 'Explain this executed Python result.', execution },
    [],
    explain('The ratio mu/r is 58.842 km²/s², giving v ≈ 7.67 km/s.'),
  );
  assert.equal(r.confident, false);
  const mismatch = r.warnings.find((w) => /58\.842/.test(w));
  assert.ok(mismatch);
  assert.ok(!/7\.67/.test(mismatch));
});

test('an execution explanation that matches the output has no number warning', async () => {
  const r = await research(
    { ...input, question: 'Explain this executed Python result.', execution },
    [],
    explain('The ratio mu/r is 58.81 km²/s², giving v ≈ 7.67 km/s.'),
  );
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /user-supplied execution output/);
});

// --- Raw TeX is shown as readable text ----------------------------------------------------

const ctx = { window: {} };
vm.runInNewContext(
  await readFile(new URL('../../frontend/evidence-view.js', import.meta.url), 'utf8'),
  ctx,
);
const { mathText } = ctx.window.SpaceMindEvidence;

test('inline and display TeX become readable text', () => {
  assert.equal(
    mathText(String.raw`\(\mu = 398600.4418\;\mathrm{km^3/s^2}\)`),
    'μ = 398600.4418 km³/s²',
  );
  assert.equal(
    mathText(String.raw`The period is $T = 2\pi\sqrt{a^3/\mu}$ minutes.`),
    'The period is T = 2π√(a³/μ) minutes.',
  );
  assert.equal(mathText(String.raw`$v = \sqrt{\frac{\mu}{r}}$`), 'v = √(μ/r)');
  assert.equal(mathText(String.raw`\(\frac{a+b}{2}\)`), '(a+b)/2');
  assert.equal(mathText('$x_1^2$'), 'x₁²');
  assert.equal(mathText(String.raw`\(\mu_{Earth}\)`), 'μ_Earth');
  assert.equal(mathText(String.raw`\(90^\circ\)`), '90°');
  assert.equal(mathText('Energy:\n$$E = mc^2$$\nDone'), 'Energy:\n\nE = mc²\n\nDone');
});

test('currency, plain text and comparisons are left alone', () => {
  for (const text of [
    'It costs $5 and $10 today.',
    'Mars has polar ice [1].',
    'If $a < b$ then stop.',
    '',
  ])
    assert.equal(mathText(text), text);
  assert.equal(mathText(null), '');
});

test('malformed TeX never throws and no markup is introduced', () => {
  for (const text of [
    String.raw`\(\frac{\)`,
    String.raw`\[\sqrt\]`,
    String.raw`$$\$$`,
    String.raw`\(\left.\)`,
  ])
    assert.equal(typeof mathText(text), 'string');
  assert.equal(mathText(String.raw`\(a<b\)`), 'a<b');
});

test('the answer renderer is wired to the TeX converter', async () => {
  const app = await readFile(new URL('../../frontend/app.js', import.meta.url), 'utf8');
  assert.match(app, /window\.SpaceMindEvidence\?\.mathText\?\.\(answer\)/);
  assert.match(app, /Numbers in the explanation do not match/);
});
