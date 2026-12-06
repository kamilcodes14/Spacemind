// Capture one real answer per scheduled run, checkpointing to a private Actions artifact.
 // Never self-grade: every captured answer requires independent sentence-level review.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createClient} from '@supabase/supabase-js';
import {RUBRIC_VERSION,digest,reviewTemplate,summarize,representativeSample} from './eval-review.mjs';
import {restoreReport,upsertResult,completedCaseIds,isComplete} from './evaluation-state.mjs';
import {encryptCheckpoint,decryptCheckpoint} from './evaluation-checkpoint.mjs';

const required=['SUPABASE_URL','SUPABASE_PUBLISHABLE_KEY','EVAL_EMAIL','EVAL_PASSWORD','EVAL_BACKEND_REVISION'];
if(required.some(k=>!process.env[k]))throw Error('Deployed evaluation requires Supabase URL/public key, a dedicated confirmed test account and an observed backend revision. No evaluation ran.');
const base=process.env.SUPABASE_URL.replace(/\/$/,'');
if(base!=='https://aqblctjucyxqjmylojgc.supabase.co')throw Error('Unexpected evaluation project.');
const backendRevision=process.env.EVAL_BACKEND_REVISION.trim();
if(!backendRevision||backendRevision==='unrecorded')throw Error('EVAL_BACKEND_REVISION must identify the currently deployed research function.');
const cases=JSON.parse(await readFile('evals/space-questions.json','utf8'));
if(cases.length!==50||new Set(cases.map(item=>item.id)).size!==50)throw Error('The deployed evaluation dataset must contain exactly 50 unique cases.');
const revision=process.env.GITHUB_SHA||execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const expected={
  target:base,revision,rubricVersion:RUBRIC_VERSION,datasetHash:digest(cases),
  backendRevision,representativeSample:representativeSample(cases),
};
const checkpointPath=process.env.EVAL_CHECKPOINT_PATH||'evals/checkpoint/latest-report.json';
let previous=null;
try{previous=decryptCheckpoint(await readFile(checkpointPath,'utf8'),process.env.EVAL_PASSWORD);}
catch(error){if(error.code!=='ENOENT')throw error;}
const restored=restoreReport(previous,expected,cases);
const report=restored.report;
report.resume_history.push({
  at:new Date().toISOString(),
  runner_revision:revision,
  resumed:restored.resumed,
  reason:restored.reason,
  restored_successes:completedCaseIds(report).size,
});
console.log(restored.reason);
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
await mkdir('evals/reports',{recursive:true});
const checkpoint=async()=>{
  report.summary=summarize(report);
  report.capture_complete=isComplete(report,cases);
  report.status=report.capture_complete?'awaiting_independent_review':'capturing';
  const serialized=JSON.stringify(report,null,2);
  await mkdir('evals/checkpoint',{recursive:true});
  await writeFile(checkpointPath,encryptCheckpoint(report,process.env.EVAL_PASSWORD));
  for(const file of ['evals/latest-report.json',`evals/reports/${stamp}.json`])
    await writeFile(file,serialized);
};
const client=createClient(base,process.env.SUPABASE_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const auth=await client.auth.signInWithPassword({email:process.env.EVAL_EMAIL,password:process.env.EVAL_PASSWORD});
if(auth.error)throw Error('Test account sign-in failed. Verify protected CI credentials.');
try{
  const completed=completedCaseIds(report);
  const pending=cases.filter(item=>!completed.has(item.id));
  const maxQuestions=Math.max(1,Math.min(5,Number.parseInt(process.env.EVAL_MAX_QUESTIONS||'1',10)||1));
  for(const item of pending.slice(0,maxQuestions)){
    const started=Date.now();
    const attempts=[];
    let chatId=null;
    try{
      const chat=await client.from('chats')
        .insert({user_id:auth.data.user.id,title:`Evaluation ${stamp} ${item.id}`})
        .select('id').single();
      if(chat.error)throw Error('Authenticated chat insert failed; stop and check RLS.');
      chatId=chat.data.id;
      const refreshed=await client.auth.refreshSession();
      if(refreshed.error)throw Error('Test session refresh failed.');
      const requestStarted=Date.now();
      const response=await fetch(base+'/functions/v1/research',{
        method:'POST',
        headers:{
          'Content-Type':'application/json',
          apikey:process.env.SUPABASE_PUBLISHABLE_KEY,
          Authorization:'Bearer '+refreshed.data.session.access_token,
        },
        body:JSON.stringify({
          chat_id:chatId,
          question:item.question,
          use_web:item.mode==='auto'?null:item.mode==='web',
          depth:'technical',
        }),
        signal:AbortSignal.timeout(180000),
      });
      attempts.push({status:response.status,latency_ms:Date.now()-requestStarted});
      if(!response.ok)throw Error(`Research HTTP ${response.status}`);
      const result=await response.json();
      if(typeof result.answer!=='string'||!result.answer.trim())throw Error('Empty research answer.');
      const latency=Date.now()-requestStarted;
      const saved=await client.from('messages').select('id,answer')
        .eq('chat_id',chatId).eq('id',result.message_id).single();
      if(saved.error||saved.data.answer!==result.answer)
        throw Error('Authenticated saved-answer readback mismatch.');
      const row={
        id:item.id,question:item.question,category:item.category,mode:item.mode,chat_id:chatId,
        captured_at:new Date().toISOString(),latency_ms:latency,total_elapsed_ms:Date.now()-started,
        attempts,source_count:result.citations?.length||0,answer:result.answer,
        citations:result.citations||[],warnings:result.warnings||[],
        application_verification:{
          claims:result.claims,complete:result.verification_complete,confident:result.confident,
        },
        review_valid:false,
      };
      row.review=reviewTemplate(row,item);
      upsertResult(report,row,cases);
      console.log(`Captured ${item.id}: ${completedCaseIds(report).size}/50. Independent review pending.`);
    }catch(error){
      if(chatId){
        // A failed attempt must not leave an empty evaluation chat behind.
        await client.from('chats').delete().eq('id',chatId).eq('user_id',auth.data.user.id);
      }
      const safe=/^(Research HTTP \d{3}|Test session refresh failed\.|Authenticated chat insert failed; stop and check RLS\.|Authenticated saved-answer readback mismatch\.|Empty research answer\.)$/;
      const row={
        id:item.id,question:item.question,category:item.category,mode:item.mode,
        total_elapsed_ms:Date.now()-started,attempts,
        error:safe.test(error.message)?error.message:'Evaluation request failed or timed out.',
      };
      upsertResult(report,row,cases);
      console.log(`Question ${item.id} not captured (${row.error}); it will be retried on a later run.`);
    }
    await checkpoint();
  }
  await checkpoint();
  if(report.capture_complete){
    console.log('All 50 real answers captured and persisted. Independent review is still required; no quality score is assigned.');
  }else{
    console.log(`Checkpoint saved: ${completedCaseIds(report).size}/50 successful answers. Remaining questions will be resumed on a later run.`);
  }
}finally{
  await checkpoint();
  await client.auth.signOut();
}
