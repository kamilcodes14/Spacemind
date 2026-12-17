import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateTool,scienceInstructions} from '../../supabase/functions/_shared/science-tools.js';
import {recipe} from '../../frontend/science/recipes.js';
import {advancedDefaults} from '../../frontend/science/advanced-recipes.js';
import {DATA_FILENAME} from '../../frontend/science/loaders.js';
const spectrum={filename:'spectrum.fits',unit:'Angstrom',line_center:6562.8,window:40,rest_wavelength:0};
test('data tools accept CSV, JSON, XLSX and FITS filenames and reject traversal or other types',()=>{
 for(const kind of ['lightcurve','transit','spectrum'])for(const ext of ['csv','json','xlsx','fits','fit','FITS']){
  const base=kind==='transit'?{...advancedDefaults.transit}:kind==='spectrum'?{...spectrum}:{};
  const tool=validateTool({kind,params:{...base,filename:`data.${ext}`}});assert.equal(tool.params.filename,`data.${ext}`);
  assert.match(recipe(kind,tool.params),/load_table\(/);
 }
 for(const bad of ['../x.csv','a/b.csv','data.txt','data.xlsx.exe','.csv','data.py','data'])
  assert.throws(()=>validateTool({kind:'lightcurve',params:{filename:bad}}),/filename/i,bad);
 assert.throws(()=>validateTool({kind:'hrdiagram',params:{filename:'gaia.fits'}}),/CSV/);
 assert.equal(DATA_FILENAME.test('my file.csv'),false);
});
test('spectrum tool validates units, centre, window and rest wavelength',()=>{
 assert.deepEqual(validateTool({kind:'spectrum',params:spectrum}).params,spectrum);
 for(const patch of [{unit:'furlong'},{line_center:-1},{line_center:NaN},{window:0},{window:7000},{rest_wavelength:-5},{rest_wavelength:'6562.8'}])
  assert.throws(()=>validateTool({kind:'spectrum',params:{...spectrum,...patch}}),undefined,JSON.stringify(patch));
 assert.match(scienceInstructions,/spectrum: \{filename/);
});
test('spectrum recipe embeds only validated, JSON-escaped values',()=>{
 const code=recipe('spectrum',validateTool({kind:'spectrum',params:spectrum}).params);
 assert.match(code,/unit = "Angstrom"/);assert.match(code,/result_rows/);assert(code.length<16000);
 assert.throws(()=>recipe('spectrum',{...spectrum,filename:'x"; import os; os.system("id")#.csv'}));
});
test('worker loads packages imported by user code and the client accepts XLSX uploads',()=>{
 assert.match(readFileSync('frontend/science/python-worker.js','utf8'),/loadPackagesFromImports\(m\.code\)/);
 const client=readFileSync('frontend/science/python-client.js','utf8');
 assert.match(client,/upload\.accept =\s*'[^']*\.xlsx/);assert.match(client,/upload\.value = ''/);
});
