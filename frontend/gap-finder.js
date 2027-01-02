import {
  buildGapReport,
  seedAuthorGapCandidatesFromPages,
} from '../supabase/functions/_shared/research-gaps-validate.js';
import { studyProposal, combinePapers, keywords } from './gap-plans.js';

const providers = {
  arxiv: 'arXiv',
  openalex: 'OpenAlex',
  scholar: 'Semantic Scholar',
};
function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function action(text, fn, cls = 'secondary') {
  const b = node('button', text, cls);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
const note = (text) => node('p', text, 'gap-note');
const heading = (text) => node('p', text, 'gap-label');
function externalLink(text, url) {
  const link = node('a', text);
  try {
    const u = new URL(url);
    if (
      u.protocol !== 'https:' ||
      !['arxiv.org', 'openalex.org', 'www.semanticscholar.org'].includes(
        u.hostname,
      )
    )
      return null;
    link.href = u.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  } catch {
    return null;
  }
}
function renderStudy(plan, origin) {
  const group = node('div', null, 'gap-study');
  group.append(heading(origin), node('h4', plan.question));
  const list = node('dl');
  for (const [key, label] of [
    ['design', 'Method'],
    ['control', 'Comparison'],
    ['analysis', 'Analysis'],
  ]) {
    list.append(node('dt', label), node('dd', plan[key]));
  }
  group.append(list);
  return group;
}
function aiOption(host, focus, request) {
  const result = node('div');
  result.setAttribute('aria-live', 'polite');
  const button = action('Draft with Groq', async () => {
    const text = focus().trim();
    if (text.length < 5) {
      result.replaceChildren(note('Enter a more specific topic first.'));
      return;
    }
    button.disabled = true;
    result.replaceChildren(note('Drafting a study plan…'));
    try {
      const { plan } = await request('/discovery', {
        kind: 'gap-study',
        focus: text,
      });
      if (!plan?.question || !plan.design || !plan.control || !plan.analysis)
        throw Error();
      result.replaceChildren(
        renderStudy(plan, 'AI proposal · Review before use'),
      );
      button.textContent = 'Draft another plan';
    } catch (e) {
      result.replaceChildren(
        note(
          e.status === 429
            ? 'Research limit reached. Try again later.'
            : 'Groq could not produce a complete plan. Please try again later.',
        ),
      );
    } finally {
      button.disabled = false;
    }
  });
  host.append(button, result);
}
function showResults(host, data) {
  const sources = data.sources;
  const ok = sources.filter((s) => s.status === 'ok');
  const papers = combinePapers(sources);
  const summary = node('div', null, 'gap-search-summary');
  summary.append(
    heading('Literature search'),
    node('h4', '“' + data.query + '”'),
    note(
      ok.length +
        ' of ' +
        sources.length +
        ' catalogues responded · ' +
        papers.length +
        ' records after identifier matching',
    ),
  );
  const q = encodeURIComponent(data.query);
  const web = {
    arxiv: 'https://arxiv.org/search/?searchtype=all&query=' + q,
    openalex: 'https://openalex.org/works?search=' + q,
    scholar: 'https://www.semanticscholar.org/search?q=' + q,
  };
  for (const s of sources) {
    const row = node('div', null, 'gap-provider');
    const link = externalLink(providers[s.id] + ' ↗', web[s.id]);
    if (link) row.append(link);
    const at = s.retrieved ? new Date(s.retrieved).toLocaleString() : '';
    row.append(
      node(
        'span',
        s.status === 'ok'
          ? s.papers.length +
              ' returned · ' +
              (s.cached ? 'Cached · ' : '') +
              at
          : s.status === 'busy'
            ? 'Rate limited · Try again later'
            : 'Unavailable · Open the catalogue directly',
      ),
    );
    summary.append(row);
  }
  summary.append(
    note(
      'This is a sample of related records. Only consistent shared DOI or arXiv identifiers are combined; possible duplicates may remain. Check the original studies before drawing conclusions about novelty.',
    ),
  );
  host.replaceChildren(summary);
  if (!papers.length)
    host.append(
      note(
        ok.length
          ? 'No matches from responding sources. Try fewer or broader terms.'
          : 'No catalogue responded. Retry or use the links above.',
      ),
    );
  for (const paper of papers) {
    const row = node('section', null, 'gap-record');
    row.append(
      node('h4', paper.title),
      note([paper.year, ...paper.authors].filter(Boolean).join(' · ')),
    );
    for (const source of paper.links) {
      const a = externalLink(providers[source.id] + ' ↗', source.url);
      if (a) row.append(a);
    }
    if (paper.excerpt) {
      const details = node('details');
      details.append(node('summary', 'Abstract excerpt'), note(paper.excerpt));
      row.append(details);
    }
    host.append(row);
  }
}
function searchPanel(request, standalone) {
  const panel = node('section', null, 'gap-panel');
  const input = node('input');
  input.type = 'search';
  input.maxLength = 160;
  input.minLength = 2;
  input.required = true;
  input.placeholder = 'e.g. exoplanet transit recovery';
  input.setAttribute('aria-label', 'Literature search keywords');
  const form = node('form');
  const submit = node('button', 'Search literature', 'primary');
  submit.type = 'submit';
  form.append(input, submit);
  const results = node('div');
  results.setAttribute('aria-live', 'polite');
  panel.append(
    heading('Related literature'),
    node('h3', 'Check for prior work'),
    form,
    note(
      'Search sends only these keywords to arXiv, OpenAlex and Semantic Scholar. Your PDF stays in your library.',
    ),
    results,
  );
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const query = input.value.trim();
    if (query.length < 2) {
      results.replaceChildren(note('Enter at least two characters.'));
      return;
    }
    submit.disabled = true;
    input.readOnly = true;
    results.replaceChildren(note('Searching three catalogues…'));
    try {
      const data = await request('/discovery', {
        kind: 'gap-literature',
        query,
      });
      showResults(results, data);
    } catch (e) {
      results.replaceChildren(
        note(
          e.status === 429
            ? 'Research limit reached. Please try later.'
            : 'The search could not finish. Check your connection and retry.',
        ),
      );
    } finally {
      submit.disabled = false;
      input.readOnly = false;
    }
  };
  if (standalone) {
    const ai = node('section', null, 'gap-standalone');
    ai.append(
      node('h3', 'Plan a study'),
      note(
        'Send only the topic in the search field to Groq for a proposed question and method.',
      ),
    );
    aiOption(ai, () => input.value, request);
    panel.append(ai);
  }
  return {
    panel,
    prepare: (terms) => {
      if (input.readOnly) return;
      input.value = terms;
      results.replaceChildren();
      input.focus();
      input.select();
      panel.scrollIntoView({ block: 'start' });
    },
  };
}
function paperTitle(p, i) {
  const title = String(p.title || '')
    .replace(/\.pdf$/i, '')
    .replace(/_/g, ' ')
    .trim();
  return title &&
    title !== p.id &&
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(title)
    ? title
    : 'Selected paper ' + (i + 1);
}
export function mountGapFinder(body, papers, request, warnings) {
  body.classList.add('gap-finder');
  const search = searchPanel(request, !papers.length);
  body.replaceChildren();
  if (!papers.length) {
    body.append(
      note(
        'Select up to six papers in My papers to extract gaps with exact quotes. You can also start with a topic below.',
      ),
      search.panel,
    );
    return;
  }
  const titles = new Map(papers.map((p, i) => [p.id, paperTitle(p, i)]));
  const contexts = new Map(
    papers.map((p) => [
      p.id,
      titles.get(p.id) + ' ' + p.pages[0]?.text?.slice(0, 1800),
    ]),
  );
  const top = node('section', null, 'gap-panel');
  top.append(heading('Selected papers'));
  for (const p of papers) {
    top.append(node('h3', titles.get(p.id)));
    const alerts = warnings(p, p.pages);
    if (alerts.length) {
      const details = node('details');
      details.append(node('summary', 'PDF reading notes'), ...alerts.map(note));
      top.append(details);
    }
  }
  const cards = node('div');
  const run = action(
    'Find research gaps',
    () => {
      cards.replaceChildren();
      try {
        const seeds = seedAuthorGapCandidatesFromPages(papers);
        if (!seeds.length) {
          cards.append(
            note(
              'No explicit open questions or clear study constraints were found. Check the PDF text or try another paper.',
            ),
          );
          return;
        }
        const report = buildGapReport({
          topic: 'Selected papers',
          papers,
          candidates: seeds,
          searched_sources: [],
          queries: [],
        });
        const direct = report.candidates.filter(
          (c) => c.classification_basis === 'evidence_backed',
        ).length;
        const summary = node('section', null, 'gap-overview');
        summary.append(
          node(
            'h3',
            seeds.length +
              ' possible research ' +
              (seeds.length === 1 ? 'gap' : 'gaps'),
          ),
          note(
            direct +
              ' stated by authors · ' +
              (seeds.length - direct) +
              ' inferred from study limits',
          ),
          note(
            'These ideas come from the selected papers. A quoted question may already have answers elsewhere.',
          ),
        );
        cards.append(summary);
        report.candidates.forEach((c, i) => {
          const ev = c.evidence[0],
            context = contexts.get(ev.paper_id);
          const plan = studyProposal(c.description, context);
          const card = node('article', null, 'gap-card');
          const explicit = c.classification_basis === 'evidence_backed';
          card.append(
            heading(
              String(i + 1).padStart(2, '0') +
                '   /   ' +
                (explicit
                  ? 'Stated by the authors'
                  : 'Inferred from a study limit'),
            ),
            node('blockquote', '“' + ev.quote.replace(/\s+/g, ' ') + '”'),
            node(
              'p',
              titles.get(ev.paper_id) + (papers.find(p=>p.id===ev.paper_id)?.meta?.origin?.endsWith('_abstract') ? ' · abstract' : ' · p.' + ev.page_number),
              'gap-cite',
            ),
            note(
              explicit
                ? 'The authors identify this question directly. The passage provides moderate support for exploring it.'
                : 'The quoted constraint suggests a possible follow-up. The authors did not explicitly propose it.',
            ),
            renderStudy(plan, 'Suggested study · Starting point'),
          );
          const controls = node('div', null, 'gap-controls');
          controls.append(
            action('Prepare search', () =>
              search.prepare(plan.terms || keywords(c.description)),
            ),
          );
          const more = node('details');
          more.append(
            node('summary', 'Refine with AI'),
            note(
              'Only the quote above is sent to Groq when you request a draft.',
            ),
          );
          aiOption(more, () => c.description, request);
          card.append(controls, more);
          cards.append(card);
        });
        run.hidden = true;
        cards.scrollIntoView({ block: 'start' });
      } catch {
        cards.replaceChildren(
          note(
            'The quoted passages could not be matched to their pages. Check the extracted text before trying again.',
          ),
        );
      }
    },
    'primary',
  );
  top.append(
    note(
      'Find open questions and study limits using only the selected papers. Each proposed study is separate from the quoted evidence.',
    ),
    run,
  );
  body.append(top, search.panel, cards);
}
