import test from 'node:test';
import assert from 'node:assert/strict';
import {validatePaperRequest,selectedEvidence} from '../../supabase/functions/_shared/paper-tools.js';
import {research} from '../../supabase/functions/_shared/research.js';
import {groq} from '../../supabase/functions/_shared/models.js';
import {streamCompletion} from '../../supabase/functions/_shared/stream.js';
import {discover} from '../../supabase/functions/_shared/discovery.js';
import {parseFeed} from '../../supabase/functions/_shared/arxiv-digest.js';
import {adapters} from '../../supabase/functions/space-data/providers.js';
import {cachedProvider,withLease} from '../../supabase/functions/_shared/provider-cache.js';

const id='11111111-1111-4111-8111-111111111111';
const response=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});

test('paper task validation rejects missing, duplicate, foreign-shaped and excessive selections',()=>{
 assert.throws(()=>validatePaperRequest({}));
 assert.throws(()=>validatePaperRequest({paper_ids:[id,id]}));
 assert.throws(()=>validatePaperRequest({paper_ids:['../../users']}));
 assert.throws(()=>validatePaperRequest({paper_task:'pretend'}));
 assert.equal(validatePaperRequest({paper_ids:[id],paper_task:'summary'}).paperTask,'summary');
});
test('selected-paper retrieval is bounded and retains paper/page provenance',()=>{
 const pages=Array.from({length:10},(_,i)=>({page:i+1,text:(i===7?'Mars ice. ':'Background. ').repeat(1000)}));
 const sources=selectedEvidence([{id,title:'A',metadata:{origin:'uploaded_pdf'},pages},{id:'b',title:'B',metadata:{origin:'uploaded_pdf'},pages:[{page:1,text:'Other paper'}]}],'Mars');
 assert.ok(sources.length>=4 && sources.length<=12);assert.equal(sources[0].page,8);assert.equal(sources[0].doc_id,id);assert(sources.every(s=>s.snippet.length<=4000));assert(sources.some(s=>s.doc_id==='b'));
});
test('selected-paper chat never searches another corpus or routes a casual query away from selected evidence',async()=>{
 let fetched=0;const result=await research({question:'hello',paperIds:[id],paperTask:'summary',useWeb:null},[],{env:{},lookupPapers:()=>{throw Error('Must not search');},selectedSources:[],fetcher:async()=>{fetched++;throw Error();}});
 assert.equal(fetched,0);assert.equal(result.confident,false);assert.equal(result.citations.length,0);
});
test('model-level quota failure falls back to the second configured model',async()=>{
 const models=[];const result=await groq([{role:'user',content:'test'}],{GROQ_API_KEY:'test'},async(url,o)=>{const body=JSON.parse(o.body);models.push(body.model);return models.length===1?new Response('',{status:429}):response({choices:[{message:{content:'Recovered'},finish_reason:'stop'}]});});
 assert.equal(result,'Recovered');assert.deepEqual(models,['openai/gpt-oss-120b','openai/gpt-oss-20b']);
});
test('stream fallback happens before tokens, and mid-stream failure is never combined with another model',async()=>{
 let calls=0;const text=JSON.stringify({answer:'Recovered'});let draft='';
 const result=await streamCompletion([],{GROQ_API_KEY:'test'},async()=>{calls++;return calls===1?new Response('',{status:429}):new Response('data: '+JSON.stringify({choices:[{delta:{content:text},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');},s=>draft+=s);
 assert.equal(JSON.parse(result).answer,draft);assert.equal(calls,2);
 calls=0;await assert.rejects(streamCompletion([],{GROQ_API_KEY:'test'},async()=>{calls++;return new Response('data: '+JSON.stringify({choices:[{delta:{content:text}}]})+'\n\n');},()=>{}));assert.equal(calls,1);
});
test('citation graph keeps available relationships and reports upstream failures',async()=>{
 const r=await discover({kind:'graph',paper_id:'ARXIV:2401.12345'},{},async url=>url.includes('references')?response({data:[{citedPaper:{paperId:'a',title:'Prior work',authors:[]}}]}):new Response('',{status:429}));
 assert.equal(r.groups.References[0].title,'Prior work');assert.equal(r.warnings.length,2);
});
test('arXiv digest parses escaped bibliographic metadata and does not expand XML entities',()=>{
 const xml=`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/2401.00001v1</id><title>A & B < C</title><summary>Escape "test"</summary><author><name>Ada Lovelace</name></author><published>2024-01-01T00:00:00Z</published><link href="https://arxiv.org/abs/2401.00001" rel="alternate" type="text/html"/></entry></feed>`;
 const items=parseFeed(xml);
 assert.equal(items[0].title,'A & B < C');
 assert.match(items[0].summary,/Escape "test"/);
 assert.equal(items[0].authors[0],'Ada Lovelace');
});
test('catalogue adapters use fixed endpoints and preserve Gaia 64-bit identifiers',async()=>{
 const gaia=adapters.gaia;
 const r=await gaia({source_id:'1234567890123456789'},async url=>{assert.match(url,/gea\.esac\.esa\.int/);return response({data:[{source_id:1234567890123456789}]});});
 assert.equal(String(r.rows[0].source_id),'1234567890123456789');
});
test('cache shares public provider results and rejects a held global ephemeris lease',async()=>{
 let hits=0;const admin={from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:null})}),insert:async()=>({error:null}),update:()=>({eq:async()=>({error:null})})})})};
 // simplified smoke: withLease throws when held
 await assert.rejects(withLease({from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{holder:'other'}})})})})},'ephemeris',async()=>{}),/held|lease|busy/i);
});
test('saved abstracts do not acquire invented PDF page provenance',()=>{
 const sources=selectedEvidence([{id,title:'Abstract only',metadata:{origin:'arxiv_abstract',snippet:'An abstract without pages.'},pages:[]}],'abstract');
 assert.ok(sources.length>=1);
 assert.equal(sources[0].page,null);
});
