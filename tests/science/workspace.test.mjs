import test from 'node:test';
import assert from 'node:assert/strict';
import {audit} from '../../frontend/science/sample-audit.js';
import {review,addToReview,verify,locate} from '../../frontend/evidence-review.js';
test('sample audit excludes missing cells and identifiers',()=>{
 assert.deepEqual(audit([{x:null,source_id:'123'},{x:'4'},{x:0},{x:''}]),[{key:'x',count:2,excluded:2,min:0,median:2,max:4}])
});
test('review preserves sources and checks exact evidence only',async()=>{
 const p={title:'An observation',doi:'10.1234/xyz',snippet:'A dark sky. Bright stars.'};
 addToReview(p,'arXiv');addToReview({...p,doi:'https://doi.org/10.1234/XYZ'},'OpenAlex');
 assert.equal(review.length,1);assert.equal(review[0].source,'arXiv');
 assert.deepEqual(locate(p.snippet,'DARK sky'),['A dark sky.']);assert.deepEqual(locate(p.snippet,'bright sky'),[]);
 const result=await verify(p,async()=>Response.json({message:{DOI:p.doi,title:['Other title']}}));assert.match(result.status,/differs/);
 await assert.rejects(verify(p,async()=>new Response('',{status:429})),/rate limit/);
 await assert.rejects(verify({doi:'not a DOI'}),/valid DOI/)
})
