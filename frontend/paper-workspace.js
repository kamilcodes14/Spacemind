import { runIntelligenceOnSelection, runGapFinderOnSelection } from './paper-science-workflows.js';
import { mountProjects, chooseProjectForExecution } from './projects.js';
import { extractPaperPDF } from './pdf-extract.js';
import { getDocument, GlobalWorkerOptions, version } from 'pdfjs-dist';
GlobalWorkerOptions.workerSrc = '/assets/pdf.worker.mjs';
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
function link(url, title) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return el('span', title);
    const a = el('a', title);
    a.href = u.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  } catch {
    return el('span', title);
  }
}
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
  const d = el('dialog', null, 'research-dialog'),
    h = el('div', null, 'dialog-heading'),
    body = el('div', null, 'research-body');
  h.append(el('h2', title), button('Close', () => d.close()));
  d.append(h, body);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return { dialog: d, body };
}
function renderPapers(host, items) {
  if (!items.length) host.append(el('p', 'No records returned.'));
  for (const p of items) {
    const card = el('article', null, 'resource-card');
    card.append(
      link(p.url, p.title || 'Paper'),
      el('p', [p.year, (p.authors || []).join(', ')].filter(Boolean).join(' · ')),
      el('p', p.snippet || ''),
      button('Save paper', () => saveSource(p)),
      button('Citations / related', () => graph(p)),
    );
    host.append(card);
  }
}
async function viewPaper(id) {
  const d = dialog('Saved paper · extracted text');
  d.body.textContent = 'Loading saved text…';
  try {
    const p = await request('/papers/' + id);
    if (!d.dialog.open) return;
    d.body.replaceChildren();
    d.body.append(
      el('h3', p.title),
      el(
        'p',
        'Extracted text may lose mathematical symbols, reading order and table columns. Compare it with the original PDF before citing.',
        'notice',
      ),
    );
    if (p.metadata?.url) d.body.append(link(p.metadata.url, 'Open original source ↗'));
    const pages = Array.isArray(p.pages) ? p.pages : [],
      choose = el('select'),
      text = el('pre', null, 'paper-extracted-text');
    choose.setAttribute('aria-label', 'Extracted page');
    pages.forEach((page, i) => {
      const option = el(
        'option',
        p.metadata?.origin === 'uploaded_pdf' ? `Page ${page.page}` : `Saved excerpt ${i + 1}`,
      );
      option.value = i;
      choose.append(option);
    });
    choose.onchange = () =>
      (text.textContent = pages[Number(choose.value)]?.text || 'No text extracted on this page.');
    d.body.append(choose, text);
    choose.onchange();
  } catch (e) {
    d.body.textContent = e.message;
  }
}
async function graph(source) {
  const id = source.arxiv_id
    ? 'ARXIV:' + source.arxiv_id
    : source.doi
      ? 'DOI:' + source.doi
      : source.paperId || null;
  if (!id)
    throw Error('This source has no supported paper identifier. Use Discover to find its record.');
  const d = dialog('Citation graph and related papers');
  d.body.textContent = 'Loading references, citations and related papers…';
  try {
    const result = await request('/discovery', { kind: 'graph', paper_id: id });
    d.body.replaceChildren();
    d.body.append(el('p', 'Citation graph loaded.', 'notice'));
    for (const [group, items] of Object.entries(result.groups || {})) {
      d.body.append(el('h3', group));
      renderPapers(d.body, items);
    }
  } catch (e) {
    d.body.textContent = e.message;
  }
}
async function open() {
  if (!window.SpaceMindBackend)
    throw Error('The paper workspace requires the hosted account service.');
  const d = dialog('Your research library'),
    nav = el('div', null, 'science-actions'),
    content = el('div');
  d.body.append(nav, content);
  let viewVersion = 0;
  const hasUnsavedNotes = () =>
    [...content.querySelectorAll('[data-saved]')].some((n) => n.value !== n.dataset.saved);
  async function show(tab) {
    if (hasUnsavedNotes() && !confirm('Discard unsaved paper notes or collection changes?')) return;
    const version = ++viewVersion;
    content.replaceChildren(el('p', 'Loading…'));
    try {
      if (tab === 'projects') {
        const projectHost = el('div');
        content.replaceChildren(projectHost);
        await mountProjects(projectHost, {
          readPaper: viewPaper,
          openChat: async (id) => {
            await window.SpaceMindUI.openChat(id);
            d.dialog.close();
          },
        });
      } else if (tab === 'papers') {
        const [papers, collections] = await Promise.all([
          request('/papers'),
          request('/collections'),
        ]);
        if (version !== viewVersion) return;
        content.replaceChildren();
        const upload = el('input');
        upload.type = 'file';
        upload.accept = '.pdf,application/pdf';
        content.append(
          upload,
          el(
            'p',
            'PDF text is saved privately to your account. Up to 20 MB / 100 pages; scanned pages need OCR.',
            'science-note',
          ),
        );
        upload.onchange = async () => {
          if (!upload.files[0]) return;
          try {
            const paper = await extractPDF(upload.files[0]);
            await request('/papers', paper);
            await show('papers');
          } catch (e) {
            window.SpaceMindUI?.toast(e.message);
          }
        };
        const filter = el('select');
        filter.setAttribute('aria-label', 'Filter by collection');
        const all = el('option', 'All papers');
        all.value = '';
        filter.append(all);
        for (const c of collections) {
          const o = el('option', c.name);
          o.value = c.id;
          filter.append(o);
        }
        content.append(filter);
        content.append(
          button('Clear selection', () => {
            state.selected = [];
            state.task = 'chat';
            selectedNotice();
            show('papers');
          }),
          button('Evidence-checked intelligence', () => runIntelligenceOnSelection(state.selected)),
          button('Research gap finder', () => runGapFinderOnSelection(state.selected)),
        );
        const list = el('div');
        content.append(list);
        function draw() {
          list.replaceChildren();
          for (const p of papers.filter((p) => !filter.value || p.collection_id === filter.value)) {
            const card = el('article', null, 'resource-card');
            const label = el('label');
            const check = el('input');
            check.type = 'checkbox';
            check.checked = state.selected.includes(p.id);
            check.onchange = () => {
              if (check.checked && state.selected.length >= 6) {
                check.checked = false;
                return window.SpaceMindUI.toast('Select up to six papers.');
              }
              state.selected = check.checked
                ? [...state.selected, p.id]
                : state.selected.filter((x) => x !== p.id);
              selectedNotice();
            };
            label.append(check, document.createTextNode(p.title));
            card.append(
              label,
              button('Read extracted text', () => viewPaper(p.id)),
              button('Delete paper', async () => {
                if (!confirm('Delete this saved paper and its notes?')) return;
                await request('/papers/' + p.id, undefined, 'DELETE');
                state.selected = state.selected.filter((x) => x !== p.id);
                selectedNotice();
                await show('papers');
              }),
            );
            list.append(card);
          }
          if (!papers.length)
            list.append(el('p', 'Upload a PDF or save a source from a research answer.'));
        }
        filter.onchange = draw;
        draw();
      } else {
        content.replaceChildren(el('p', 'Use Discover and Daily digest from the full library build.'));
      }
    } catch (e) {
      if (version === viewVersion) content.textContent = e.message;
    }
  }
  for (const [key, label] of [
    ['papers', 'My papers'],
    ['discover', 'Discover'],
    ['digest', 'Daily digest'],
    ['projects', 'Projects'],
  ])
    nav.append(button(label, () => show(key)));
  await show('papers');
}
window.SpaceMindPapers = {
  saveExecution: chooseProjectForExecution,
  open,
  saveSource,
  graph,
  selection: () => ({ paper_ids: [...state.selected], paper_task: state.task }),
  reset: () => {
    state.selected = [];
    state.task = 'chat';
    selectedNotice();
  },
};
