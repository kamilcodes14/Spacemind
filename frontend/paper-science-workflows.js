/**
 * Product workflows for evidence-checked paper intelligence and research gaps.
 * Uses owner-scoped /papers API and existing /ask research orchestration.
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
  assessSearchCoverage,
} from '../supabase/functions/_shared/research-gaps-validate.js';

/** Matches Paper Library selection limit; never silently truncate. */
export const MAX_LIBRARY_SELECTION = 6;

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const request = (path, body, method = body ? 'POST' : 'GET') =>
  window.SpaceMindBackend.request(path, {
    method,
    ...(body !== undefined && method !== 'GET'
      ? { body: JSON.stringify(body) }
      : {}),
  });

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

function assertSelectionLimit(selectedIds) {
  if (!selectedIds?.length) throw new Error('Select at least one paper.');
  if (selectedIds.length > MAX_LIBRARY_SELECTION) {
    throw new Error(
      `Select at most ${MAX_LIBRARY_SELECTION} papers (Paper Library limit). You selected ${selectedIds.length}.`,
    );
  }
}

function renderIntelligenceReport(host, report) {
  host.append(el('h3', report.metadata?.title || 'Structured extract'));
  host.append(
    el(
      'p',
      'AI-proposed claims validated against extracted pages. scientifically_verified=false. Relatedness uses token overlap, not semantic entailment.',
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
        block.append(
          el('p', `p.${ev.page_number}: “${ev.quote}”`, 'science-note'),
        );
      }
      host.append(block);
    }
  }
}

function renderGapReport(host, report) {
  host.append(el('h3', 'Research gap candidates · ' + report.topic));
  const cov = report.coverage_assessment || {};
  host.append(
    el(
      'p',
      `Coverage status: ${cov.status || 'unknown'}. ${cov.note || ''} This run is selected-library-only and is not an external literature search; it is insufficient for novelty assessment.`,
      'notice',
    ),
  );
  if (Array.isArray(cov.reasons) && cov.reasons.length) {
    for (const r of cov.reasons) host.append(el('p', r, 'science-note'));
  }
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
      card.append(
        el(
          'p',
          `${ev.paper_id} p.${ev.page_number}: “${ev.quote}”`,
          'science-note',
        ),
      );
    }
    host.append(card);
  }
  for (const lim of report.limitations || []) {
    host.append(el('p', lim, 'science-note'));
  }
}

/** Extract JSON object from model answer (raw or fenced). */
export function parseStructuredJson(answer) {
  if (typeof answer !== 'string' || !answer.trim()) {
    throw new Error('Empty model response.');
  }
  const fenced = answer.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = (fenced ? fenced[1] : answer).trim();
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      return JSON.parse(raw.slice(start, end + 1));
    }
    throw new Error('Model response was not valid structured JSON.');
  }
}

export function extractionPayloadFromModel(model, paperMeta) {
  if (!model || typeof model !== 'object') {
    throw new Error('Structured extraction object is required.');
  }
  const evidence = [];
  const pushClaimList = (arr, field) => {
    if (!Array.isArray(arr)) return [];
    return arr.map((item, i) => {
      if (typeof item === 'string') {
        throw new Error(
          `${field}[${i}] must include a page quote from the paper, not bare text.`,
        );
      }
      const text = (item.text || item.claim || '').trim();
      const quote = (item.quote || item.evidence_quote || '').trim();
      const page_number = Number(item.page_number ?? item.page);
      if (!text || !quote || !Number.isInteger(page_number) || page_number < 1) {
        throw new Error(
          `${field}[${i}] needs text, quote, and page_number from the source pages.`,
        );
      }
      const idx = evidence.length;
      evidence.push({ page_number, quote });
      return { text, evidence_indices: [idx] };
    });
  };
  return {
    metadata: {
      title: paperMeta.title || model.title || 'Untitled',
      authors: paperMeta.authors || model.authors || ['Unknown'],
      doi: paperMeta.doi || model.doi || null,
      abstract: paperMeta.abstract || null,
    },
    evidence,
    findings: pushClaimList(model.findings, 'findings'),
    methods: pushClaimList(model.methods, 'methods'),
    limitations: pushClaimList(model.limitations, 'limitations'),
    conclusions: pushClaimList(model.conclusions, 'conclusions'),
    objectives: pushClaimList(model.objectives, 'objectives'),
    research_questions: pushClaimList(
      model.research_questions,
      'research_questions',
    ),
  };
}

export const EXPLANATION_STYLES = Object.freeze(['simple', 'technical']);

export function buildExtractionQuestion(paperTitle, explanationStyle) {
  if (!EXPLANATION_STYLES.includes(explanationStyle)) {
    throw new Error('Choose either Simple or Technical explanation style.');
  }
  const styleInstruction =
    explanationStyle === 'simple'
      ? 'Explain each extracted claim in plain language for a general reader. Avoid unnecessary jargon; briefly define essential scientific terms without changing the claim.'
      : 'Use precise scientific terminology and a technically detailed explanation suitable for a research audience. Preserve units, uncertainty, assumptions, and distinctions in the source.';
  return `For the selected paper(s)${paperTitle ? ` (focus: ${paperTitle})` : ''}, extract structured claims that appear in the supplied evidence only. ${styleInstruction} Return ONLY a JSON object with arrays findings, methods, limitations, conclusions. Each array item must be an object: {"text":"...","quote":"exact substring from evidence","page_number":N}. Do not invent quotes or page numbers. If evidence is insufficient for a field, use []. Do not claim scientific verification.`;
}

