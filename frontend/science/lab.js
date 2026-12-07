import { advancedDefaults, advancedTitles } from './advanced-recipes.js';
import { csv } from './notebook.js';
import { mountPython } from './python-client.js';
import { mountViewer, mountLagrange } from './viewer.js';
import { recipe } from './recipes.js';
import { asteroidDates, asteroidDateRange, renderNASA, renderSpaceWeather } from './nasa-data.js';
import {
  validateTool,
  TOOL_ORIGIN,
} from '../../supabase/functions/_shared/science-tools.js';
const cleanups = new Map();
const titles = {
  ...advancedTitles,
  gaia: 'ESA Gaia DR3',
  esa: 'ESA XMM-Newton',
  simbad: 'SIMBAD',
  vizier: 'VizieR Gaia catalogue',
  exoplanets: 'NASA Exoplanet Archive',
  orbit: 'Orbit playground',
  hohmann: 'Hohmann transfer',
  rocket: 'Delta-v budget',
  spice: 'SPICE kernel query',
  horizons: 'JPL Horizons',
  mast: 'MAST archive',
  pds: 'Planetary Data System',
  asteroids: 'NASA Live Data · Asteroid approaches',
  weather: 'NASA / NOAA · Solar activity',
  'space-weather': 'NOAA · Space Weather Center',
  launches: 'Launch schedule',
  lagrange: 'Lagrange points',
  python: 'Python workspace',
  'mast-products': 'Observation products',
  dataset: 'Scientific dataset library',
  'research-studio': 'Literature & research-gap studio',
  'experiment-studio': 'Reproducible experiment runner',
};
const defaults = {
  ...advancedDefaults,
  gaia: { ra: 56.75, dec: 24.12, radius: 1 },
  esa: { ra: 83.633, dec: 22.0145, radius: 0.5 },
  simbad: { ra: 83.633, dec: 22.0145, radius: 0.02 },
  vizier: { ra: 56.75, dec: 24.12, radius: 0.1 },
  exoplanets: { query: 'Kepler-22' },
  orbit: { body: 'Earth', periapsis: 400, apoapsis: 1200, inclination: 51.6 },
  hohmann: { body: 'Earth', start: 400, end: 35786 },
  rocket: { isp: 320, wet: 10000, dry: 4000 },
  spice: { target: '301', observer: '399', epoch: '2026-01-01T00:00:00Z' },
  horizons: { target: '301', observer: '399', epoch: '2026-01-01T00:00:00Z' },
  mast: { ra: 83.633, dec: 22.0145, radius: 0.02 },
  pds: { query: 'Mars' },
  weather: {},
  'space-weather': {},
  launches: {},
  lagrange: { system: 'Earth–Moon' },
  python: {
    code: 'import numpy as np\nfrom astropy import units as u\n\n# Example: circular orbit speed at 400 km Earth altitude.\nmu = 398600.4418 * u.km**3 / u.s**2\nr = (6378.137 + 400) * u.km\nprint(np.sqrt(mu/r).to(u.km/u.s))\n',
  },
};
const labels = {
  start_date: 'Start date · UTC',
  end_date: 'End date · UTC',
  filename: 'Uploaded CSV filename',
  burns: 'Burns · m/s, comma separated',
  margin: 'Delta-v margin · %',
  minimum: 'Minimum period · days',
  maximum: 'Maximum period · days',
  duration: 'Transit duration · days',
  altitude: 'Initial altitude · km',
  days: 'Duration · days',
  ballistic: 'Mass / (Cd × area) · kg/m²',
  density: 'Initial atmospheric density · kg/m³',
  scale: 'Density scale height · km',
  body: 'Central body',
  start: 'Initial altitude · km',
  end: 'Final altitude · km',
  isp: 'Specific impulse · s',
  wet: 'Wet mass · kg',
  dry: 'Dry mass · kg',
  target: 'Target NAIF ID',
  observer: 'Observer NAIF ID',
  epoch: 'Epoch · UTC ISO 8601',
  ra: 'Right ascension · degrees',
  dec: 'Declination · degrees',
  radius: 'Cone radius · degrees',
  query: 'Dataset keywords',
  system: 'Two-body system',
};
function el(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}
function button(text, fn, primary = false) {
  const b = el('button', primary ? 'primary' : 'secondary', text);
  b.type = 'button';
  b.onclick = fn;
  return b;
}
function download(data, name, type = 'application/json') {
  const a = document.createElement('a'),
    url = URL.createObjectURL(
      new Blob(
        [typeof data === 'string' ? data : JSON.stringify(data, null, 2)],
        { type },
      ),
    );
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function link(url, text) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    const a = el('a', null, text);
    a.href = u.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  } catch {
    return null;
  }
}
function renderData(host, data) {
  host.replaceChildren();
  host.append(
    el(
      'p',
      'science-status',
      `${data.provider} · Retrieved ${data.retrieved_at}${data.cached ? ' · Cached (up to 5 min)' : ''}`,
    ),
    el('p', 'science-note', data.note),
  );
  const source = link(
    data.kind === 'asteroids' ? 'https://api.nasa.gov/' : data.source,
    data.kind === 'asteroids' ? 'NASA NeoWs source ↗' : 'Open source ↗',
  );
  if (source) host.append(source);
  if (data.sources?.cmes)
    host.append(
      link('https://ccmc.gsfc.nasa.gov/tools/DONKI/', 'NASA DONKI source ↗'),
    );
  if (data.warnings?.length)
    host.append(el('p', 'notice', data.warnings.join(' ')));
  host.append(
    button('Download result', () =>
      download(data, 'spacemind-' + data.kind + '.json'),
    ),
  );
  if (['asteroids', 'weather', 'space-weather'].includes(data.kind)) {
    if (Array.isArray(data.rows))
      host.append(
        button('Download CSV', () =>
          download(csv(data.rows), 'spacemind-asteroids.csv', 'text/csv'),
        ),
      );
    if(data.kind==='space-weather') renderSpaceWeather(host,data,{el,link}); else renderNASA(host, data, { el, link });
    return;
  }
  if (Array.isArray(data.rows)) {
    host.append(
      button('Download CSV', () =>
        download(csv(data.rows), 'spacemind-' + data.kind + '.csv', 'text/csv'),
      ),
    );
    if (data.kind === 'gaia' && data.rows.length > 1)
      host.append(
        button('Plot HR diagram', () => {
          const code = recipe('hrdiagram', {
            filename: 'spacemind-gaia.csv',
          }).replace(
            `data=Table.read("/work/spacemind-gaia.csv",format='ascii.csv')`,
            'import json\ndata=Table(rows=json.loads(' +
              JSON.stringify(JSON.stringify(data.rows)) +
              '))',
          );
          mountPython(host, code, {
            context: {
              kind: 'hrdiagram',
              provider: data.provider,
              source: data.source,
              retrieved_at: data.retrieved_at,
              note: data.note,
            },
          });
        }),
      );
    if (!data.rows.length) {
      host.append(
        el(
          'p',
          'muted',
          'No matching records were returned. Try a different query.',
        ),
      );
      return;
    }
    const scroll = el('div', 'science-table-scroll'),
      table = el('table', 'science-table');
    const keys = Object.keys(data.rows[0]).filter(
      (k) => !['files', 'labels', 'url'].includes(k),
    );
    const tr = el('tr');
    keys.forEach((k) => tr.append(el('th', null, k.replaceAll('_', ' '))));
    tr.append(el('th', null, 'Open'));
    const head = el('thead');
    head.append(tr);
    table.append(head);
    const tbody = el('tbody');
    for (const row of data.rows) {
      const r = el('tr');
      keys.forEach((k) => r.append(el('td', null, String(row[k] ?? '—'))));
      const action = el('td');
      if (data.kind === 'mast')
        action.append(
          button('Products', async () => {
            const resultHost = el('div');
            host.append(resultHost);
            await fetchData(resultHost, {
              kind: 'mast-products',
              params: { obsid: row.obsid },
            });
          }),
        );
      else {
        const a = link(row.url, 'Open ↗');
        if (a) action.append(a);
        for (const uri of [...(row.files || []), ...(row.labels || [])].slice(
          0,
          6,
        )) {
          const a = link(uri, 'File ↗');
          if (a) action.append(a);
        }
      }
      r.append(action);
      tbody.append(r);
    }
    table.append(tbody);
    scroll.append(table);
    host.append(scroll);
  } else {
    for (const [feed, rows] of Object.entries(data.rows || {})) {
      host.append(
        el('h4', null, feed),
        el('pre', 'science-json', JSON.stringify(rows, null, 2)),
      );
    }
  }
  if (data.raw) {
    const d = el('details'),
      summary = el('summary', null, 'Provider response and reference frame');
    d.append(summary, el('pre', 'science-json', data.raw));
    host.append(d);
  }
}
async function fetchData(host, tool, trigger) {
  if (host.getAttribute('aria-busy') === 'true') return;
  host.setAttribute('aria-live', 'polite');
  host.setAttribute('aria-busy', 'true');
  if (trigger) trigger.disabled = true;
  host.replaceChildren(
    el('p', 'pending', 'Querying the scientific data source…'),
  );
  try {
    const requestTool = tool.kind === 'space-weather' ? { kind: 'weather', params: {} } : tool;
    const data = await window.SpaceMindBackend.request('/space-data', {
      method: 'POST',
      body: JSON.stringify(requestTool),
    });
    if (tool.kind === 'space-weather') data.kind = 'space-weather';
    renderData(host, data);
  } catch (e) {
    host.replaceChildren(
      el('p', 'error', e.message),
      button('Retry', () => fetchData(host, tool, trigger)),
    );
  } finally {
    host.setAttribute('aria-busy', 'false');
    if (trigger) trigger.disabled = false;
  }
}

