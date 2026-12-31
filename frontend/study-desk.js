import { studyProposal, keywords } from './gap-plans.js';
import { review, identity, normalize } from './evidence-review.js';
import { downloadArtifact } from './science/notebook.js';
const empty = () => ({
  topic: '',
  hypothesis: '',
  notes: '',
  quantity: '',
  measurements: Object.create(null),
  run: null,
});
let draft = empty();
export function clearDraft() {
  draft = empty();
}
export function attachRun(run) {
  const { code, output, context, completed_at, environment, runtime, inputs } =
    run;
  draft.run = {
    code,
    output,
    context,
    completed_at,
    environment,
    runtime,
    inputs: (inputs || []).map(({ base64, ...rest }) => rest),
  };
}
export function compareMeasures(a, b) {
  const [x, sx, y, sy] = [a.value, a.error, b.value, b.error].map((v) =>
    String(v ?? '').trim() === '' ? NaN : Number(v),
  );
  if (![x, sx, y, sy].every(Number.isFinite) || sx <= 0 || sy <= 0) return null;
  const difference = x - y,
    combined = Math.hypot(sx, sy),
    sigma = Math.abs(difference) / combined;
  return Number.isFinite(sigma) && Number.isFinite(combined)
    ? { difference, combined, sigma }
    : null;
}
export function inspectAbstract(text) {
  const sentences = String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const find = (re) => sentences.find((s) => re.test(s)) || '';
  return {
    method: find(
      /\b(using|observations?|sample|survey|simulations?|analy[sz]e[d]?|method|measur\w+|data)\b/i,
    ),
    finding: find(
      /\b(find|found|report|detect\w*|show|estimate|conclude|results?|evidence)\b/i,
    ),
    limitation: find(
      /\b(future|limited|limitation\w*|unclear|remains? unknown|further|uncertain|less certain|cannot exclude|not well matched|poorly understood|cannot|unresolved)\b/i,
    ),
  };
}
export function propose(topic, papers) {
  const d = studyProposal(topic, papers.map((p) => p.title).join(' '));
  d.hypothesis = /transit|light curve/i.test(topic)
    ? 'Test whether recovery changes between matched observing conditions at the same false-alarm threshold. The null predicts equal recovery.'
    : 'Choose a measurable outcome before inspecting the data. Test the null of zero difference between your study group and the matched control.';
  if (/\b(stellar streams?|gd-1)\b/i.test(topic)) {
    d.hypothesis='Stream-track counts exceed matched foreground counts. The null predicts equal surface densities.';
    d.design =
      'Define a sky region and a reference track. Apply the same astrometric quality cuts to the stream and offset fields. Test a held-out track segment.';
    d.control =
      'Match comparison fields in latitude, magnitude and extinction. Vary the proper-motion cut and check completeness.';
    d.analysis =
      'Compare area-normalized counts with a bootstrap over sky segments. Report sensitivity to selection and foreground contamination.';
    d.terms = keywords(topic) + ' Gaia selection function';
  }
  if(/stellar streams?|gd[- ]?1/i.test(topic)&&/machine learning|classifier|\bML\b|neural/i.test(topic)){
    d.hypothesis='At the same false-positive rate, the classifier recovers more injected streams than a matched-filter baseline. The null predicts no improvement.';
    d.design='Use Gaia DR3 positions, proper motions, colours and uncertainties. Mask known streams and inject synthetic tracks spanning distance, width and surface density. Split by sky region and entire track before training. Reserve unseen fields for testing.';
    d.control='Use matched blank fields and a matched filter on the same stars. Set the threshold on validation fields only. Treat astrometric cuts as quality filters, not membership criteria.';
    d.analysis='Measure completeness versus surface density, precision and false positives per square degree. Use a paired bootstrap over sky segments. Check candidates against known catalogues, dust and scanning patterns, then seek independent spectroscopy.';
    d.terms='Gaia stellar stream detection completeness';
  }
  return d;
}
export function comparison(papers, measurements) {
  const pairs = [];
  for (let i = 0; i < papers.length; i++)
    for (let j = i + 1; j < papers.length; j++) {
      const r = compareMeasures(
        measurements[identity(papers[i])] || {},
        measurements[identity(papers[j])] || {},
      );
      if (r) pairs.push({ first: i + 1, second: j + 1, ...r });
    }
  return pairs;
}
export function report() {
  const papers = review.map((p) => ({
    ...p,
    passages: inspectAbstract(p.snippet),
    entry: draft.measurements[identity(p)] || {},
  }));
  return {
    schema: 'spacemind.study.1',
    created: new Date().toISOString(),
    topic: draft.topic,
    hypothesis: draft.hypothesis,
    notes: draft.notes,
    quantity: draft.quantity,
    proposal: draft.topic.trim() ? propose(draft.topic, review) : null,
    papers,
    comparisons: draft.quantity.trim()
      ? comparison(papers, draft.measurements)
      : [],
    run: draft.run,
    caveats:
      'Entries are user transcriptions. Comparisons assume independent Gaussian errors and identical units. Review original sources. Excerpt coverage cannot establish novelty.',
  };
}
export function restoreStudy(data) {
  if (
    data?.schema !== 'spacemind.study.1' ||
    !Array.isArray(data.papers) ||
    data.papers.length > 6
  )
    throw Error('Invalid study.');
  const clean = (value, max = 180) =>
    typeof value === 'string' ? value.slice(0, max) : '';
  const next = empty();
  for (const k of ['topic', 'quantity', 'notes', 'hypothesis'])
    next[k] = clean(data[k], ['notes', 'hypothesis'].includes(k) ? 10000 : 180);
  const records = data.papers.map((p) => {
    const r = {
      title: clean(p.title, 1000),
      snippet: clean(p.snippet, 16000),
      source: 'Imported · ' + clean(p.source, 400),
      authors: Array.isArray(p.authors)
        ? p.authors.slice(0, 100).map((s) => clean(s))
        : [],
      year: clean(String(p.year || '')),
      doi: clean(p.doi),
      arxiv_id: clean(p.arxiv_id),
      url: clean(p.url, 1500),
    };
    if (!identity(r) || next.measurements[identity(r)])
      throw Error('Invalid or duplicate source.');
    const m = p.entry || {};
    next.measurements[identity(r)] = {
      value: clean(m.value),
      error: clean(m.error),
      location: clean(m.location),
    };
    return r;
  });
  draft = next;
  review.splice(0, review.length, ...records);
}
export function comparisonScript(r) {
  // Only numbers and row indices enter executable source. Quoted paper text
  // and user notes stay in the raw metadata cell.
  const pairs = r.comparisons.map(({first,second})=>{
    const a=r.papers[first-1].entry,b=r.papers[second-1].entry;
    return [first,second,Number(a.value),Number(a.error),Number(b.value),Number(b.error)]
  });
  if(!pairs.length)return '';
  if(!pairs.flat().every(Number.isFinite))throw Error('Invalid numeric comparison.');
  return `# Independent one-sigma errors. See the study record for units and sources.
from math import hypot
for i,j,x,sx,y,sy in ${JSON.stringify(pairs)}:
    diff = x - y
    uncertainty = hypot(sx,sy)
    print(i,j,"difference",diff,"uncertainty",uncertainty,"sigma",abs(diff)/uncertainty)
`;
}
export function renderStudy(host, { el, button, link, search }) {
  host.replaceChildren(el('h3', 'Research notebook'));
  host.style.overflowWrap = 'anywhere';
  const help = el(
    'p',
    'Work stays in this tab until refresh. Download your study to keep it. Add papers through Discover → Add to evidence review.',
    'notice',
  );
  host.append(help);
  const restore = el('input');
  restore.type = 'file';
  restore.accept = '.json';
  restore.setAttribute('aria-label', 'Open study JSON');
  restore.onchange = async () => {
    const file = restore.files[0];
    if (!file) return;
    try {
      if (file.size > 2000000) throw Error('Choose a study under 2 MB.');
      const parsed = JSON.parse(await file.text());
      if (
        confirm(
          'Replace this draft and evidence? Imported study files restore notes and sources only. Python code is never imported.',
        )
      ) {
        restoreStudy(parsed);
        renderStudy(host, { el, button, link, search });
      }
    } catch (e) {
      help.textContent = 'Could not open study. ' + e.message;
    }
  };
  host.append(el('label', 'Open study JSON · notes and sources only'), restore);
  const field = (parent, label, obj, key, area = false, change = () => {}) => {
    const l = el('label', label),
      input = el(area ? 'textarea' : 'input');
    input.setAttribute('aria-label', label);
    input.value = obj[key] || '';
    input.maxLength = area ? 10000 : 180;
    input.oninput = () => {
      obj[key] = input.value;
      change();
    };
    l.append(input);
    parent.append(l);
    return input;
  };
  const plan = el('article', null, 'resource-card');
  const topic = field(host, 'Research question', draft, 'topic', false, () =>
    plan.replaceChildren(),
  );
  topic.placeholder = 'How does cadence affect transit recovery?';
  function generate() {
    if (draft.topic.trim().length < 5) {
      plan.textContent = 'Enter a topic or question first.';
      return;
    }
    const d = propose(draft.topic, review);
    plan.replaceChildren(
      el('h3', 'Research Copilot · suggested design'),
      el('p', d.question),
    );
    for (const [k, title] of [
      ['hypothesis','Suggested hypothesis'],
      ['design', 'Experiment'],
      ['control', 'Control'],
      ['analysis', 'Analysis'],
    ])
      plan.append(el('strong', title), el('p', d[k]));
    plan.append(button('Find literature', () => search(d.terms.slice(0, 100))));
  }
  host.append(button('Draft study plan', generate), plan);
  if (draft.topic.trim()) generate();
  else
    plan.textContent =
      'The local planner suggests a protocol. It does not run the experiment.';
  field(host, 'Hypothesis and rejection criterion', draft, 'hypothesis', true);
  host.append(
    el('h3', 'Compare papers'),
    el(
      'p',
      'Review the matched excerpt sentences against each paper. For numeric comparisons, transcribe the same quantity and units with independent 1σ errors.',
    ),
  );
  const output = el('div');
  function update() {
    output.replaceChildren();
    const pairs = comparison(review, draft.measurements);
    if (!draft.quantity.trim() || !pairs.length) {
      output.textContent =
        'Enter a quantity, two finite measurements and their positive errors.';
      return;
    }
    for (const p of pairs)
      output.append(
        el(
          'p',
          'Papers ' +
            p.first +
            ' and ' +
            p.second +
            ' · ' +
            draft.quantity +
            ' · difference ' +
            Number(p.difference.toPrecision(5)) +
            ' ± ' +
            Number(p.combined.toPrecision(4)) +
            ' · ' +
            p.sigma.toFixed(2) +
            'σ' +
            (p.sigma >= 3
              ? ' · Check possible tension, shared data and systematics.'
              : ''),
        ),
      );
  }
  field(host, 'Shared quantity and unit', draft, 'quantity', false, update);
  const gaps = el('div');
  let limits = 0;
  review.forEach((p, i) => {
    const c = el('article', null, 'resource-card'),
      text = inspectAbstract(p.snippet),
      key = identity(p);
    const m = (draft.measurements[key] ??= {});
    c.append(
      link(p.url, i + 1 + '. ' + p.title),
      el('p', p.source, 'source-meta'),
    );
    for (const k of ['method', 'finding'])
      c.append(
        el('strong', k === 'method' ? 'Method cue' : 'Finding cue'),
        el('p', text[k] || 'No matching sentence in this excerpt.'),
      );
    for (const [label, key] of [
      ['Value', 'value'],
      ['1σ', 'error'],
      ['Page or table', 'location'],
    ])
      field(c, label + ' · paper ' + (i + 1), m, key, false, update);
    host.append(c);
    if (text.limitation) {
      limits++;
      const terms = keywords(text.limitation)
        .split(' ')
        .filter((t) => t.length > 3);
      const overlap = review.filter(
        (x) =>
          x !== p &&
          terms.filter((t) => normalize(x.snippet).includes(t)).length >= 2,
      );
      gaps.append(
        link(p.url, 'Paper ' + (i + 1)),
        el('blockquote', text.limitation),
        el(
          'p',
          'Other excerpts sharing two or more keywords: ' +
            (overlap.map((x) => x.title).join(' · ') || 'none in selection'),
        ),
        button('Plan follow-up', () => {
          draft.topic = topic.value = text.limitation.slice(0, 180);
          generate();
          topic.focus();
        }),
        button('Check wider literature', () =>
          search(
            (keywords(p.title) + ' ' + keywords(text.limitation)).slice(0, 100),
          ),
        ),
      );
    }
  });
  update();
  host.append(
    output,
    el('h3', 'Research Gap Finder · excerpt coverage'),
    el(
      'p',
      limits +
        ' of ' +
        review.length +
        ' excerpts contain a limitation cue. Check later studies and full text before claiming a gap.',
    ),
    gaps,
  );
  field(
    host,
    'Findings, data provenance and limitations',
    draft,
    'notes',
    true,
  );
  if (draft.run)
    host.append(
      el('p', 'Attached Mission Lab run · ' + draft.run.completed_at),
      button('Remove run', () => {
        draft.run = null;
        renderStudy(host, { el, button, link, search });
      }),
    );
  else
    host.append(
      el(
        'p',
        'Use Attach to notebook after a Mission Lab Python run to include its code, output and input metadata.',
      ),
    );
  host.append(
    button('Download study JSON', () =>
      downloadArtifact(
        JSON.stringify(report(), null, 2),
        'spacemind-study.json',
      ),
    ),
    button('Export Jupyter notebook', () => {
      const r = report(),
        cells = [
          {
            cell_type: 'raw',
            metadata: {},
            source: [
              JSON.stringify(
                {
                  ...r,
                  run: r.run
                    ? { ...r.run, code: undefined, output: undefined }
                    : null,
                },
                null,
                2,
              ),
            ],
          },
        ];
      const analysis=comparisonScript(r);
      if(analysis)cells.push({cell_type:'code',execution_count:null,metadata:{},outputs:[],source:[analysis]});
      if (r.run)
        cells.push({
          cell_type: 'code',
          execution_count: null,
          metadata: {},
          outputs: [
            { output_type: 'stream', name: 'stdout', text: [r.run.output] },
          ],
          source: [r.run.code],
        });
      downloadArtifact(
        JSON.stringify(
          {
            nbformat: 4,
            nbformat_minor: 4,
            metadata: {
              kernelspec: {
                name: 'python3',
                language: 'python',
                display_name: 'Python 3',
              },
            },
            cells,
          },
          null,
          2,
        ),
        'spacemind-study.ipynb',
      );
    }),
    button('Clear notebook', () => {
      if (confirm('Clear the notebook and selected evidence from this tab?')) {
        clearDraft();
        review.length = 0;
        renderStudy(host, { el, button, link, search });
      }
    }),
  );
}