async function askStructuredExtraction(paperIds, paperTitle, explanationStyle) {
  const chat = await request('/chats', {});
  if (!chat?.id) throw new Error('Could not open a research chat for extraction.');
  const question = buildExtractionQuestion(paperTitle, explanationStyle);
  const result = await request('/ask', {
    question,
    chat_id: chat.id,
    paper_ids: paperIds,
    paper_task: 'summary',
    depth: 'detailed',
    use_web: false,
  });
  return result;
}

export async function runIntelligenceOnSelection(selectedIds) {
  assertSelectionLimit(selectedIds);
  const { dialog: modal, body } = dialog('Evidence-checked paper intelligence');
  const intro = el(
    'p',
    'Choose an explanation style. Both options keep claims tied to exact quotes and page numbers from your uploaded papers.',
    'notice',
  );
  const choices = el('div', null, 'explanation-style-choices');
  const simple = el('button', 'Simple explanations', 'secondary');
  const technical = el('button', 'Technical explanations', 'secondary');
  simple.type = 'button';
  technical.type = 'button';
  simple.setAttribute('aria-label', 'Choose Simple explanations');
  technical.setAttribute('aria-label', 'Choose Technical explanations');
  choices.append(simple, technical);
  body.replaceChildren(intro, choices);

  const startExtraction = async (explanationStyle) => {
    simple.disabled = true;
    technical.disabled = true;
    body.textContent =
      `Loading papers for ${explanationStyle} explanations and requesting evidence-checked extraction…`;
    const records = [];
    try {
      const papers = [];
      for (const id of selectedIds) {
        const p = await request('/papers/' + id);
        const pages = normalizePages(p);
        if (!pages.some((x) => x.text.trim())) {
          throw new Error(
            `“${p.title}” has no extractable text (missing, scanned, or inaccessible PDF).`,
          );
        }
        papers.push({ id: p.id, title: p.title, meta: p.metadata, pages });
      }

      for (const paper of papers) {
        body.textContent = `Extracting and validating “${paper.title}” (${explanationStyle})…`;
        const result = await askStructuredExtraction(
          [paper.id],
          paper.title,
          explanationStyle,
        );
        const model = parseStructuredJson(result.answer || '');
        const payload = extractionPayloadFromModel(model, {
          title: paper.title,
          authors: paper.meta?.authors,
          doi: paper.meta?.doi,
          abstract: paper.meta?.snippet,
        });
        if (
          !(
            payload.findings?.length ||
            payload.methods?.length ||
            payload.limitations?.length ||
            payload.conclusions?.length
          )
        ) {
          throw new Error(
            `No structured claims with page quotes were returned for “${paper.title}”.`,
          );
        }
        const report = validateExtraction(payload, paper.pages);
        records.push(report);
      }

      body.replaceChildren();
      body.append(el('p', `Explanation style: ${explanationStyle}.`, 'science-note'));
      for (const report of records) renderIntelligenceReport(body, report);
      if (records.length >= 2) {
        const cmp = comparePapers(records);
        body.append(el('h3', 'Structural comparison'));
        body.append(
          el(
            'p',
            `Compared ${cmp.papers.join(' · ')}. scientifically_verified=${cmp.scientifically_verified}.`,
            'notice',
          ),
        );
      }
    } catch (e) {
      body.textContent =
        e instanceof PaperSchemaError || e instanceof Error ? e.message : String(e);
    }
  };

  simple.addEventListener('click', () => startExtraction('simple'));
  technical.addEventListener('click', () => startExtraction('technical'));
}
export async function runGapFinderOnSelection(selectedIds) {
  assertSelectionLimit(selectedIds);
  const d = dialog('Research gap finder (selected library only)');
  d.body.textContent = 'Loading papers…';
  try {
    const papers = [];
    for (const id of selectedIds) {
      const p = await request('/papers/' + id);
      papers.push({ id: p.id, title: p.title, pages: normalizePages(p) });
    }
    if (papers.every((p) => !p.pages.some((x) => (x.text || '').trim()))) {
      throw new Error('Selected papers have no usable extracted text.');
    }

    const topicInput = el('input');
    topicInput.placeholder = 'Research topic or question';
    topicInput.value = '';
    topicInput.maxLength = 200;

    const go = el('button', 'Generate library-only candidates', 'secondary');
    go.type = 'button';
    go.onclick = () => {
      try {
        const topic =
          topicInput.value.trim() ||
          'Topic limited to selected library papers (not an external search)';
        const seeds = seedAuthorGapCandidatesFromPages(papers);
        if (!seeds.length) {
          throw new Error(
            'No author-stated future-work / open-question (or clear limitation) sentences found in extracted text.',
          );
        }
        const report = buildGapReport({
          topic,
          searched_sources: [],
          search_date: new Date().toISOString().slice(0, 10),
          queries: [],
          papers,
          candidates: seeds,
          inaccessible_sources: [],
        });
        report.scope = 'selected_library_only';
        report.novelty_assessment =
          'insufficient — no external literature search was performed';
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
        'This workflow only inspects papers already in your library. It does not search external catalogues and cannot support novelty claims. Coverage is recorded as insufficient for literature-wide assessment.',
        'notice',
      ),
      topicInput,
      go,
    );
  } catch (e) {
    d.body.textContent =
      e instanceof ResearchGapValidationError || e instanceof Error
        ? e.message
        : String(e);
  }
}

export { assessSearchCoverage };
