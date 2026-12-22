import test from 'node:test';
import assert from 'node:assert/strict';
import {rerankSources,verifyClaims,answerClaims} from '../../supabase/functions/_shared/evidence.js';
import {partialAnswer,streamCompletion} from '../../supabase/functions/_shared/stream.js';
import {readResearchStream} from '../../frontend/research-stream.js';
const sources=[{source_file:'Mars',snippet:'Mars has polar ice. Its atmosphere is thin.',url:'https://nasa.gov/mars'},{source_file:'Sun',snippet:'The Sun is a star.',url:'https://nasa.gov/sun'}];
const complete=object=>async()=>JSON.stringify(object);
test('reranking promotes query-relevant evidence and fails safely on invalid indices',async()=>{
 const good=await rerankSources('Sun',sources,{env:{},complete:complete({ranking:[{index:1,relevance:.95},{index:0,relevance:.1}]})});assert.equal(good.sources[0].source_file,'Sun');assert.equal(good.degraded,false);
 const bad=await rerankSources('Sun',sources,{env:{},complete:complete({ranking:[{index:99,relevance:1}]})});assert.equal(bad.degraded,true);assert.deepEqual(bad.sources,sources);
});
test('verification accepts only direct quotes from the actually cited source',async()=>{
 const answer='Mars has polar ice [1]. The Sun is a star [2].';assert.equal(answerClaims(answer).length,2);
 const r=await verifyClaims(answer,sources,complete({claims:[{id:0,status:'supported',evidence:[{citation:1,quote:'Mars has polar ice'}]},{id:1,status:'supported',evidence:[{citation:2,quote:'Invented supporting quote'}]}]}));assert.equal(r.claims[0].status,'supported');assert.equal(r.claims[1].status,'unsupported');assert.equal(r.claims[1].evidence.length,0);
});
test('missing and duplicate verification rows fail closed',async()=>{
 for(const claims of [[],[{id:0,status:'supported'},{id:0,status:'supported'}]]){const r=await verifyClaims('Mars ice [1]. Sun star [2].',sources,complete({claims}));assert.equal(r.complete,false);assert(r.claims.every(c=>c.status==='unverified'));}
});
test('out-of-range citations cannot become supported',async()=>{const r=await verifyClaims('Mars has cities [99].',sources,complete({claims:[{id:0,status:'supported',evidence:[{citation:1,quote:'Mars has polar ice'}]}]}));assert.equal(r.claims[0].status,'unsupported');});
test('all sentences and citations on either side of punctuation stay attached',()=>{
 const claims=answerClaims('Mars has polar ice. [1] The Sun is a star [2]. This is uncertain.');
 assert.equal(claims.length,3);assert.deepEqual(claims.map(c=>c.citations),[[1],[2],[]]);
});
test('deterministic evidence validation rejects polarity, entity-order and unit mismatches',async()=>{
 const cases=[
  ['Mars does not have polar ice [1].',sources[0],'Mars has polar ice'],
  ['Mars has a thin atmosphere [1].',{snippet:'Mars has a thick atmosphere.'},'Mars has a thick atmosphere.'],
  ['Mars orbits Earth [1].',{snippet:'Earth orbits Mars.'},'Earth orbits Mars.'],
  ['The radius is 12.4 m [1].',{snippet:'The radius is 12.4 km.'},'The radius is 12.4 km.'],
  ['The radius is 12.4 ± 0.3 km [1].',{snippet:'The radius is 12.4 km.'},'The radius is 12.4 km.'],
  ['The speed is 3.2 furlongs [1].',{snippet:'The speed is 3.2 meters.'},'The speed is 3.2 meters.'],
  ['The radius is 2.08 solar masses [1].',{snippet:'The mass is 2.08 solar masses.'},'The mass is 2.08 solar masses.'],
 ];
 for(const [answer,source,quote] of cases){
  const r=await verifyClaims(answer,[source],complete({claims:[{id:0,status:'supported',evidence:[{citation:1,quote}]}]}));
  assert.equal(r.claims[0].status,'unsupported',answer);
 }
});
test('deterministic evidence validation allows concise paraphrase with matching quantities',async()=>{
 const r=await verifyClaims('The measured radius is around 12.4 km [1].',[{snippet:'We find a radius near 12.4 km.'}],complete({claims:[{id:0,status:'supported',evidence:[{citation:1,quote:'We find a radius near 12.4 km.'}]}]}));
 assert.equal(r.claims[0].status,'supported');
 const equivalentUnit=await verifyClaims('The radius is 12.4 km [1].',[{snippet:'The radius is 12.4 kilometers.'}],complete({claims:[{id:0,status:'supported',evidence:[{citation:1,quote:'The radius is 12.4 kilometers.'}]}]}));
 assert.equal(equivalentUnit.claims[0].status,'supported');
});
test('unsupported conjunctions and uncited sentences cannot be accepted',async()=>{
 const answer='Mars has polar ice and a breathable atmosphere [1]. A research gap exists.';
 const r=await verifyClaims(answer,[sources[0]],complete({claims:[
  {id:0,status:'supported',evidence:[{citation:1,quote:'Mars has polar ice'}]},
  {id:1,status:'supported',evidence:[]},
 ]}));
 assert.deepEqual(r.claims.map(c=>c.status),['unsupported','unsupported']);
});
test('partial verifier labels never count as supported evidence',async()=>{
 for(const evidence of [[],[{citation:1,quote:'Mars has polar ice'}]]){
  const r=await verifyClaims('Mars has polar ice [1].',sources,complete({claims:[{id:0,status:'partial',evidence}]}));
  assert.equal(r.claims[0].status,'unsupported');
 }
});
test('partial JSON answer never emits reasoning or incomplete escapes',()=>{
 const json=JSON.stringify({answer:'Mars "ice"\n🌌',confident:true});let previous='';for(let i=0;i<=json.length;i++){const text=partialAnswer(json.slice(0,i));assert(text.startsWith(previous));previous=text;}assert.equal(previous,'Mars "ice"\n🌌');assert.equal(partialAnswer('{"reasoning":"secret"}'),'');
});
function bytes(text,step=1){const data=new TextEncoder().encode(text);return new ReadableStream({start(c){for(let i=0;i<data.length;i+=step)c.enqueue(data.slice(i,i+step));c.close();}});}
test('real provider token frames reach callback before final JSON, including UTF8',async()=>{
 const text=JSON.stringify({answer:'Mars 🌌 [1].',confident:true});const frames=[...text].map(content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('')+'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';let draft='';const raw=await streamCompletion([],{GROQ_API_KEY:'test'},async()=>new Response(bytes(frames)),t=>draft+=t);assert.equal(JSON.parse(raw).answer,draft);
});
test('frontend requires done and propagates stream errors',async()=>{
 const frame='event: delta\ndata: {"text":"hi 🌌"}\n\n';await assert.rejects(readResearchStream(new Response(bytes(frame),{headers:{'Content-Type':'text/event-stream'}})),/interrupted/);
 const final=frame+'event: done\ndata: {"answer":"hi 🌌"}\n\n';let received='';assert.equal((await readResearchStream(new Response(bytes(final),{headers:{'Content-Type':'text/event-stream'}}),(e,d)=>received+=d.text)).answer,'hi 🌌');assert.equal(received,'hi 🌌');
 await assert.rejects(readResearchStream(new Response(bytes('event: error\ndata: {"detail":"save failed"}\n\n'),{headers:{'Content-Type':'text/event-stream'}})),/save failed/);
});

test('decimal measurements are preserved within individual answer claims',()=>{const claims=answerClaims('The mass is 1.5 solar masses [1]. It is warm [2].');assert.equal(claims.length,2);assert.match(claims[0].text,/1\.5/);});

test('author-year citations and headings do not create fragment claims',()=>{
 const claims=answerClaims('**Methods**\n- Field transects (Ziter et al. 2019) measured air temperature [1].\n- Du et al. (2024) compared cooling [1].');
 assert.equal(claims.length,2);assert.match(claims[1].text,/^- Du et al\. \(2024\)/);
});
test('long answers are checked in batches and a failed batch is unverified, not unsupported',async()=>{
 const answer=Array.from({length:60},()=>'Mars has polar ice [1].').join(' ');
 let calls=0;
 const fake=async messages=>{calls++;const {claims}=JSON.parse(messages[1].content);if(claims[0].id===10)return 'not json';return JSON.stringify({claims:claims.map(c=>({id:c.id,status:'supported',evidence:[{citation:1,quote:'Mars has polar ice'}]}))});};
 const r=await verifyClaims(answer,[{snippet:'Mars has polar ice.'}],fake);
 assert.equal(calls,7);assert.equal(r.complete,false);
 assert.equal(r.claims.filter(c=>c.status==='supported').length,50);
 assert.equal(r.claims.filter(c=>c.status==='unverified').length,10);
});
test('an author-year attribution does not block a matching quote',async()=>{
 const quote='A park was 0.94 °C cooler in the day.';
 const r=await verifyClaims('A park was 0.94 °C cooler in the day (Bowler et al. 2010) [1].',[{snippet:quote}],complete({claims:[{id:0,status:'supported',evidence:[{citation:1,quote}]}]}));
 assert.equal(r.claims[0].status,'supported');
});
