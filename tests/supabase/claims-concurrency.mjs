// Concurrency tests on a REAL Postgres (PGlite is single-connection and cannot test races).
// Optional: needs `npm i --no-save embedded-postgres pg` (not a repo dependency). Skips cleanly without them.
// The pgvector extension is shimmed out (real[] instead of vector) because it is irrelevant to claims.
import {readFile,readdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
let EmbeddedPostgres,pg;
try{({default:EmbeddedPostgres}=await import('embedded-postgres'));({default:pg}=await import('pg'));}
catch{console.log('SKIP claims concurrency: run `npm i --no-save embedded-postgres pg` to enable (not a project dependency).');process.exit(0);}

const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const dir=await mkdtemp(join(tmpdir(),'spacemind-pg-'));
const port=54000+Math.floor(Math.random()*900);
const server=new EmbeddedPostgres({databaseDir:dir,user:'postgres',password:'pw',port,persistent:false,initdbFlags:['--encoding=UTF8','--locale=C.UTF-8'],createPostgresUser:process.getuid?.()===0,onLog:()=>{},onError:()=>{}});
const sessions=[];
const open=async(user)=>{
  const client=new pg.Client({host:'localhost',port,user:'postgres',password:'pw',database:'postgres'});
  await client.connect();sessions.push(client);
  if(user)await client.query(`set role authenticated; set request.jwt.claim.sub='${user}'`);
  return client;
};
let passed=0;const ok=name=>{passed++;console.log('ok - '+name);};
try{
  await server.initialise();await server.start();
  const admin=await open();
  await admin.query(`create role anon; create role authenticated; create role service_role bypassrls;
   alter default privileges in schema public grant execute on functions to anon,authenticated;
   create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   grant usage on schema public,auth to authenticated,anon,service_role; grant execute on function auth.uid() to authenticated;
   set check_function_bodies=off;`);
  for(const file of (await readdir('supabase/migrations')).sort()){
    let sql=await readFile('supabase/migrations/'+file,'utf8');
    sql=sql.replace(/create extension if not exists vector[^;]*;/g,'').replace(/create index paper_chunks_vector[^;]*;/g,'').replace(/extensions\.vector(\(384\))?/g,'real[]');
    await admin.query('set check_function_bodies=off');
    await admin.query(sql);
  }
  await admin.query('insert into auth.users(id) values($1),($2)',[A,B]);

  const a=await open(A);
  const project=(await a.query("insert into research_projects(user_id,name) values($1,'P') returning id",[A])).rows[0].id;
  const newFact=async()=>(await a.query(`select save_research_claim($1,'FACT','Two-source fact','',$2::jsonb) as id`,[project,JSON.stringify([
    {stance:'SUPPORTS',source_kind:'external_url',source_title:'Source one',source_url:'https://example.org/one',retrieved_at:'2026-12-01T00:00:00Z'},
    {stance:'SUPPORTS',source_kind:'external_url',source_title:'Source two',source_url:'https://example.org/two',retrieved_at:'2026-12-01T00:00:00Z'}])])).rows[0].id;

  // 1. Write skew: two transactions each remove a DIFFERENT one of the two supports of the same FACT.
  for(let round=0;round<5;round++){
    const claim=await newFact();
    const evidence=(await a.query('select id from research_claim_evidence where claim_id=$1 order by source_title',[claim])).rows.map(r=>r.id);
    const s1=await open(A),s2=await open(A);
    await s1.query('begin');await s2.query('begin');
    await s1.query('delete from research_claim_evidence where id=$1',[evidence[0]]);
    await s2.query('delete from research_claim_evidence where id=$1',[evidence[1]]);
    const outcome=await Promise.allSettled([s1.query('commit'),s2.query('commit')]);
    for(const s of [s1,s2])await s.query('rollback').catch(()=>{});
    const remaining=(await a.query("select count(*)::int n from research_claim_evidence where claim_id=$1 and stance='SUPPORTS'",[claim])).rows[0].n;
    assert.equal(outcome.filter(o=>o.status==='fulfilled').length,1,`round ${round}: exactly one concurrent commit may succeed`);
    assert.equal(remaining,1,`round ${round}: the FACT must keep one supporting record`);
  }
  ok('concurrent removal of different supports cannot leave a FACT with none (5 rounds)');

  // 2. Per-user claim cap is exact under concurrency (serialised by the profile row lock).
  const capUser='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  await admin.query('insert into auth.users(id) values($1)',[capUser]);
  const c=await open(capUser);
  const cp=(await c.query("insert into research_projects(user_id,name) values($1,'C') returning id",[capUser])).rows[0].id;
  await c.query("insert into research_claims(user_id,project_id,claim_type,statement) select $1,$2,'HYPOTHESIS','H'||n from generate_series(1,499) n",[capUser,cp]);
  const c1=await open(capUser),c2=await open(capUser);
  const race=await Promise.allSettled([1,2].map((n,i)=>[c1,c2][i].query("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS',$3)",[capUser,cp,'race '+n])));
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
  assert.equal((await c.query('select count(*)::int n from research_claims')).rows[0].n,500);
  ok('claim cap of 500 holds when two inserts race at 499');

  // 3. Deleting the claim while another session removes its evidence: no orphan, no error for the deleter.
  const claim3=await newFact();
  const ev3=(await a.query('select id from research_claim_evidence where claim_id=$1 limit 1',[claim3])).rows[0].id;
  const d1=await open(A),d2=await open(A);
  await d1.query('begin');await d2.query('begin');
  await d1.query('delete from research_claims where id=$1',[claim3]);
  const pendingEvidenceDelete=d2.query('delete from research_claim_evidence where id=$1',[ev3]).catch(e=>e);
  await new Promise(r=>setTimeout(r,200));
  await d1.query('commit');
  await pendingEvidenceDelete;
  await d2.query('commit').catch(()=>{});await d2.query('rollback').catch(()=>{});
  assert.equal((await a.query('select count(*)::int n from research_claim_evidence where claim_id=$1',[claim3])).rows[0].n,0);
  ok('claim deletion racing with evidence deletion leaves no orphaned evidence');
  // 4. Real-engine smoke test of the evidence locator trigger, normalisation helper and overview view.
  const paper=(await a.query("insert into saved_papers(user_id,title,pages) values($1,'Real engine paper',$2) returning id",[A,JSON.stringify([{page:1,text:'We detect the ﬁnal transit depth of 0.9 percent.'}])])).rows[0].id;
  const good=(await a.query("select save_research_claim($1,'HYPOTHESIS','Real-engine excerpt','',$2::jsonb) as id",[project,JSON.stringify([{stance:'SUPPORTS',source_kind:'saved_paper',saved_paper_id:paper,page:1,excerpt:'detect the final TRANSIT depth'}])])).rows[0].id;
  const row=(await a.query('select supporting_sources::int supporting_sources,unverified_excerpt_count::int unverified_excerpt_count,evidence_state,is_established from research_claim_overview where id=$1',[good])).rows[0];
  assert.deepEqual([row.supporting_sources,row.unverified_excerpt_count,row.evidence_state,row.is_established],[1,0,'supported',false]);
  await assert.rejects(a.query("select save_research_claim($1,'HYPOTHESIS','Fabricated','',$2::jsonb)",[project,JSON.stringify([{stance:'SUPPORTS',source_kind:'saved_paper',saved_paper_id:paper,page:1,excerpt:'a sentence that is not on the page'}])]),/not found on page/);
  ok('excerpt verification, normalisation and overview view work on a real engine');
  console.log(`\nclaims concurrency tests: ${passed} passed (real Postgres)`);
}catch(error){console.error('FAILED:',error.message);process.exitCode=1;}
finally{
  for(const s of sessions)await s.end().catch(()=>{});
  await server.stop().catch(()=>{});await rm(dir,{recursive:true,force:true}).catch(()=>{});
}