function mountExperimentStudio(host) {
  const panel=el('section','science-card');
  panel.append(el('p','science-note','Run deterministic, allow-listed calculations and save the complete manifest, inputs, outputs and checksum-backed artifact to a research project. This runner does not execute uploaded code or notebooks.'));
  const projects=el('select'); projects.setAttribute('aria-label','Research project');
  const operation=el('select'); operation.setAttribute('aria-label','Experiment operation');
  [['descriptive_statistics','Descriptive statistics'],['pearson_correlation','Pearson correlation'],['ordinary_least_squares','Ordinary least squares']].forEach(([v,t])=>{const o=el('option',null,t);o.value=v;operation.append(o);});
  const x=el('input');x.placeholder='X values, comma separated';x.setAttribute('aria-label','X numeric values');
  const y=el('input');y.placeholder='Y values, comma separated';y.setAttribute('aria-label','Y numeric values');
  const name=el('input');name.value='Untitled experiment';name.maxLength=200;name.setAttribute('aria-label','Experiment name');
  const run=button('Run experiment',execute,true),status=el('p','science-status','Loading research projects…'),output=el('pre','science-json');
  panel.append(name,projects,operation,x,y,run,status,output);
  host.append(panel);
  let current=null;
  function values(input) {
    const a=input.value.split(',').map(v=>Number(v.trim()));
    if(!a.length||a.some(v=>!Number.isFinite(v))) throw new Error('Enter finite numeric values separated by commas.');
    return a;
  }
  function stats(a) {
    const sorted=[...a].sort((m,n)=>m-n),mean=a.reduce((s,v)=>s+v,0)/a.length;
    const variance=a.reduce((s,v)=>s+(v-mean)**2,0)/a.length;
    return {count:a.length,mean,median:sorted.length%2?sorted[(sorted.length-1)/2]:(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2,minimum:sorted[0],maximum:sorted.at(-1),population_stddev:Math.sqrt(variance)};
  }
  function execute() {
    try {
      const xs=values(x),op=operation.value;
      let inputs={x:xs},result;
      if(op==='descriptive_statistics') result=stats(xs);
      else {
        const ys=values(y);
        if(xs.length!==ys.length||xs.length<2) throw new Error('X and Y must have the same length (at least two values).');
        inputs.y=ys;
        const mx=xs.reduce((s,v)=>s+v,0)/xs.length,my=ys.reduce((s,v)=>s+v,0)/ys.length;
        const xx=xs.reduce((s,v)=>s+(v-mx)**2,0),yy=ys.reduce((s,v)=>s+(v-my)**2,0),xy=xs.reduce((s,v,i)=>s+(v-mx)*(ys[i]-my),0);
        if(op==='pearson_correlation') { if(!xx||!yy) throw new Error('Correlation is undefined for constant input.'); result={pearson_r:xy/Math.sqrt(xx*yy),sample_count:xs.length}; }
        else { if(!xx) throw new Error('Regression requires varying X values.'); const slope=xy/xx,intercept=my-slope*mx;result={slope,intercept,r_squared:yy?Math.min(1,Math.max(0,xy*xy/(xx*yy))):1,sample_count:xs.length}; }
      }
      current={schema:'spacemind.experiment-manifest.v1',name:name.value.trim()||'Untitled experiment',operation:op,inputs,units:{},software:{engine:'SpaceMind deterministic browser runner',version:'1.0'},created_at:new Date().toISOString()};
      output.textContent=JSON.stringify({manifest:current,result},null,2);
      const save=button('Save reproducible run to project',async()=>{
        if(!projects.value){status.textContent='Create a research project first.';return;}
        save.disabled=true;
        try{const saved=await window.SpaceMindBackend.saveScienceExperiment(projects.value,current,result);status.textContent='Saved experiment '+saved.id+' · SHA-256 '+saved.sha256;await refreshRuns();}
        catch(e){status.textContent='Save failed: '+e.message;}
        finally{save.disabled=false;}
      });
      const actions=el('div','science-actions');actions.append(save,button('Download manifest + result',()=>download({manifest:current,result},'spacemind-experiment.json')));panel.append(actions);
      status.textContent='Calculation completed locally. Save it to preserve the reproducibility record.';
    } catch(e){status.textContent=e.message;}
  }
  async function refreshRuns(){
    if(!projects.value)return;
    try{
      const rows=await window.SpaceMindBackend.listScienceExperiments(projects.value);
      const history=el('div');
      history.append(el('h4',null,'Saved experiment history'));
      rows.forEach(row=>{
        const item=el('article','science-card');
        item.append(el('strong',null,row.title),el('p','science-note',new Date(row.created_at).toLocaleString()+' · SHA-256 '+row.sha256));
        item.append(button('Download & verify artifact',async()=>{
          try{
            const d=await window.SpaceMindBackend.downloadScienceExperiment(row.id);
            const url=URL.createObjectURL(d.file),a=el('a');a.href=url;a.download=d.fileName;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
            status.textContent='Artifact downloaded and SHA-256 verified against saved metadata.';
          }catch(e){status.textContent=e.message;}
        }));
        item.append(button('Rerun saved calculation',async()=>{
          try{
            const d=await window.SpaceMindBackend.downloadScienceExperiment(row.id);
            const saved=JSON.parse(await d.file.text()),m=saved.manifest,inputs=m.inputs||{};
            const xs=inputs.x,ys=inputs.y;
            if(!Array.isArray(xs)||xs.length<2||xs.some(v=>!Number.isFinite(v)))throw new Error('Saved X input is invalid.');
            let rerun;
            if(m.operation==='descriptive_statistics')rerun=stats(xs);
            else{
              if(!Array.isArray(ys)||ys.length!==xs.length||ys.some(v=>!Number.isFinite(v)))throw new Error('Saved Y input is invalid.');
              const mx=xs.reduce((s,v)=>s+v,0)/xs.length,my=ys.reduce((s,v)=>s+v,0)/ys.length;
              const xx=xs.reduce((s,v)=>s+(v-mx)**2,0),yy=ys.reduce((s,v)=>s+(v-my)**2,0),xy=xs.reduce((s,v,i)=>s+(v-mx)*(ys[i]-my),0);
              if(m.operation==='pearson_correlation'){if(!xx||!yy)throw new Error('Saved correlation is undefined.');rerun={pearson_r:xy/Math.sqrt(xx*yy),sample_count:xs.length};}
              else if(m.operation==='ordinary_least_squares'){if(!xx)throw new Error('Saved regression is undefined.');const slope=xy/xx,intercept=my-slope*mx;rerun={slope,intercept,r_squared:yy?Math.min(1,Math.max(0,xy*xy/(xx*yy))):1,sample_count:xs.length};}
              else throw new Error('Unsupported saved operation.');
            }
            const same=JSON.stringify(Object.keys(rerun).sort().map(k=>[k,rerun[k]]))===JSON.stringify(Object.keys(saved.result).sort().map(k=>[k,saved.result[k]]));
            status.textContent=same?'Rerun passed: recalculated result exactly matches the saved result.':'Rerun completed, but its result differs from the saved result.';
            output.textContent=JSON.stringify({manifest:m,saved_result:saved.result,rerun_result:rerun,match:same},null,2);
          }catch(e){status.textContent='Rerun failed: '+e.message;}
        }));
        history.append(item);
      });
      panel.querySelector('.science-history')?.remove();history.className='science-history';panel.append(history);
    }catch(e){status.textContent='Could not load experiment history: '+e.message;}
  }
  window.SpaceMindBackend.request('/projects').then(rows=>{
    projects.replaceChildren();
    (rows||[]).forEach(p=>{const o=el('option',null,p.name);o.value=p.id;projects.append(o);});
    status.textContent=rows?.length?'Select a project and run an experiment.':'Create a research project in the Projects area before saving runs.';
    refreshRuns();
  }).catch(e=>{status.textContent='Could not load projects: '+e.message;});
  projects.onchange=refreshRuns;
}
function mountResearchStudio(host) {
  const panel = el('section', 'science-card');
  panel.append(
    el('p', 'science-note', 'Search scholarly literature, inspect abstracts and source provenance, save relevant papers, and draft traceable research-gap hypotheses. A gap hypothesis is not proof of novelty; verify it against full papers and broader literature.'),
  );
  const query = el('input');
  query.type = 'search';
  query.maxLength = 100;
  query.placeholder = 'e.g. exoplanet atmospheric retrieval with JWST';
  query.setAttribute('aria-label', 'Literature search query');
  const source = el('select');
  source.setAttribute('aria-label', 'Literature source');
  [['scholar','Semantic Scholar'],['ads','NASA ADS']].forEach(([value,label]) => {
    const option = el('option', null, label); option.value = value; source.append(option);
  });
  const search = button('Search literature', runSearch, true);
  const status = el('p', 'science-status', 'Search up to 20 records per request.');
  status.setAttribute('role','status');
  const results = el('div');
  const gaps = el('div');
  panel.append(query, source, search, status, results, gaps);
  host.append(panel);
  let latest = [];
  async function runSearch() {
    const q = query.value.trim();
    if (q.length < 2) { status.textContent = 'Enter at least two characters.'; return; }
    search.disabled = true; results.replaceChildren(); gaps.replaceChildren();
    status.textContent = 'Searching literature sources…';
    try {
      const data = await window.SpaceMindBackend.request('/discovery', {
        method: 'POST', body: JSON.stringify({kind: source.value, query: q}),
      });
      latest = Array.isArray(data.papers) ? data.papers : [];
      status.textContent = `${latest.length} records · ${data.source || source.options[source.selectedIndex].text} · retrieved ${new Date().toISOString()}`;
      if (data.warnings?.length) status.append(el('span','notice',' ' + data.warnings.join(' ')));
      if (!latest.length) results.append(el('p','muted','No papers returned. Try another query or source.'));
      latest.forEach((paper,index) => {
        const item = el('article','science-card');
        item.append(el('h4',null,paper.title || 'Untitled paper'));
        item.append(el('p','science-note',[paper.year,paper.authors?.slice(0,5).join(', ')].filter(Boolean).join(' · ')));
        if (paper.snippet) item.append(el('p',null,paper.snippet.slice(0,1800)));
        const actions = el('div','science-actions');
        if (paper.url) { const a=link(paper.url,'Open source ↗'); if(a) actions.append(a); }
        actions.append(button('Save paper',async()=>{
          try {
            await window.SpaceMindBackend.request('/papers',{method:'POST',body:JSON.stringify({
              title:paper.title || 'Untitled paper',
              metadata:{authors:paper.authors||[],year:paper.year||null,url:paper.url||null,doi:paper.doi||null,arxiv_id:paper.arxiv_id||null,origin:paper.origin||source.value,abstract:paper.snippet||''},
              pages:[],
            })});
            status.textContent='Paper metadata saved to your private library. Full text has not been imported.';
          } catch(error) { status.textContent='Could not save paper: '+error.message; }
        }));
        item.append(actions); results.append(item);
      });
      if (latest.length) {
        const make = button('Draft research-gap hypotheses from these abstracts', draftGaps);
        gaps.append(make);
      }
    } catch(error) {
      status.textContent='Literature search failed: '+error.message;
    } finally { search.disabled=false; }
  }
  function draftGaps() {
    gaps.replaceChildren(el('h4',null,'Evidence review · candidate hypotheses'));
    const corpus=latest.map(p=>String(p.snippet||'')).join(' ').toLowerCase();
    const patterns=[
      ['limited sample','Small sample sizes may limit generalization. Look for studies explicitly identifying sample-size constraints.'],
      ['future work','Authors identify future work; compare these statements across the retrieved papers.'],
      ['uncertainty','Measurement or model uncertainty may be a cross-paper limitation. Check methods and uncertainty budgets.'],
      ['not well understood','The retrieved abstracts indicate an area described as incompletely understood; inspect full-text evidence.'],
      ['however','Contrasting results may exist. Compare methods, datasets, and assumptions before classifying a contradiction.'],
    ];
    const found=patterns.filter(([term])=>corpus.includes(term));
    const list=found.length?found:patterns.slice(0,3);
    list.forEach(([term,description])=>{
      const box=el('article','science-card');
      box.append(el('strong',null,'Candidate theme: '+term),el('p',null,description));
      box.append(el('p','science-note','Evidence basis: retrieved abstracts only. This is a lead for human review, not an AI-verified research gap.'));
      gaps.append(box);
    });
    gaps.append(button('Download evidence review JSON',()=>download({
      schema:'spacemind.gap-review.v1',topic:query.value.trim(),generated_at:new Date().toISOString(),
      source:source.value,records:latest.map(p=>({title:p.title,year:p.year,url:p.url,abstract_excerpt:p.snippet})),
      candidate_themes:list.map(([theme,description])=>({theme,description,evidence_level:'abstract_only',requires_full_text_review:true})),
      limitations:['Abstract-only review','No novelty guarantee','No causal contradiction determination','Provider coverage is incomplete'],
    },'spacemind-research-gap-review.json')));
  }
}
function mountDatasetLibrary(host) {
  const panel = el('section', 'science-card');
  panel.append(el('p', 'science-note', 'Store CSV, JSON, Excel and FITS source files privately. CSV and JSON receive an immediate browser-side quality report; Excel and FITS are retained with checksums for analysis in the Python workspace.'));
  const file = el('input');
  file.type = 'file';
  file.accept = '.csv,.json,.xlsx,.fits,.fit,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/fits';
  file.setAttribute('aria-label', 'Choose a scientific dataset');
  const analysis = el('div','science-results');
  const inspect = button('Inspect selected CSV / JSON', async () => {
    const selected=file.files?.[0];
    if(!selected){status.textContent='Choose a file to inspect.';return;}
    if(selected.size>20*1024*1024){status.textContent='File exceeds 20 MiB.';return;}
    try {
      let rows=[];
      if(selected.name.toLowerCase().endsWith('.json')){
        const parsed=JSON.parse(await selected.text());
        rows=Array.isArray(parsed)?parsed:(Array.isArray(parsed.data)?parsed.data:null);
        if(!rows||rows.some(r=>!r||typeof r!=='object'||Array.isArray(r)))throw new Error('JSON must contain an array of row objects (or a data array).');
      } else if(selected.name.toLowerCase().endsWith('.csv')) {
        const text=await selected.text();
        const parseLine=line=>{const out=[];let value='',quoted=false;for(let i=0;i<line.length;i++){const ch=line[i];if(ch==='"'&&quoted&&line[i+1]==='"'){value+='"';i++;}else if(ch==='"')quoted=!quoted;else if(ch===','&&!quoted){out.push(value);value='';}else value+=ch;}out.push(value);if(quoted)throw new Error('CSV contains an unclosed quoted field.');return out;};
        const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(line=>line.length);
        if(!lines.length)throw new Error('CSV is empty.');
        const headers=parseLine(lines[0]).map(v=>v.trim());
        if(!headers.length||headers.some(v=>!v)||new Set(headers).size!==headers.length)throw new Error('CSV headers must be non-empty and unique.');
        if(lines.length>100001||headers.length>500)throw new Error('CSV exceeds the 100,000-row or 500-column inspection limit.');
        rows=lines.slice(1).map((line,index)=>{const cells=parseLine(line);if(cells.length!==headers.length)throw new Error('Row '+(index+2)+' has '+cells.length+' cells; expected '+headers.length+'.');return Object.fromEntries(headers.map((h,i)=>[h,cells[i]]));});
      } else throw new Error('Browser inspection currently supports CSV and JSON. XLSX and FITS are saved with checksums; use Python workspace for scientific analysis.');
      if(rows.length>100000)throw new Error('Dataset exceeds 100,000 rows.');
      const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))];
      const report={row_count:rows.length,column_count:keys.length,columns:keys.map(key=>{
        const values=rows.map(r=>r[key]),present=values.filter(v=>v!==null&&v!==undefined&&String(v).trim()!=='');
        const numeric=present.map(v=>Number(v)).filter(Number.isFinite);
        return {name:key,missing:values.length-present.length,numeric_count:numeric.length,mean:numeric.length?numeric.reduce((s,v)=>s+v,0)/numeric.length:null,minimum:numeric.length?Math.min(...numeric):null,maximum:numeric.length?Math.max(...numeric):null};
      })};
      analysis.replaceChildren(el('h4',null,'Dataset quality and numeric summary'),el('pre','science-json',JSON.stringify(report,null,2)),button('Download inspection report',()=>download(report,'spacemind-dataset-inspection.json')));
      status.textContent='Inspected '+rows.length+' rows and '+keys.length+' columns. This is a basic quality summary, not domain-specific validation.';
    } catch(error){analysis.replaceChildren(el('p','error',error.message));}
  });
  const status = el('p', 'science-status', 'Choose a dataset to save it to your private library.');
  status.setAttribute('role', 'status');
  const list = el('div');
  async function refresh() {
    list.replaceChildren(el('p', 'pending', 'Loading your saved datasets…'));
    const items = await window.SpaceMindBackend.listScienceDatasets();
    list.replaceChildren();
    if (!items.length) list.append(el('p', 'muted', 'No saved datasets yet.'));
    for (const item of items) {
      const card = el('article', 'resource-card');
      card.append(
        el('h4', null, item.file_name),
        el('p', 'science-note', item.format.toUpperCase() + ' · ' + item.size_bytes.toLocaleString() + ' bytes · ' + new Date(item.created_at).toLocaleString()),
        el('p', 'science-note', 'SHA-256: ' + item.sha256),
        button('Download', async () => {
          const result = await window.SpaceMindBackend.downloadScienceDataset(item.id);
          const url = URL.createObjectURL(result.file);
          const a = el('a'); a.href = url; a.download = result.fileName; a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }),
        button('Delete', async () => {
          if (!confirm('Permanently delete ' + item.file_name + ' from your private library?')) return;
          await window.SpaceMindBackend.deleteScienceDataset(item.id);
          await refresh();
        }),
      );
      list.append(card);
    }
  }
  const save = button('Save dataset privately', async () => {
    if (!file.files?.[0]) { status.textContent = 'Choose a file first.'; return; }
    save.disabled = true;
    try {
      const result = await window.SpaceMindBackend.saveScienceDataset(file.files[0]);
      status.textContent = 'Saved privately: ' + result.file_name + ' · SHA-256 ' + result.sha256;
      file.value = '';
      await refresh();
    } catch (error) {
      status.textContent = error.message || 'Dataset upload failed.';
    } finally { save.disabled = false; }
  }, true);
  panel.append(file, inspect, save, status, analysis, button('Refresh library', () => refresh().catch(e => { status.textContent = e.message; })), list);
  host.append(panel);
  refresh().catch(e => { status.textContent = e.message; });
}

