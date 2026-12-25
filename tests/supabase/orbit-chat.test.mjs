import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {research} from '../../supabase/functions/_shared/research.js';
import {parseCalculationRequest} from '../../supabase/functions/_shared/science-routing.js';

const cases = JSON.parse(readFileSync(new URL('../../evals/space-questions.json', import.meta.url))).filter(c=>c.numeric);
test('numeric prompts with explicit constants reach the calculator and display the reference result in the requested units',async()=>{
  assert.equal(cases.length,20);
  for(const {question, numeric, id} of cases){
    const result = await research({question,useWeb:null},[],{env:{},fetcher(){throw Error('unexpected provider call')}});
    assert.equal(result.citations[0]?.origin,'spacemind-tool-v1', id+' '+result.answer);
    const match = numeric.kind==='period' ? result.answer.match(/\(([\d.]+) min/) : result.answer.match(/total \|Δv\| = ([\d.]+) km\/s/);
    assert.ok(match && Math.abs(Number(match[1])-numeric.value)<numeric.tolerance,id+' '+result.answer);
  }
});
test('preserve conflicting constants and extra distances for clarification',()=>{
  const prompt = cases[0].question;
  for (const q of [prompt.replace('398600.4418','400000'),prompt.replace('6378.137','6000'),prompt+' Also at 640 km.']) assert.ok(!parseCalculationRequest(q)?.tool,q);
  const transfer = parseCalculationRequest('Using Earth μ=398600.4418 km³/s² and radius=6378.137 km, calculate the Hohmann transfer between circular orbits at 450 km and 900 km altitude.');
  assert.deepEqual(transfer.tool.params,{body:'Earth',start:450,end:900});
});
