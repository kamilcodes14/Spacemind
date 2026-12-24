import test from 'node:test';
import assert from 'node:assert/strict';
import {research} from '../../supabase/functions/_shared/research.js';
const input={question:'Calculate a 400 km to GEO Hohmann transfer',chatId:'33333333-3333-4333-8333-333333333333',depth:'technical',useWeb:null};
const run=(tool,question=input.question,useWeb=input.useWeb)=>research({...input,question,useWeb},[],{env:{GROQ_API_KEY:'test'},lookupPapers:()=>assert.fail('science must not fall back to researched guesses'),fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({mode:'science',answer:'MODEL CLAIM: the result is 10 seconds.',tool})}}]})});
test('chat routes calculations to a replayable executable tool',async()=>{const result=await run({kind:'hohmann',params:{body:'Earth',start:400,end:35786}});assert.equal(result.citations[0].origin,'spacemind-tool-v1');assert.equal(JSON.parse(result.citations[0].snippet).params.end,35786);});
test('invalid calculation inputs ask for clarification rather than generating numbers',async()=>{const result=await run({kind:'hohmann',params:{body:'Earth',start:400}});assert.match(result.answer,/both circular-orbit altitudes|initial and final/);assert.deepEqual(result.citations,[]);});
test('AI chat returns server-computed reference results instead of model-generated numbers',async()=>{
 const period=await run({kind:'orbital_period',params:{body:'Earth',altitude:400}},'What is the orbital period at 400 km altitude around Earth?');
 assert.match(period.answer,/92\.56040452 min/);assert.doesNotMatch(period.answer,/10 seconds/);
 assert.equal(JSON.parse(period.citations[0].snippet).calculation.outputs.period_minutes,92.56040452087046);
 const radiusPeriod=await run({kind:'orbital_period',params:{body:'Earth',radius:6778.137}},'Calculate the orbital period at radius 6778.137 km from Earth’s centre.');
 assert.match(radiusPeriod.answer,/92\.56040452 min/);
 const velocity=await run({kind:'orbital_velocity',params:{body:'Earth',altitude:400}},'What is the orbital velocity at 400 km around Earth?');
 assert.match(velocity.answer,/7\.668558175 km\/s/);
 const escape=await run({kind:'escape_velocity',params:{body:'Earth',altitude:0}},'What is the escape velocity from Earth’s surface?');
 assert.match(escape.answer,/11\.17987542 km\/s/);
 const conversion=await run({kind:'unit_conversion',params:{value:1,from:'AU',to:'km'}},'Convert 1 AU to km.');
 assert.match(conversion.answer,/149597870\.7 km/);
});
test('deterministic chat calculations bypass paper-only and forced-web modes',async()=>{
 for(const useWeb of [false,true]){
  const result=await run({kind:'orbital_period',params:{body:'Earth',altitude:400}},'Calculate the period for a 400 km circular Earth orbit.',useWeb);
  assert.match(result.answer,/92\.56040452 min/);assert.equal(result.citations[0].origin,'spacemind-tool-v1');
 }
});
test('chat computes existing orbit and Hohmann tools with validated physical inputs',async()=>{
 const transfer=await run({kind:'hohmann',params:{body:'Earth',start:400,end:35786}});
 assert.match(transfer.answer,/3\.853959216/);assert.match(transfer.answer,/5\.291267364 h/);
 const orbit=await run({kind:'orbit',params:{body:'Earth',periapsis:400,apoapsis:400,inclination:51.6}});
 assert.match(orbit.answer,/92\.56040452 min/);assert.match(orbit.answer,/7\.668558175 km\/s/);
});
test('unsupported or invalid calculation requests explain the input error',async()=>{
 const wrongUnits=await run({kind:'unit_conversion',params:{value:1,from:'km',to:'s'}});
 assert.match(wrongUnits.answer,/same physical quantity/);assert.deepEqual(wrongUnits.citations,[]);
 const unsupported=await run({kind:'orbital_period',params:{body:'Jupiter',altitude:400}});
 assert.match(unsupported.answer,/Earth, the Moon, Mars or the Sun/);assert.deepEqual(unsupported.citations,[]);
 const ambiguous=await run({kind:'orbital_period',params:{body:'Earth',altitude:400,radius:6778.137}});
 assert.match(ambiguous.answer,/altitude above the surface or the radius/);assert.deepEqual(ambiguous.citations,[]);
});
test('a failed science route never falls through to a model-generated calculation',async()=>{
 const result=await research({...input,useWeb:true},[],{
  env:{GROQ_API_KEY:'test'},
  lookupPapers:()=>assert.fail('calculation must not be answered from papers'),
  fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({mode:'research',query:'invented result'})}}]}),
 });
 assert.match(result.answer,/initial and final circular-orbit altitudes/);assert.deepEqual(result.citations,[]);
});
test('model chat text cannot replace a deterministic result or expose a guessed number',async()=>{
 const result=await research({...input,question:'What is the orbital period around Earth?',useWeb:false},[],{
  env:{GROQ_API_KEY:'test'},
  lookupPapers:()=>assert.fail('calculation must not be answered from papers'),
  fetcher:async()=>Response.json({choices:[{message:{content:JSON.stringify({mode:'chat',answer:'The orbital period is 99 seconds.'})}}]}),
 });
 assert.match(result.answer,/radius from the centre/);assert.doesNotMatch(result.answer,/99 seconds/);
});
test('chat can return replayable NASA asteroid tool inputs',async()=>{const tool={kind:'asteroids',params:{start_date:'2026-10-30',end_date:'2026-11-05'}};const result=await run(tool);assert.deepEqual(JSON.parse(result.citations[0].snippet),tool);});
test('explicit NASA dates route directly without model-generated arguments',async()=>{
 const result=await research({...input,question:'Fetch NASA NeoWs asteroid close approaches from 2026-10-29 through 2026-10-29 UTC'},[],{env:{GROQ_API_KEY:'test'},fetcher:()=>assert.fail('explicit dates need no model'),lookupPapers:()=>assert.fail('no papers needed')});
 assert.deepEqual(JSON.parse(result.citations[0].snippet),{kind:'asteroids',params:{start_date:'2026-10-29',end_date:'2026-10-29'}});
});
test('explicit NASA invalid ranges ask for dates rather than central-body inputs',async()=>{
 const result=await research({...input,question:'Show asteroid close approaches from 2026-10-29 to 2026-11-05'},[],{env:{GROQ_API_KEY:'test'},fetcher:()=>assert.fail('invalid range needs no model')});
 assert.match(result.answer,/seven calendar days/);assert.deepEqual(result.citations,[]);
});
test('calculation language routes astronomy questions to the science tool router',async()=>{
 const {isDirectAstronomyQuestion,isDeterministicCalculationRequest}=await import('../../supabase/functions/_shared/research.js');
 for(const question of ['What are the orbital periods around Earth?','What is the escape velocity from the Moon?','Convert 1 AU to km.'])
  assert.equal(isDirectAstronomyQuestion(question),false,question);
 assert.equal(isDeterministicCalculationRequest('Convert 1 AU to km.'),true);
 assert.equal(isDeterministicCalculationRequest('How do I convert a FITS dataset to JSON?'),false);
 assert.equal(isDeterministicCalculationRequest('Calculate 2 plus 2.'),false);
});