export function mountTool(host, input, { live = false, saved = true } = {}) {
  let tool;
  try {
    tool = ['dataset', 'research-studio', 'experiment-studio'].includes(input?.kind) ? { kind: input.kind, params: {} } : validateTool(input);
  } catch {
    host.append(
      el(
        'p',
        'error',
        'This saved tool request is invalid. Open Mission lab to start a new calculation.',
      ),
    );
    return;
  }
  const card = el('section', 'science-card');
  card.append(
    el('p', 'eyebrow', 'RESEARCH TOOL'),
    el('h3', null, titles[tool.kind]),
  );
  host.append(card);
  const disposers = [];
  card.append(
    el(
      'p',
      'science-note',
      (saved
        ? 'Original tool inputs are saved with this conversation. '
        : 'Mission lab inputs are temporary. ') +
        'Python output and uploaded files are temporary; download results you want to keep.',
    ),
  );
  if (tool.kind === 'hohmann') {
    card.append(
      el(
        'p',
        'science-note',
        'Coplanar transfer between circular orbits. The full transfer ellipse and endpoint circles are shown; the transfer takes half a period. Interplanetary examples omit planetary escape/capture and launch-window phasing.',
      ),
    );
    disposers.push(
      mountViewer(card, {
        body: tool.params.body,
        periapsis: Math.min(tool.params.start, tool.params.end),
        apoapsis: Math.max(tool.params.start, tool.params.end),
        inclination: 0,
        transfer: true,
      }),
    );
  }
  if (tool.kind === 'orbit') {
    disposers.push(mountViewer(card, tool.params));
    const details = el('details'),
      summary = el('summary', null, 'Verify the original orbit in Python');
    details.append(summary);
    card.append(details);
    disposers.push(
      mountPython(details, recipe('orbit', tool.params), { context: tool }),
    );
  } else if (tool.kind === 'dataset') {
    mountDatasetLibrary(card);
  } else if (tool.kind === 'research-studio') {
    mountResearchStudio(card);
  } else if (tool.kind === 'experiment-studio') {
    mountExperimentStudio(card);
  } else if (tool.kind === 'lagrange')
    disposers.push(mountLagrange(card, tool.params.system));
  else if (
    [
      'hohmann',
      'rocket',
      'spice',
      'python',
      ...Object.keys(advancedDefaults),
    ].includes(tool.kind)
  ) {
    if (tool.kind === 'spice') {
      card.append(
        el(
          'p',
          'notice',
          'Experimental browser SPICE. Upload matching .bsp and .tls kernels before running. Accuracy and available epochs depend on those kernels.',
        ),
      );
      const a = link(
        'https://naif.jpl.nasa.gov/naif/data.html',
        'NASA kernel archive ↗',
      );
      card.append(a);
    }
    disposers.push(
      mountPython(
        card,
        tool.kind === 'python'
          ? tool.params.code
          : recipe(tool.kind, tool.params),
        {
          auto: live && ['hohmann', 'rocket'].includes(tool.kind),
          context: tool,
        },
      ),
    );
  } else {
    const result = el('div', 'science-results');
    const fetchButton = button(
      'Fetch data',
      () => fetchData(result, tool, fetchButton),
      true,
    );
    card.append(fetchButton, result);
    if (live) fetchData(result, tool, fetchButton);
  }
  cleanups.set(card, () => disposers.forEach((fn) => fn?.()));
}
new MutationObserver(() => {
  for (const [card, dispose] of cleanups)
    if (!card.isConnected) {
      dispose();
      cleanups.delete(card);
    }
}).observe(document.documentElement, { childList: true, subtree: true });
function openLab(initialKind) {
  let dialog = document.getElementById('scienceDialog');
  if (dialog) {
    if (titles[initialKind]) {
      const select = dialog.querySelector('select[aria-label="Research tool"]');
      select.value = initialKind;
      select.onchange();
    }
    dialog.showModal();
    return;
  }
  dialog = el('dialog', 'science-dialog');
  dialog.id = 'scienceDialog';
  const heading = el('div', 'dialog-heading');
  heading.append(
    el('h2', null, 'Mission lab'),
    button('Close', () => dialog.close()),
  );
  const body = el('div', 'science-lab-body'),
    select = el('select');
  select.setAttribute('aria-label', 'Research tool');
  Object.entries(titles)
    .filter(([k]) => !['mast-products','research-studio','experiment-studio'].includes(k))
    .forEach(([k, t]) => {
      const o = el('option', null, t);
      o.value = k;
      select.append(o);
    });
  for (const [kind,title] of [['research-studio','Literature & research-gap studio'],['experiment-studio','Reproducible experiment runner']]) { const o=el('option',null,title); o.value=kind; select.append(o); }
  const form = el('form'),
    fields = el('div', 'science-fields'),
    output = el('div'),
    notice = el(
      'p',
      'science-note',
      'Editable examples. Set the inputs for your own research before running.',
    );
  const datePresets = el('div', 'science-actions science-date-presets'),
    dateStatus = el('p', 'science-status');
  datePresets.setAttribute('role', 'group');
  datePresets.setAttribute('aria-label', 'Asteroid date presets, starting today UTC');
  dateStatus.id = 'science-date-status';
  dateStatus.setAttribute('role', 'status');
  dateStatus.setAttribute('aria-live', 'polite');
  dateStatus.setAttribute('aria-atomic', 'true');
  let values = {}, dateInputs = {};
  const presetButtons = new Map();
  function syncDates() {
    const range = asteroidDateRange(values);
    const start = dateInputs.start_date, end = dateInputs.end_date;
    end.min = range.max_end_date ? values.start_date : '';
    end.max = range.max_end_date;
    start.setAttribute('aria-invalid', String(!range.max_end_date));
    end.setAttribute('aria-invalid', String(!range.valid));
    end.setCustomValidity(range.valid ? '' : range.message);
    dateStatus.textContent = range.message;
    dateStatus.className = 'science-status' + (range.valid ? '' : ' error');
    open.disabled = !range.valid;
    for (const [days, b] of presetButtons) {
      const preset = asteroidDates(new Date(), days);
      b.setAttribute('aria-pressed', String(
        values.start_date === preset.start_date && values.end_date === preset.end_date,
      ));
    }
  }
  for (const [days, title] of [[1, 'Today'], [3, 'Next 3 days'], [7, 'Next 7 days']]) {
    const b = button(title, () => {
      values = asteroidDates(new Date(), days);
      for (const [key, input] of Object.entries(dateInputs)) input.value = values[key];
      output.replaceChildren();
      syncDates();
    });
    presetButtons.set(days, b);
    datePresets.append(b);
  }
  function update() {
    output.replaceChildren();
    fields.replaceChildren();
    dateInputs = {};
    const isAsteroids = select.value === 'asteroids';
    fields.classList.toggle('science-date-fields', isAsteroids);
    datePresets.hidden = dateStatus.hidden = !isAsteroids;
    open.disabled = false;
    values =
      select.value === 'asteroids'
        ? asteroidDates()
        : { ...defaults[select.value] };
    notice.textContent =
      select.value === 'asteroids'
        ? 'NASA Live Data · Select up to seven calendar days, including both dates. Dates are UTC. These are catalogue forecasts, not live tracking.'
        : select.value === 'weather'
          ? 'NASA DONKI coronal mass ejections and NOAA solar flares, Kp and alerts. Source observations may lag; this is research data.'
          : 'Editable examples. Set the inputs for your own research before running.';
    open.textContent = ['asteroids', 'weather', 'space-weather'].includes(select.value)
      ? 'Fetch NASA / NOAA data'
      : 'Open tool';
    if (['orbit', 'python', 'dataset', 'research-studio'].includes(select.value)) return;
    for (const [key, value] of Object.entries(values)) {
      const label = el('label', null, labels[key] || key);
      let input;
      if (key === 'body' || key === 'system') {
        input = el('select');
        (key === 'body'
          ? ['Earth', 'Moon', 'Mars', 'Sun']
          : ['Earth–Moon', 'Sun–Earth']
        ).forEach((v) => {
          const o = el('option', null, v);
          o.value = v;
          input.append(o);
        });
      } else {
        input = el('input');
        input.type = key.endsWith('_date')
          ? 'date'
          : typeof value === 'number'
            ? 'number'
            : 'text';
        if (typeof value === 'number') input.step = 'any';
      }
      input.value = value;
      input.required = true;
      input.oninput = () => {
        values[key] = typeof value === 'number' ? Number(input.value) : input.value;
        if (isAsteroids) {
          output.replaceChildren();
          syncDates();
        }
      };
      if (isAsteroids) {
        dateInputs[key] = input;
        input.setAttribute('aria-describedby', dateStatus.id);
      }
      label.append(input);
      fields.append(label);
    }
    if (isAsteroids) syncDates();
  }
  const open = el('button', 'primary', 'Open tool');
  open.type = 'submit';
  const shortcuts = el('div', 'science-actions');
  for (const [kind, title] of [
    ['asteroids', 'NASA Live Data'],
    ['space-weather', 'Space Weather Center'],
  ]) {
    shortcuts.append(
      button(title, () => {
        select.value = kind;
        update();
      }),
    );
  }
  open.classList.add('science-open-tool');
  form.append(shortcuts, select, notice, datePresets, fields, dateStatus, open);
  body.append(form, output);
  dialog.append(heading, body);
  document.body.append(dialog);
  select.onchange = update;
  form.onsubmit = (e) => {
    e.preventDefault();
    if (select.value === 'asteroids' && !asteroidDateRange(values).valid) {
      syncDates();
      return;
    }
    output.replaceChildren();
    try {
      mountTool(output, ['dataset', 'research-studio', 'experiment-studio'].includes(select.value) ? { kind: select.value, params: {} } : validateTool({ kind: select.value, params: values }), {
        saved: false,
        live: ['asteroids', 'weather', 'space-weather'].includes(select.value),
      });
    } catch (err) {
      output.append(el('p', 'error', err.message));
    }
  };
  dialog.addEventListener('close', () => {
    output.replaceChildren();
    dialog.remove();
  });
  if (titles[initialKind]) select.value = initialKind;
  update();
  dialog.showModal();
}
window.SpaceMindScience = { mountTool, open: openLab, origin: TOOL_ORIGIN };
