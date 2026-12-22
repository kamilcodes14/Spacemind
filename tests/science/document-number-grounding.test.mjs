import test from 'node:test';
import assert from 'node:assert/strict';
import {
  guardClaimNumbers,
  ungroundedAnswerNumbers,
  missingNumbersInEvidence,
  numbersSupportedByEvidence,
  extractNumericTokens,
} from '../../supabase/functions/_shared/evidence-quality.js';
import { claimSupportedByQuote } from '../../supabase/functions/_shared/paper-intelligence-validate.js';
import { research } from '../../supabase/functions/_shared/research.js';

/** Synthetic five-page transit injection paper (document-only fixture). */
const DOC = {
  source_file: 'Synthetic transit injection test \u00b7 p. 1',
  origin: 'uploaded_pdf',
  doc_id: 'fixture-pdf',
  page: 1,
  snippet:
    'We injected 50 transit signals into a synthetic light curve. ' +
    'The noise model is Gaussian white noise with additional outlier noise. ' +
    'This study does not validate recovery on real telescope observations. ' +
    'Injected period is 3.200 days and nominal depth is 1.20 percent.',
};

test('extractNumericTokens reads sample sizes and depths', () => {
  const nums = extractNumericTokens('We injected 50 signals with depth 1.20 percent.');
  assert.ok(nums.includes(50));
  assert.ok(nums.includes(1.2));
});

test('50 versus 4000: invented sample size is missing from evidence', () => {
  const missing = missingNumbersInEvidence(
    'We injected 4000 transit signals into the light curve.',
    DOC.snippet,
  );
  assert.deepEqual(missing, [4000]);
  assert.equal(numbersSupportedByEvidence('We injected 50 transit signals.', DOC.snippet), true);
  assert.equal(numbersSupportedByEvidence('We injected 4000 transit signals.', DOC.snippet), false);
});

test('guardClaimNumbers marks invented sample size unsupported in document mode', () => {
  const claims = [
    {
      id: 0,
      text: 'The pipeline injected 4000 planets [1].',
      citations: [1],
      status: 'supported',
      evidence: [],
    },
  ];
  const out = guardClaimNumbers(claims, [DOC], { strictDocument: true });
  assert.equal(out[0].status, 'unsupported');
  assert.equal(out[0].support_basis, 'numeric_guard');
  assert.match(out[0].reason, /4000/);
});

test('actual 50 remains supported when present in excerpt', () => {
  const claims = [
    {
      id: 0,
      text: 'We injected 50 transit signals [1].',
      citations: [1],
      status: 'supported',
      evidence: [],
    },
  ];
  const out = guardClaimNumbers(claims, [DOC], { strictDocument: true });
  assert.equal(out[0].status, 'supported');
});

test('ungroundedAnswerNumbers flags 4000 and accepts 50', () => {
  assert.deepEqual(
    ungroundedAnswerNumbers(
      'The simulation used 4000 injected planets under stellar variability.',
      [DOC],
    ),
    [4000],
  );
  assert.deepEqual(
    ungroundedAnswerNumbers(
      'The simulation injected 50 transit signals with Gaussian white noise and outlier noise.',
      [DOC],
    ),
    [],
  );
});

test('stellar-variability invention is not number-grounded (separate topical issue)', () => {
  assert.equal(
    claimSupportedByQuote(
      'Recovery is limited by stellar variability components.',
      DOC.snippet,
    ),
    false,
  );
});

test('claimSupportedByQuote rejects 4000 when quote only has 50', () => {
  assert.equal(
    claimSupportedByQuote(
      'There were 4000 injected transit signals.',
      'We injected 50 transit signals into a synthetic light curve.',
    ),
    false,
  );
  assert.equal(
    claimSupportedByQuote(
      'There were 50 injected transit signals.',
      'We injected 50 transit signals into a synthetic light curve.',
    ),
    true,
  );
});

test('unsupported real-world validation: numbers ok but topical mismatch fails overlap', () => {
  assert.equal(
    claimSupportedByQuote(
      'Recovery rates were validated on Kepler telescope observations.',
      DOC.snippet,
    ),
    false,
  );
});

test('thousands separators, percentages and decimals normalize for grounding', () => {
  assert.deepEqual(
    missingNumbersInEvidence('We injected 4,000 signals.', DOC.snippet),
    [4000],
  );
  assert.equal(
    numbersSupportedByEvidence('Nominal depth is 1.20%.', DOC.snippet),
    true,
  );
  assert.equal(
    numbersSupportedByEvidence('Period is 3.200 days.', DOC.snippet),
    true,
  );
  assert.deepEqual(
    extractNumericTokens('range 50\u2013100 with \u00b10.05'),
    [50, 100, 0.05],
  );
});

