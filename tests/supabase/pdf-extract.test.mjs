import test from 'node:test';import assert from 'node:assert/strict';
import {extractPaperPDF} from '../../frontend/pdf-extract.js';
const text='This is an observational astronomy paper with useful extracted text and units.';
const file=(data='%PDF-test')=>({name:'paper.pdf',size:data.length,arrayBuffer:async()=>new TextEncoder().encode(data).buffer});
function parser(rows){let destroyed=0,cleaned=0;return {getDocument:()=>({promise:Promise.resolve({numPages:rows.length,getPage:async n=>({getTextContent:async()=>({items:Array.isArray(rows[n-1])?rows[n-1]:[{str:rows[n-1],transform:[1,0,0,1,0,0]}]}),cleanup:()=>cleaned++})}),destroy:async()=>{destroyed++;}}),counts:()=>({destroyed,cleaned})};}
test('PDF identity is byte-based, sparse pages and parser provenance are recorded',async()=>{
 const p=parser([text,'']);const progress=[];const a=await extractPaperPDF(file(),{...p,parserVersion:'test',onProgress:x=>progress.push(x)});
 assert.equal(a.metadata.content_sha256.length,64);assert.deepEqual(a.metadata.sparse_pages,[2]);assert.equal(a.metadata.page_count,2);assert.equal(a.metadata.parser_version,'test');assert.equal(progress.at(-1).page,2);assert.equal(p.counts().cleaned,2);assert.equal(p.counts().destroyed,1);
 const b=await extractPaperPDF(file('%PDF-other'),{...parser([text]),parserVersion:'test'});assert.notEqual(a.metadata.content_sha256,b.metadata.content_sha256);
});
test('oversized pages are rejected instead of silently truncated',async()=>{
 await assert.rejects(extractPaperPDF(file(),{...parser(['a'.repeat(50001)]),parserVersion:'test'}),/silently truncated/);
});
test('PDF text preserves scientific glyphs and spatial column gaps',async()=>{
 const items=[
  {str:'time',transform:[1,0,0,10,10,700],width:25,height:10},
  {str:'flux',transform:[1,0,0,10,100,700],width:25,height:10},
  {str:'uncertainty',transform:[1,0,0,10,190,700],width:55,height:10},
  {str:'2.4 d',transform:[1,0,0,10,10,680],width:28,height:10},
  {str:'1.03',transform:[1,0,0,10,100,680],width:20,height:10},
  {str:'± 0.02',transform:[1,0,0,10,190,680],width:35,height:10},
  {str:'R₁/R₂ = 2.4 × 10⁻³; Δλ = 656.3 nm',transform:[1,0,0,10,10,650],width:180,height:10},
 ];
 const result=await extractPaperPDF(file(),{...parser([items]),parserVersion:'test'});
 assert.match(result.pages[0].text,/time\tflux\tuncertainty/);
 assert.match(result.pages[0].text,/2\.4 d\t1\.03\t± 0\.02/);
 assert.match(result.pages[0].text,/R₁\/R₂ = 2\.4 × 10⁻³; Δλ = 656\.3 nm/);
 assert.match(result.metadata.layout,/tabs/);
 assert.ok(result.metadata.extraction_warnings.some((warning)=>/table boundaries/.test(warning)));
});
test('scanned and malformed PDFs fail honestly',async()=>{
 await assert.rejects(extractPaperPDF(file(),{...parser(['']),parserVersion:'test'}),/OCR/);
 await assert.rejects(extractPaperPDF(file('not pdf'),{...parser([text]),parserVersion:'test'}),/valid PDF/);
});
test('cancellation prevents extraction results from being saved',async()=>{
 const c=new AbortController();c.abort();await assert.rejects(extractPaperPDF(file(),{...parser([text]),signal:c.signal}),{name:'AbortError'});
 const d=new AbortController();await assert.rejects(extractPaperPDF(file(),{...parser([text,text]),signal:d.signal,onProgress:p=>{if(p.page===1)d.abort();}}),{name:'AbortError'});
});
