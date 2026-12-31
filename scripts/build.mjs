import {build} from 'esbuild';
import {mkdir,rm,readFile,writeFile,copyFile,cp} from 'node:fs/promises';
const url=process.env.SUPABASE_URL?.replace(/\/$/,'');
const key=process.env.SUPABASE_PUBLISHABLE_KEY||process.env.SUPABASE_ANON_KEY;
if(!url||!key) throw new Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (or SUPABASE_ANON_KEY) before building.');
const parsed=new URL(url);
if(['staging/research-workspace-20261230','staging/dashboard-reliability-1231'].includes(process.env.VERCEL_GIT_COMMIT_REF)&&url!=='https://wjqbudexefxsmapzzdxi.supabase.co')throw Error('Research preview requires the staging backend.');
if(parsed.protocol!=='https:'&&!['localhost','127.0.0.1'].includes(parsed.hostname)) throw new Error('Supabase must use HTTPS outside local development.');
if(!key.startsWith('sb_publishable_')){
  let role;try{role=JSON.parse(Buffer.from(key.split('.')[1],'base64url').toString()).role;}catch{}
  if(role!=='anon') throw new Error('Only a publishable or legacy anon key belongs in the frontend. Never use a service-role/secret key.');
}
await rm('dist',{recursive:true,force:true});await mkdir('dist/assets',{recursive:true});
for(const dir of ['cmaps','standard_fonts','wasm'])await cp('node_modules/pdfjs-dist/'+dir,'dist/assets/'+dir,{recursive:true});
await copyFile('node_modules/pdfjs-dist/build/pdf.worker.mjs','dist/assets/pdf.worker.mjs');
await mkdir('dist/assets/tesseract/core',{recursive:true});
await mkdir('dist/assets/tesseract/lang',{recursive:true});
await copyFile('node_modules/tesseract.js/dist/worker.min.js','dist/assets/tesseract/worker.min.js');
for(const name of ['tesseract-core-lstm.wasm','tesseract-core-lstm.wasm.js','tesseract-core-simd-lstm.wasm','tesseract-core-simd-lstm.wasm.js','tesseract-core-relaxedsimd-lstm.wasm','tesseract-core-relaxedsimd-lstm.wasm.js'])await copyFile('node_modules/tesseract.js-core/'+name,'dist/assets/tesseract/core/'+name);
await copyFile('node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz','dist/assets/tesseract/lang/eng.traineddata.gz');
await build({entryPoints:['frontend/paper-workspace.js'],bundle:true,format:'iife',platform:'browser',target:'es2022',minify:true,outfile:'dist/assets/papers.js'});
await build({entryPoints:['frontend/universe.js'],bundle:true,format:'iife',platform:'browser',target:'es2022',minify:true,outfile:'dist/assets/universe.js'});
for(const name of ['app.js','citation-export.js','evidence-view.js','styles.css','logo.png','logo.mp4'])await copyFile('frontend/'+name,'dist/assets/'+name);
const frameBuild=await build({entryPoints:['frontend/science/python-frame.js'],bundle:true,format:'iife',platform:'browser',target:'es2022',minify:true,write:false,plugins:[{name:'worker-text',setup(b){b.onResolve({filter:/\?text$/},args=>({path:new URL('../frontend/science/'+args.path.replace('./','').replace('?text',''),import.meta.url).pathname,namespace:'worker-text'}));b.onLoad({filter:/.*/,namespace:'worker-text'},async args=>({contents:await readFile(args.path,'utf8'),loader:'text'}));}}]});
const frameHTML=`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' https://cdn.jsdelivr.net; worker-src blob:; connect-src https://cdn.jsdelivr.net https://pypi.org https://files.pythonhosted.org; img-src data:; style-src 'none'; form-action 'none'; base-uri 'none'"><script>${frameBuild.outputFiles[0].text.replaceAll('</script','<\\/script')}</script>`;
await build({entryPoints:['frontend/science/lab.js'],bundle:true,format:'iife',platform:'browser',target:'es2022',minify:true,outfile:'dist/assets/science.js',define:{__PYTHON_FRAME__:JSON.stringify(frameHTML)}});
await copyFile('frontend/science/styles.css','dist/assets/science.css');
await copyFile('data/learning_paths.json','dist/assets/learning_paths.json');
await build({entryPoints:['frontend/supabase-backend.js'],bundle:true,format:'iife',platform:'browser',target:'es2022',minify:true,outfile:'dist/assets/backend.js',define:{__SUPABASE_URL__:JSON.stringify(url),__SUPABASE_KEY__:JSON.stringify(key)}});
let html=await readFile('frontend/index.html','utf8');
html=html.replace('<script src="/assets/universe.js"', '<script src="/assets/backend.js" defer></script>\n<script src="/assets/universe.js"');
await writeFile('dist/index.html',html);
console.log('Built static frontend in dist/. Research requests go directly to Supabase.');