test('guardClaimNumbers prefers claim evidence quotes over full source snippet', () => {
  const claims = [
    {
      id: 0,
      text: 'The pipeline injected 4000 planets [1].',
      citations: [1],
      status: 'supported',
      evidence: [
        {
          citation: 1,
          quote: 'We injected 50 transit signals into a synthetic light curve.',
        },
      ],
    },
  ];
  const sources = [
    {
      ...DOC,
      snippet: DOC.snippet + ' Elsewhere the catalogue lists 4000 candidates.',
    },
  ];
  const out = guardClaimNumbers(claims, sources, { strictDocument: true });
  assert.equal(out[0].status, 'unsupported');
  assert.equal(out[0].support_basis, 'numeric_guard');
  assert.match(out[0].reason, /4000/);
});

const rankAndVerify = (answer) => async (_u, o) => {
  const b = JSON.parse(o.body);
  const sys = b.messages[0].content;
  const r = (d) =>
    new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(d) }, finish_reason: 'stop' }] }), {
      headers: { 'Content-Type': 'application/json' },
    });
  if (sys.startsWith('Rank evidence')) {
    const { documents } = JSON.parse(b.messages[1].content);
    return r({ ranking: documents.map((d, i) => ({ index: d.index, relevance: 1 - i * 0.1 })) });
  }
  if (sys.startsWith('Check EVERY sentence')) {
    const payload=JSON.parse(b.messages[1].content);const claims=payload.claims.map(c=>({...c,snippets:payload.snippets.filter(s=>c.citations.includes(s.citation))}));
    return r({
      claims: claims.map((c) => ({
        id: c.id,
        status: 'supported',
        reason: 'ok',
        evidence: c.snippets.map((s) => ({ citation: s.citation, quote: s.text.slice(0, 80) })),
      })),
    });
  }
  return r({ answer, confident: true, follow_up_questions: [] });
};

test('document-only research: 4000 planets answer is not confident and warns', async () => {
  const paper = {
    id: 'fixture-pdf',
    title: 'Synthetic transit injection',
    metadata: { origin: 'uploaded_pdf' },
    pages: [{ page: 1, text: DOC.snippet }],
  };
  const r = await research(
    {
      question: 'Summarize the injection experiment',
      chatId: '33333333-3333-4333-8333-333333333333',
      depth: 'technical',
      useWeb: false,
      paperIds: [paper.id],
      paperTask: 'summary',
    },
    [],
    {
      env: { GROQ_API_KEY: 't' },
      lookupPapers: async () => {
        throw new Error('must not search external corpus in document-only mode');
      },
      selectedSources: [{ ...DOC, snippet: DOC.snippet, title: paper.title }],
      fetcher: rankAndVerify(
        'The pipeline injected 4000 planets under stellar variability and reports high recovery on real Kepler data [1].',
      ),
    },
  );
  assert.equal(r.confident, false);
  assert.ok(r.warnings.some((w) => /4000/.test(w) && /fabrication|not found/i.test(w)));
  assert.ok(r.claim_checks.some((c) => c.status === 'unsupported' || c.status === 'partial'));
});

test('document-only research: faithful 50-signal answer can remain grounded', async () => {
  const r = await research(
    {
      question: 'How many signals were injected?',
      chatId: '33333333-3333-4333-8333-333333333333',
      depth: 'simple',
      useWeb: false,
      paperIds: ['fixture-pdf'],
      paperTask: 'summary',
    },
    [],
    {
      env: { GROQ_API_KEY: 't' },
      lookupPapers: async () => { throw new Error('must not search external corpus'); },
      selectedSources: [{ ...DOC }],
      fetcher: rankAndVerify(
        'The study injected 50 transit signals with Gaussian white noise and additional outlier noise. It does not validate recovery on real telescope observations [1].',
      ),
    },
  );
  assert.deepEqual(ungroundedAnswerNumbers(r.answer, r.citations), []);
  assert.ok(!r.warnings.some((w) => /4000/.test(w)));
  assert.ok(!r.warnings.some((w) => /fabrication/.test(w) && /50/.test(w)));
});

test('Simple and Technical modes both apply numeric grounding', async () => {
  for (const depth of ['simple', 'technical']) {
    const r = await research(
      {
        question: 'Describe the noise model',
        chatId: '33333333-3333-4333-8333-333333333333',
        depth,
        useWeb: false,
        paperIds: ['fixture-pdf'],
        paperTask: 'summary',
      },
      [],
      {
        env: { GROQ_API_KEY: 't' },
        lookupPapers: async () => [],
        selectedSources: [{ ...DOC }],
        fetcher: rankAndVerify(
          'Noise includes 4000 stellar-variability modes not stated in the text [1].',
        ),
      },
    );
    assert.equal(r.confident, false, depth);
    assert.ok(r.warnings.some((w) => /4000/.test(w)), depth);
  }
});
