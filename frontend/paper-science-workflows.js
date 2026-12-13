/**
 * Product workflows for evidence-checked paper intelligence and research gaps.
 * Uses owner-scoped /papers API already exposed by SpaceMindBackend.
 */
import {
  validateExtraction,
  comparePapers,
  PaperSchemaError,
} from '../supabase/functions/_shared/paper-intelligence-validate.js';
import {
  buildGapReport,
  seedAuthorGapCandidatesFromPages,
  ResearchGapValidationError,
} from '../supabase/functions/_shared/research-gaps-validate.js';

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const request = (path) => window.SpaceMindBackend.request(path, { method: 'GET' });

function dialog(title) {
  const d = el('dialog', null, 'research-dialog');
  const h = el('div', null, 'dialog-heading');
  const body = el('div', null, 'research-body');
  const close = el('button', 'Close', 'secondary');
  close.type = 'button';
  close.onclick = () => d.close();
  h.append(el('h2', title), close);
  d.append(h, body);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return { dialog: d, body };
}

function normalizePages(p) {
  return (Array.isArray(p.pages) ? p.pages : []).map((page, i) => ({
    page_number:
      typeof page.page === 'number'
        ? page.page
        : typeof page.page_number === 'number'
          ? page.page_number
          : i + 1,
    text: page.text || '',
  }));
}

function renderIntelligenceReport(host, report) {
  host.append(el('h3', report.metadata?.title || 'Structured extract'));
  host.append(
    el(
      'p',
      'Schema-valid extract only. scientifically_verified=false. Relatedness uses token overlap, not semantic entailment.',
      'notice',
    ),
  );
  for (const field of ['methods', 'findings', 'limitations', 'conclusions']) {
    const items = report[field] || [];
    if (!items.length) continue;
    host.append(el('h4', field));
    for (const item of items) {
      const block = el('article', null, 'resource-card');
      block.append(el('p', item.text || String(item)));
      for (const ev of item.evidence || []) {
        block.append(el('p', `p.${ev.page_number}: “${ev.quote}”`, 'science-note'));
      }
      host.append(block);
    }
  }
}

function renderGapReport(host, report) {
  host.append(el('h3', 'Research gap candidates · ' + report.topic));
  host.append(
    el(
      'p',
      `Coverage: ${report.coverage_assessment?.status || 'unknown'}. Not confirmed novelty. scientifically_verified=false.`,
      'notice',
    ),
  );
  for (const c of report.candidates || []) {
    const card = el('article', null, 'resource-card');
    card.append(el('p', c.description));
    card.append(
      el(
        'p',
        `type=${c.type} · basis=${c.classification_basis} · strength=${c.evidence_strength} · verified=${c.scientifically_verified}`,
        'science-note',
      ),
    );
    for (const ev of c.evidence || []) {
      card.append(el('p', `${ev.paper_id} p.${ev.page_number}: “${ev.quote}”`, 'science-note'));
    }
    host.append(card);
  }
  for (const lim of report.limitations || []) host.append(el('p', lim, 'science-note'));
}

export async function runIntelligenceOnSelection(selectedIds) {
  if (!selectedIds?.length) throw new Error('Select at least one paper.');
  const d = dialog('Evidence-checked paper intelligence');
  d.body.textContent = 'Loading papers and validating structure…';
  const records = [];
  try {
    for (const id of selectedIds.slice(0, 3)) {
      const p = await request('/papers/' + id);
      const pages = normalizePages(p);
      if (!pages.some((x) => x.text.trim())) {
        throw new Error(
          `“${p.title}” has no extractable text (missing, scanned, or inaccessible PDF).`,
        );
      }
      const evidence = [];
      const findings = [];
      for (const page of pages.slice(0, 5)) {
        const snippet = page.text.trim().slice(0, 180);
        if (snippet.length < 20) continue;
        evidence.push({ page_number: page.page_number, quote: snippet });
        findings.push({ text: snippet.slice(0, 120), evidence_indices: [evidence.length - 1] });
        if (findings.length >= 3) break;
      }
      if (!findings.length) throw new Error(`Could not form evidence spans for “${p.title}”.`);
      records.push(
        validateExtraction(
          {
            metadata: {
              title: p.title || 'Untitled',
              authors: p.metadata?.authors || ['Unknown'],
              doi: p.metadata?.doi || null,
              abstract: p.metadata?.snippet || null,
            },
            evidence,
            findings,
          },
          pages,
        ),
      );
    }
    d.body.replaceChildren();
    for (const report of records) renderIntelligenceReport(d.body, report);
    if (records.length >= 2) {
      const cmp = comparePapers(records);
      d.body.append(el('h3', 'Structural comparison'));
      d.body.append(
        el(
          'p',
          `Compared ${cmp.papers.join(' · ')}. scientifically_verified=${cmp.scientifically_verified}.`,
          'notice',
        ),
      );
    }
  } catch (e) {
    d.body.textContent = e instanceof PaperSchemaError || e instanceof Error ? e.message : String(e);
  }
}

export async function runGapFinderOnSelection(selectedIds) {
  if (!selectedIds?.length) throw new Error('Select at least one paper.');
  const d = dialog('Research gap finder');
  d.body.textContent = 'Loading papers…';
  try {
    const papers = [];
    for (const id of selectedIds.slice(0, 6)) {
      const p = await request('/papers/' + id);
      papers.push({ id: p.id, title: p.title, pages: normalizePages(p) });
    }
    if (papers.every((p) => !p.pages.some((x) => (x.text || '').trim()))) {
      throw new Error('Selected papers have no usable extracted text.');
    }
    const topicInput = el('input');
    topicInput.placeholder = 'Research topic or question';
    topicInput.value = 'Selected library papers';
    topicInput.maxLength = 200;
    const go = el('button', 'Generate evidence-linked candidates', 'secondary');
    go.type = 'button';
    go.onclick = () => {
      try {
        const seeds = seedAuthorGapCandidatesFromPages(papers);
        if (!seeds.length) {
          throw new Error(
            'No explicit limitation/future-work sentences found in extracted text.',
          );
        }
        const report = buildGapReport({
          topic: topicInput.value.trim() || 'Selected library papers',
          searched_sources: ['user_library'],
          search_date: new Date().toISOString().slice(0, 10),
          queries: ['user_selected_papers'],
          papers,
          candidates: seeds,
          inaccessible_sources: [],
        });
        const host = el('div');
        d.body.append(host);
        host.replaceChildren();
        renderGapReport(host, report);
      } catch (e) {
        window.SpaceMindUI?.toast?.(e.message) || alert(e.message);
      }
    };
    d.body.replaceChildren(
      el(
        'p',
        'Candidates are seeded only from author-stated limitation / future-work sentences, then validated. Not scientific verification.',
        'notice',
      ),
      topicInput,
      go,
    );
  } catch (e) {
    d.body.textContent =
      e instanceof ResearchGapValidationError || e instanceof Error ? e.message : String(e);
  }
}
