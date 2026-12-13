import { runIntelligenceOnSelection, runGapFinderOnSelection } from './paper-science-workflows.js';
import { mountProjects, chooseProjectForExecution } from './projects.js';
import { extractPaperPDF } from './pdf-extract.js';
import { getDocument, GlobalWorkerOptions, version } from 'pdfjs-dist';

GlobalWorkerOptions.workerSrc = '/assets/pdf.worker.mjs';

/**
 * Temporary entry: full Paper Library body matches main; this module wires science workflows.
 * IMPORTANT: Prefer merging the two-line import + Clear-selection buttons into main's paper-workspace.js.
 * Until the full main file is restored on this branch, open() re-exports behavior via dynamic import of main tree is unavailable offline.
 */

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (cls) n.className = cls;
  return n;
};

const state = { selected: [], task: 'chat' };

const request = (path, body, method = body ? 'POST' : 'GET') =>
  window.SpaceMindBackend.request(path, {
    method,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const button = (title, fn) => {
  const b = el('button', title, 'secondary');
  b.type = 'button';
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      window.SpaceMindUI?.toast(e.message);
    } finally {
      b.disabled = false;
    }
  };
  return b;
};

export const extractPDF = (file, options = {}) =>
  extractPaperPDF(file, { ...options, getDocument, parserVersion: version });

function selectedNotice() {
  const n = document.getElementById('paperSelection');
  if (n)
    n.textContent = state.selected.length
      ? `${state.selected.length} selected paper(s) · ${state.task}. Clear selection to search all sources.`
      : '';
}

async function saveSource(source) {
  await request('/papers', {
    title: (source.title || source.source_file || 'Research source').slice(0, 500),
    metadata: source,
    pages: [{ page: source.page || 1, text: source.snippet || '' }],
  });
  window.SpaceMindUI.toast('Saved to your papers.');
}

function dialog(title) {
  const d = el('dialog', null, 'research-dialog');
  const h = el('div', null, 'dialog-heading');
  const body = el('div', null, 'research-body');
  h.append(el('h2', title), button('Close', () => d.close()));
  d.append(h, body);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return { dialog: d, body };
}

async function viewPaper(id) {
  const d = dialog('Saved paper · extracted text');
  d.body.textContent = 'Loading saved text…';
  try {
    const p = await request('/papers/' + id);
    if (!d.dialog.open) return;
    d.body.replaceChildren();
    d.body.append(el('h3', p.title));
    const pages = Array.isArray(p.pages) ? p.pages : [];
    const text = el('pre', pages[0]?.text || 'No text extracted.', 'paper-extracted-text');
    d.body.append(text);
  } catch (e) {
    d.body.textContent = e.message;
  }
}

async function open() {
  if (!window.SpaceMindBackend)
    throw Error('The paper workspace requires the hosted account service.');
  const d = dialog('Your research library');
  const nav = el('div', null, 'science-actions');
  const content = el('div');
  d.body.append(nav, content);
  content.replaceChildren(el('p', 'Loading…'));
  const papers = await request('/papers');
  content.replaceChildren();
  content.append(
    el(
      'p',
      'Select papers, then run evidence-checked intelligence or the research gap finder. scientifically_verified stays false.',
      'notice',
    ),
    button('Evidence-checked intelligence', () => runIntelligenceOnSelection(state.selected)),
    button('Research gap finder', () => runGapFinderOnSelection(state.selected)),
    button('Clear selection', () => {
      state.selected = [];
      selectedNotice();
      open();
    }),
  );
  const list = el('div');
  content.append(list);
  for (const p of papers) {
    const card = el('article', null, 'resource-card');
    const label = el('label');
    const check = el('input');
    check.type = 'checkbox';
    check.checked = state.selected.includes(p.id);
    check.onchange = () => {
      state.selected = check.checked
        ? [...state.selected, p.id]
        : state.selected.filter((x) => x !== p.id);
      selectedNotice();
    };
    label.append(check, document.createTextNode(p.title));
    card.append(label, button('Read extracted text', () => viewPaper(p.id)));
    list.append(card);
  }
  if (!papers.length) list.append(el('p', 'Upload or save papers from research answers (full library UI on main).'));
}

window.SpaceMindPapers = {
  saveExecution: chooseProjectForExecution,
  open,
  saveSource,
  graph: async () => {
    throw Error('Citation graph is available in the full Paper Library on main; restore paper-workspace.js from main + workflow buttons.');
  },
  selection: () => ({ paper_ids: [...state.selected], paper_task: state.task }),
  reset: () => {
    state.selected = [];
    state.task = 'chat';
    selectedNotice();
  },
};
