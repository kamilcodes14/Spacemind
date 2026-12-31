import {renderStudy,attachRun,clearDraft} from './study-desk.js';
import {addToReview,renderReview,review} from './evidence-review.js';
import {
  runIntelligenceOnSelection,
  runGapFinderOnSelection,
} from './paper-science-workflows.js';
import { mountProjects, chooseProjectForExecution } from './projects.js';
import { extractPaperPDF } from './pdf-extract.js';
import { createWorker } from 'tesseract.js';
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
  extractPaperPDF(file, {
    ...options,
    getDocument,
    parserVersion: version,
    createOCRWorker:
      options.createOCRWorker ??
      (({ onProgress } = {}) =>
        createWorker('eng', 1, {
          workerPath: '/assets/tesseract/worker.min.js',
          langPath: '/assets/tesseract/lang',
          corePath: '/assets/tesseract/core',
          gzip: true,
          logger: (details) => onProgress?.(details),
        })),
  });
function selectedNotice() {
  const n = document.getElementById('paperSelection');
  if (n)
    n.textContent = state.selected.length
      ? `${state.selected.length} selected paper(s) · ${state.task}. Clear selection to search all sources.`
      : '';
}
async function saveSource(source) {
  await request('/papers', {
    title: (source.title || source.source_file || 'Research source').slice(
      0,
      500,
    ),
    metadata: source,
    pages: [{ page: source.page || 1, text: source.snippet || '' }],
  });
  window.SpaceMindUI.toast('Saved to your papers.');
}
function graphView(source, groups) {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 760 420');
  svg.setAttribute('role', 'img');
  svg.setAttribute(
    'aria-label',
    'Citation network: references point outward, citing papers point inward, related papers have dashed links.',
  );
  const add = (tag, attrs, text) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (text) n.textContent = text;
    svg.append(n);
    return n;
  };
  const center = { x: 380, y: 205 };
  const nodes = [];
  for (const [group, items] of Object.entries(groups)) {
    const side = group === 'References' ? 0 : group === 'Cited by' ? 1 : 2;
    items.slice(0, 4).forEach((p, i) =>
      nodes.push({
        ...p,
        group,
        x: side === 0 ? 135 : side === 1 ? 625 : 100 + i * 185,
        y: side === 2 ? 365 : 55 + i * 78,
      }),
    );
  }
  for (const n of nodes) {
    const incoming = n.group === 'Cited by';
    const x1 = incoming ? n.x : center.x,
      y1 = incoming ? n.y : center.y,
      x2 = incoming ? center.x : n.x,
      y2 = incoming ? center.y : n.y;
    add('line', {
      x1,
      y1,
      x2,
      y2,
      stroke: n.group === 'Related papers' ? '#8596b3' : '#b9a3ee',
      'stroke-dasharray': n.group === 'Related papers' ? '5 4' : 'none',
      'stroke-width': 1.5,
    });
    if (n.group !== 'Related papers') {
      const angle = Math.atan2(y2 - y1, x2 - x1),
        x = x1 + (x2 - x1) * 0.66,
        y = y1 + (y2 - y1) * 0.66;
      add('path', {
        d: `M ${x - 7 * Math.cos(angle - 0.5)} ${y - 7 * Math.sin(angle - 0.5)} L ${x} ${y} L ${x - 7 * Math.cos(angle + 0.5)} ${y - 7 * Math.sin(angle + 0.5)}`,
        fill: 'none',
        stroke: '#b9a3ee',
        'stroke-width': 2,
      });
    }
  }
  for (const n of [
    ...nodes,
    {
      ...center,
      title: source.title || source.source_file || 'Selected paper',
      group: 'Selected paper',
    },
  ]) {
    add('rect', {
      x: n.x - 83,
      y: n.y - 21,
      width: 166,
      height: 42,
      rx: 8,
      fill: n.group === 'Selected paper' ? '#382d54' : '#121d2e',
      stroke: '#627391',
    });
    add(
      'text',
      {
        x: n.x,
        y: n.y + 4,
        'text-anchor': 'middle',
        fill: '#e3e8f1',
        'font-size': 10,
      },
      n.title.slice(0, 27),
    );
  }
  add(
    'text',
    {
      x: 135,
      y: 18,
      fill: '#b9c6dc',
      'text-anchor': 'middle',
      'font-size': 12,
    },
    'References',
  );
  add(
    'text',
    {
      x: 625,
      y: 18,
      fill: '#b9c6dc',
      'text-anchor': 'middle',
      'font-size': 12,
    },
    'Cited by',
  );
  if(groups['Related papers'])add(
    'text',
    {
      x: 380,
      y: 410,
      fill: '#b9c6dc',
      'text-anchor': 'middle',
      'font-size': 12,
    },
    'Related papers (similarity, not a citation)',
  );
  svg.style.width = '100%';
  return svg;
}
async function graph(source) {
 const doi = source.doi?.replace(/^https?:\/\/(?:dx\.)?doi.org\//i,'').trim();
 const bibcode=source.bibcode || source.url?.match(/^https:\/\/ui\.adsabs\.harvard\.edu\/abs\/([^/]+)/i)?.[1];
 const shared=doi?'DOI:'+doi:source.arxiv_id?'ARXIV:'+source.arxiv_id:null;
 const ids={ads:bibcode?'BIBCODE:'+bibcode:shared,opencitations:doi?'DOI:'+doi:null,scholar:source.paperId||shared};
 if(!ids.ads&&!ids.scholar)throw Error('Choose a paper with an ADS record, DOI, arXiv or Semantic Scholar ID.');
 const d=dialog('Citation graph and related papers');
 const provider=el('select'), output=el('div');
 provider.setAttribute('aria-label','Citation source');
 for(const [value,label] of [['ads','NASA ADS'],['opencitations','OpenCitations'],['scholar','Semantic Scholar (optional)']]){
  const option=el('option',label+(ids[value]?'':value==='opencitations'?' · DOI required':' · ID required'));
  option.value=value;
  option.disabled=!ids[value];
  provider.append(option);
 }
 provider.value=source.paperId||!ids.ads?'scholar':'ads';
 d.body.append(el('h3',source.title||source.source_file||shared),provider,output);
 let sequence=0;
 async function load(){
  const version=++sequence, key=provider.value, label=provider.selectedOptions[0].textContent;
  const status=el('p','Loading '+label+'…','notice');
  status.setAttribute('role','status');
  output.replaceChildren(status);
  try{
   const data=await request('/discovery',{kind:'graph',provider:key,paper_id:ids[key]});
   if(version!==sequence||!d.dialog.open)return;
   if((data.source||'scholar')!==key)throw Error('The source changed. Retry this lookup.');
   const groups=['References','Cited by','Related papers'].filter(k=>data.groups[k]).map(k=>[k,data.groups[k]]);
   status.textContent=groups.length?label+' · '+(data.cached?'Cached':'Live')+' · '+groups.map(([k,v])=>k+' '+v.length).join(' · '):label+' · Unavailable';
   if(data.related_method && data.groups['Related papers'])output.append(el('p',data.related_method,'notice'));
   for(const message of data.warnings)output.append(el('p',message,'notice'));
   output.append(el('p',key==='opencitations'?'Up to 20 DOI links per direction from OpenCitations. Paper details from NASA ADS when available. Select NASA ADS for related papers.':'Up to 20 papers per group. Dashed links show similarity only.', 'notice'));
   if(groups.some(([,items])=>items.length))output.append(graphView(source,data.groups));
   const sections=el('div');
   const tabs=el('div');
   Object.assign(tabs.style,{display:'flex',flexWrap:'wrap',gap:'6px'});
   const controls=[];
   function display(group,items){
    controls.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.group===group)));
    sections.replaceChildren(el('h3',group));
    renderPapers(sections,items,label+' · '+group);
   }
   for(const [group,items] of groups){
    const b=button(group+' ('+items.length+')',()=>display(group,items));
    b.dataset.group=group; controls.push(b);tabs.append(b);
   }
   output.append(tabs,sections);
   const first=groups.find(([,v])=>v.length)||groups[0];
   if(first)display(...first);
   if(data.warnings.length||data.fallback)output.append(button('Retry lookup',load));
  }catch(e){
   if(version!==sequence||!d.dialog.open)return;
   status.textContent=label+' · '+e.message;
   output.append(button('Retry lookup',load));
  }
 }
 provider.onchange=load;
 await load();
}
function dialog(title) {
  const d = el('dialog', null, 'research-dialog'),
    h = el('div', null, 'dialog-heading'),
    body = el('div', null, 'research-body');
  h.append(
    el('h2', title),
    button('Close', () => d.close()),
  );
  d.append(h, body);
  document.body.append(d);
  d.addEventListener('close', () => d.remove());
  d.showModal();
  return { dialog: d, body };
}
function renderPapers(host, items, source='Citation graph') {
  if (!items.length) host.append(el('p', 'No records returned.'));
  for (const p of items) {
    const card = el('article', null, 'resource-card');
    if(p.identifier_only){
      card.append(link(p.url,p.title),el('p','OpenCitations · DOI only'),button('Citations / related',()=>graph(p)));
      host.append(card);
      continue;
    }
    card.append(
      link(p.url, p.title || 'Paper'),
      ...(p.archive_url && p.archive_url !== p.url
        ? [link(p.archive_url, ' · OpenAlex record')]
        : []),
      el(
        'p',
        [p.year, (p.authors || []).join(', ')].filter(Boolean).join(' · '),
      ),
      el(
        'p',
        [p.doi && 'DOI ' + p.doi, p.arxiv_id && 'arXiv ' + p.arxiv_id]
          .filter(Boolean)
          .join(' · '),
      ),
      el('p', p.snippet || 'Abstract unavailable.'),
      ...(!p.url ? [el('p', 'No paper link supplied.')] : []),
      button('Save paper', () => saveSource(p)),
      button('Citations / related', () => graph(p)),
    );
    const add=button('Add to evidence review',()=>{add.textContent=addToReview(p,source)});
    card.append(add);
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
    const ocrPages = p.metadata?.ocr?.pages;
    const ocrNotice = Array.isArray(ocrPages)
      ? ocrPages.length
        ? `Local English OCR was applied to pages ${ocrPages.join(', ')}; verify equations, symbols, tables, and numbers against the original.`
        : 'No pages were recorded as OCR-processed.'
      : 'OCR provenance is not recorded for this saved source; scanned content may be missing.';
    d.body.append(
      el('h3', p.title),
      el(
        'p',
        `Extracted text preserves available symbols and some column spacing, but equations, table structure and reading order may still be ambiguous. ${ocrNotice} Check the original PDF before citing.`,
        'notice',
      ),
    );
    if (p.metadata?.url)
      d.body.append(link(p.metadata.url, 'Open original source ↗'));
    const pages = Array.isArray(p.pages) ? p.pages : [],
      choose = el('select'),
      text = el('pre', null, 'paper-extracted-text');
    choose.setAttribute('aria-label', 'Extracted page');
    pages.forEach((page, i) => {
      const option = el(
        'option',
        p.metadata?.origin === 'uploaded_pdf'
          ? `Page ${page.page}`
          : `Saved excerpt ${i + 1}`,
      );
      option.value = i;
      choose.append(option);
    });
    choose.onchange = () =>
      (text.textContent =
        pages[Number(choose.value)]?.text || 'No text extracted on this page.');
    const addPage=button('Add excerpt to evidence review',()=>{
      const page=pages[Number(choose.value)];
      if(!page?.text?.trim())throw Error('This excerpt has no text to review.');
      const m=p.metadata||{};
      const source='My papers · '+choose.selectedOptions[0].textContent+
        (page.text.length>12000?' · first 12,000 characters':'');
      addPage.textContent=addToReview({title:p.title,authors:Array.isArray(m.authors)?m.authors:[],year:m.year,doi:m.doi,arxiv_id:m.arxiv_id,url:m.url,snippet:page.text.slice(0,12000)},source);
    });
    d.body.append(choose, addPage, text);
    choose.onchange();
  } catch (e) {
    d.body.textContent = e.message;
  }
}
async function open(initialTab = 'papers', purpose = '') {
  if (!window.SpaceMindBackend)
    throw Error('The paper workspace requires the hosted account service.');
  const d = dialog('Your research library'),
    nav = el('div', null, 'science-actions'),
    content = el('div');
  d.body.append(nav, content);
  d.dialog.addEventListener('cancel', (e) => {
    if (
      hasUnsavedNotes() &&
      !confirm('Discard unsaved paper notes or collection changes?')
    )
      e.preventDefault();
  });
  d.dialog.querySelector('.dialog-heading button').onclick = () => {
    if (
      !hasUnsavedNotes() ||
      confirm('Discard unsaved paper notes or collection changes?')
    )
      d.dialog.close();
  };
  let viewVersion = 0;
  const hasUnsavedNotes = () =>
    [...content.querySelectorAll('[data-saved]')].some(
      (n) => n.value !== n.dataset.saved,
    );
  async function show(tab) {
    if (
      hasUnsavedNotes() &&
      !confirm('Discard unsaved paper notes or collection changes?')
    )
      return;
    const version = ++viewVersion;
    content.replaceChildren(el('p', 'Loading…'));
    try {
      if(tab==='study'){
        renderStudy(content,{el,button,link,search:async terms=>{
          await show('discover');
          const input=content.querySelector('[aria-label="Paper search"]');
          if(input){input.value=terms;input.dispatchEvent(new Event('input'));input.focus()}
        }})
      }else if(tab==='review'){renderReview(content,{el,button,link})} else if (tab === 'projects') {
        const projectHost = el('div');
        content.replaceChildren(projectHost);
        await mountProjects(projectHost, {
          readPaper: viewPaper,
          openChat: async (id) => {
            if (hasUnsavedNotes() && !confirm('Discard unsaved project notes?'))
              return;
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
        if (purpose === 'evidence') content.append(el('p', 'Select one or more papers below, then choose Evidence-checked intelligence. Upload a PDF if your library is empty.', 'notice'));
        const upload = el('input');
        upload.type = 'file';
        upload.accept = '.pdf,application/pdf';
        upload.setAttribute('aria-label', 'Upload a paper PDF');
        const status = el('p', null, 'notice');
        status.setAttribute('role', 'status');
        const progress = el('progress');
        progress.hidden = true;
        progress.setAttribute('aria-label', 'PDF extraction progress');
        let uploadController;
        const cancelUpload = button('Cancel reading', () =>
          uploadController?.abort(),
        );
        cancelUpload.hidden = true;
        d.dialog.addEventListener('close', () => uploadController?.abort(), {
          once: true,
        });
        upload.onchange = async () => {
          if (!upload.files[0]) return;
          upload.disabled = true;
          uploadController = new AbortController();
          cancelUpload.hidden = false;
          progress.hidden = false;
          try {
            const paper = await extractPDF(upload.files[0], {
              signal: uploadController.signal,
              onProgress: (p) => {
                status.textContent =
                  p.stage === 'ocr'
                    ? `Recognizing scanned content on page ${p.page} of ${p.total}…${
                        p.status === 'recognizing text' &&
                        Number.isFinite(p.progress)
                          ? ` ${Math.round(p.progress * 100)}%`
                          : ''
                      }`
                    : p.total
                      ? `Reading page ${p.page} of ${p.total}…`
                      : 'Reading PDF…';
                if (p.total) {
                  progress.max = p.total;
                  progress.value = p.page;
                }
              },
            });
            if (version !== viewVersion || !d.dialog.open) return;
            const duplicate = papers.find(
              (p) =>
                p.metadata?.content_sha256 === paper.metadata.content_sha256,
            );
            if (duplicate) {
              status.textContent = `This exact PDF is already saved as “${duplicate.title}”. Its notes and collection were preserved.`;
              return;
            }
            cancelUpload.hidden = true;
            status.textContent = 'Saving extracted text privately…';
            await request('/papers', paper);
            if (version === viewVersion && d.dialog.open) await show('papers');
          } catch (e) {
            if (version === viewVersion)
              status.textContent =
                e.name === 'AbortError'
                  ? 'PDF reading cancelled. Nothing was saved.'
                  : e.message;
          } finally {
            upload.disabled = false;
            cancelUpload.hidden = true;
            progress.hidden = true;
            upload.value = '';
          }
        };
        content.append(
          upload,
          el(
            'p',
            'PDF text is saved privately to your account. Up to 20 MB / 100 pages; image-dominant pages are OCR-processed locally in your browser. OCR may misread equations, symbols, tables, and numbers. Spatial gaps may preserve columns as tabs, but check extracted content and layout against the original.',
            'science-note',
          ),
          status,
          progress,
          cancelUpload,
        );
        const collection = el('input');
        collection.placeholder = 'New collection name';
        collection.maxLength = 100;
        collection.setAttribute('aria-label', 'New collection name');
        content.append(
          collection,
          button('Create collection', async () => {
            if (!collection.value.trim()) return;
            await request('/collections', { name: collection.value.trim() });
            await show('papers');
          }),
        );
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
        const tasks = el('select');
        tasks.setAttribute('aria-label', 'Paper research task');
        for (const [value, name] of Object.entries({
          chat: 'Chat with selection',
          summary: 'Summarize',
          compare: 'Compare papers',
          literature: 'Literature review',
          problems: 'Open problems',
          equations: 'Extract equations',
          tables: 'Extract tables',
        })) {
          const o = el('option', name);
          o.value = value;
          tasks.append(o);
        }
        tasks.value = state.task;
        content.append(
          tasks,
          button('Use selected papers', () => {
            if (!state.selected.length)
              throw Error('Select at least one paper.');
            if (tasks.value === 'compare' && state.selected.length < 2)
              throw Error('Select two papers to compare.');
            state.task = tasks.value;
            selectedNotice();
            d.dialog.close();
            window.SpaceMindUI.prepare(
              `Please ${tasks.options[tasks.selectedIndex].text.toLowerCase()} using my selected papers.`,
            );
          }),
          button('Clear selection', () => {
            state.selected = [];
            state.task = 'chat';
            selectedNotice();
            show('papers');
          }),
          button('Evidence-checked intelligence', () =>
            runIntelligenceOnSelection([...state.selected]),
          ),
          button('Research gap finder', () =>
            runGapFinderOnSelection([...state.selected]),
          ),
        );
        const list = el('div');
        content.append(list);
        function draw() {
          list.replaceChildren();
          for (const p of papers.filter(
            (p) => !filter.value || p.collection_id === filter.value,
          )) {
            const card = el('article', null, 'resource-card'),
              label = el('label'),
              check = el('input');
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
            const move = el('select');
            move.setAttribute('aria-label', 'Collection for ' + p.title);
            const none = el('option', 'Unfiled');
            none.value = '';
            move.append(none);
            collections.forEach((c) => {
              const o = el('option', c.name);
              o.value = c.id;
              move.append(o);
            });
            move.value = p.collection_id || '';
            const notes = el('textarea');
            notes.value = p.notes;
            notes.maxLength = 20000;
            notes.placeholder = 'Notes for this paper';
            notes.setAttribute('aria-label', 'Notes for ' + p.title);
            notes.dataset.saved = notes.value;
            move.dataset.saved = move.value;
            const limits = el(
              'p',
              (p.metadata?.extraction_warnings || []).join(' '),
              'notice',
            );
            card.append(
              label,
              limits,
              move,
              notes,
              button('Read extracted text', () => viewPaper(p.id)),
              button('Export BibTeX', () =>
                window.SpaceMindCitations.download(
                  [{ ...p.metadata, title: p.title, doc_id: p.id }],
                  'bibtex',
                ),
              ),
              button('Export APA', () =>
                window.SpaceMindCitations.download(
                  [{ ...p.metadata, title: p.title, doc_id: p.id }],
                  'apa',
                ),
              ),
              button('Save notes / collection', async () => {
                const savedNotes = notes.value,
                  savedCollection = move.value;
                await request(
                  '/papers/' + p.id,
                  { notes: savedNotes, collection_id: savedCollection },
                  'PATCH',
                );
                notes.dataset.saved = savedNotes;
                move.dataset.saved = savedCollection;
                window.SpaceMindUI.toast('Saved.');
              }),
              button('Citations / related', () => graph(p.metadata)),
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
            list.append(
              el('p', 'Upload a PDF or save a source from a research answer.'),
            );
        }
        filter.onchange = () => {
          if (hasUnsavedNotes() && !confirm('Discard unsaved paper edits?'))
            return;
          draw();
        };
        draw();
      } else if (tab === 'discover') {
        content.replaceChildren();
        const form = el('form'),
          q = el('input'),
          provider = el('select'),
          results = el('div');
        q.placeholder = 'Search astronomy papers';
        q.required = true;
        q.maxLength = 100;
        q.setAttribute('aria-label', 'Paper search');
        for (const [v, t] of [
          ['arxiv', 'arXiv'],
          ['scholar', 'Semantic Scholar'],
          ['ads', 'NASA ADS'],
          ['openalex', 'OpenAlex'],
        ]) {
          const o = el('option', t);
          o.value = v;
          provider.append(o);
        }
        provider.setAttribute('aria-label', 'Paper archive');
        const submit = el('button', 'Search', 'primary');
        form.append(q, provider, submit);
        content.append(form, results);
        const labels = Object.fromEntries(
          [...provider.options].map((o) => [o.value, o.textContent]),
        );
        labels.imported_corpus = 'Imported SpaceMind library';
        results.setAttribute('role', 'status');
        results.style.overflowWrap = 'anywhere';
        form.style.flexWrap = 'wrap';
        q.minLength = 2;
        let generation = 0;
        provider.onchange = q.oninput = () => {
          generation++;
          submit.disabled = false;
          results.replaceChildren();
        };
        form.onsubmit = async (e) => {
          e.preventDefault();
          const kind = provider.value,
            query = q.value.trim(),
            id = ++generation;
          const current = () =>
            id === generation &&
            version === viewVersion &&
            provider.value === kind &&
            q.value.trim() === query &&
            d.dialog.open;
          submit.disabled = true;
          results.textContent = 'Searching ' + labels[kind] + '…';
          try {
            const data = await request('/discovery', { kind, query });
            if (!current()) return;
            if (data.requested_source && data.requested_source !== kind)
              throw Error('Archive mismatch. Please search again.');
            const actual = data.source || kind;
            const imported = actual === 'imported_corpus';
            const status = imported
              ? 'Imported'
              : data.cached
                ? 'Cached'
                : 'Live';
            results.replaceChildren(
              el(
                'p',
                labels[actual] +
                  ' · ' +
                  status +
                  ' · ' +
                  query +
                  (actual !== kind ? ' · Fallback for ' + labels[kind] : '') +
                  (data.retrieved_at
                    ? ' · ' + new Date(data.retrieved_at).toLocaleString()
                    : ''),
              ),
            );
            if(data.ordering==='citationCount')results.append(el('p','Semantic Scholar · Ordered by citation count','notice'));
            for (const warning of data.warnings || [])
              results.append(el('p', warning, 'notice'));
            if(actual!==kind&&['ads','scholar'].includes(kind)){
              const archive=kind==='ads'?'https://ui.adsabs.harvard.edu/search/q=':'https://www.semanticscholar.org/search?q=';
              results.append(link(archive+encodeURIComponent(query),'Open this search on '+labels[kind]+' ↗'));
            }
            if (data.papers.length) renderPapers(results, data.papers, [labels[actual],status,query,data.retrieved_at].filter(Boolean).join(' · '));
            else
              results.append(
                el(
                  'p',
                  imported
                    ? 'No imported matches. Live search was unavailable.'
                    : 'No matches in ' + labels[actual] + '.',
                ),
              );
          } catch (e) {
            if (current())
              results.textContent = labels[kind] + ' · ' + e.message;
          } finally {
            if (current()) submit.disabled = false;
          }
        };
      } else {
        const [topics, alerts] = await Promise.all([
          request('/topics'),
          request('/alerts'),
        ]);
        if (version !== viewVersion) return;
        content.replaceChildren();
        content.append(
          el(
            'p',
            'Follow a topic for daily in-app alerts from newly imported arXiv abstracts. New subscriptions start with future imports.',
            'notice',
          ),
        );
        const input = el('input');
        input.placeholder = 'e.g. exoplanet atmosphere';
        input.maxLength = 100;
        input.setAttribute('aria-label', 'Topic to follow');
        content.append(
          input,
          button('Follow topic', async () => {
            if (input.value.trim().length < 2) return;
            await request('/topics', { topic: input.value.trim() });
            await show('digest');
          }),
        );
        for (const t of topics)
          content.append(
            button('Unfollow ' + t.topic, async () => {
              await request('/topics/' + t.id, undefined, 'DELETE');
              await show('digest');
            }),
          );
        for (const a of alerts) {
          const row = el('article', null, 'resource-card');
          row.append(
            link(a.url, a.title),
            el('p', a.created_at),
            button(a.seen ? 'Read' : 'Mark read', async () => {
              await request('/alerts/' + a.id, { seen: true }, 'PATCH');
              await show('digest');
            }),
          );
          content.append(row);
        }
        if (!alerts.length) content.append(el('p', 'No new-paper alerts yet.'));
      }
    } catch (e) {
      if (version === viewVersion) content.textContent = e.message;
    }
  }
  for (const [key, label] of [
    ['papers', 'My papers'],
    ['discover', 'Discover'],
    ['review','Evidence review'],
    ['study','Research notebook'],
    ['digest', 'Daily digest'],
    ['projects', 'Projects'],
  ])
    nav.append(button(label, () => show(key)));
  await show(['papers', 'discover', 'digest', 'projects'].includes(initialTab) ? initialTab : 'papers');
}
window.SpaceMindPapers = {
  attachRun,
  saveExecution: chooseProjectForExecution,
  open,
  openGap: () => runGapFinderOnSelection([...state.selected]),
  openEvidence: () => state.selected.length ? runIntelligenceOnSelection([...state.selected]) : open('papers', 'evidence'),
  saveSource,
  graph,
  selection: () => ({ paper_ids: [...state.selected], paper_task: state.task }),
  reset: (clearStudy=true) => {
    if(clearStudy){review.length=0;clearDraft()}
    state.selected = [];
    state.task = 'chat';
    selectedNotice();
  },
};
