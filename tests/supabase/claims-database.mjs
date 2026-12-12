// PGlite tests for research claims + evidence (supabase/migrations/20261210120000_research_claims.sql).
// Applies every real migration, then checks typing, evidence integrity, ownership and cross-user isolation.
import {PGlite} from '@electric-sql/pglite';
import {vector} from '@electric-sql/pglite-pgvector';
import {readFile,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const db=new PGlite({extensions:{vector}});
const q=(sql,params)=>db.query(sql,params);
const bad=async(sql,params,pattern)=>{await assert.rejects(q(sql,params),pattern?{message:new RegExp(pattern,'i')}:undefined,sql.slice(0,90));};
const as=async id=>{await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${id}'`);};
const one=async(sql,params)=>(await q(sql,params)).rows[0];
let passed=0;const ok=name=>{passed++;console.log('ok - '+name);};
try {
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon,authenticated;
create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema public,auth to authenticated,anon,service_role; grant execute on function auth.uid() to authenticated;`);
for(const file of (await readdir('supabase/migrations')).sort())await db.exec(await readFile('supabase/migrations/'+file,'utf8'));
const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',C='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
await q('insert into auth.users(id) values($1),($2),($3)',[A,B,C]);
await as(A);
const P1=(await one("insert into research_projects(user_id,name) values($1,'Atmosphere of TrES-2 b') returning id",[A])).id;
const P2=(await one("insert into research_projects(user_id,name) values($1,'Other project') returning id",[A])).id;
const PDF=(await one("insert into saved_papers(user_id,title,pages) values($1,'Transit survey',$2) returning id",[A,JSON.stringify([{page:1,text:'We detect the ﬁnal transit depth of 0.9 percent.\nThe planet shows no atmosphere signal at all.'},{page:2,text:'Second page text with distinct wording.'}])])).id;
const ABS=(await one("insert into saved_papers(user_id,title) values($1,'Abstract only paper') returning id",[A])).id;
const exec=JSON.stringify({code:'print(1)',output:'1'});
const EXP=(await one("insert into research_project_items(user_id,project_id,title,execution) values($1,$2,'BLS run',$3) returning id",[A,P1,exec])).id;
const EXP_P2=(await one("insert into research_project_items(user_id,project_id,title,execution) values($1,$2,'Other run',$3) returning id",[A,P2,exec])).id;
const LINK=(await one("insert into research_project_items(user_id,project_id,title,paper_id) values($1,$2,'Paper link',$3) returning id",[A,P1,PDF])).id;
const save=(type,statement,evidence=[],project=P1,limits='')=>one('select save_research_claim($1,$2,$3,$4,$5::jsonb) as id',[project,type,statement,limits,JSON.stringify(evidence)]);
const paperEv=(over={})=>({stance:'SUPPORTS',source_kind:'saved_paper',saved_paper_id:PDF,page:1,...over});
const urlEv=(over={})=>({stance:'SUPPORTS',source_kind:'external_url',source_title:'NASA Exoplanet Archive',source_url:'https://exoplanetarchive.ipac.caltech.edu/',retrieved_at:'2026-12-01T00:00:00Z',publication_type:'announcement',...over});
const overview=async id=>one('select * from research_claim_overview where id=$1',[id]);

// 1. Claim typing
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'FACTUAL','x')",[A,P1]);
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'hypothesis','x')",[A,P1]);
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS','   ')",[A,P1]);
ok('claim type must be exactly FACT, INTERPRETATION or HYPOTHESIS; blank statements rejected');

// 2. FACT needs supporting evidence, enforced at commit
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'FACT','Unsupported')",[A,P1],'supporting');
await bad("select save_research_claim($1,'FACT','No evidence','','[]')",[P1],'supporting');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'FACT','Only contradicting','',JSON.stringify([paperEv({stance:'CONTRADICTS'})])],'supporting');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'FACT','Only limitation','',JSON.stringify([paperEv({stance:'LIMITATION'})])],'supporting');
assert.equal((await one('select count(*)::int n from research_claims')).n,0,'failed FACT saves leave nothing behind');
const fact=(await save('FACT','TrES-2 b transits repeat with a 2.47 d period',[paperEv({section_ref:'Table 2',doi:'10.1000/xyz123'})])).id;
ok('a FACT cannot persist without a SUPPORTS record; failed saves are atomic');

// 3. Hypotheses are never established
const hyp=(await save('HYPOTHESIS','The planet retains an atmosphere')).id;
let o=await overview(hyp);
assert.equal(o.evidence_state,'unsupported');assert.equal(o.is_established,false);
await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at) values($1,$2,'SUPPORTS','external_url','Preprint','https://arxiv.org/abs/0000.00000',now())",[A,hyp]);
o=await overview(hyp);assert.equal(o.evidence_state,'supported');assert.equal(o.is_established,false,'supported hypothesis is still not established');
const interp=(await save('INTERPRETATION','Low albedo suggests absorbing atmosphere',[urlEv()])).id;
assert.equal((await overview(interp)).is_established,false);
assert.equal((await overview(fact)).is_established,true);
ok('only a supported, uncontested FACT is "established"; hypotheses and interpretations never are');

// 4. Contradicting evidence and limitations
await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at,section_ref) values($1,$2,'CONTRADICTS','external_url','Later reanalysis','https://example.org/reanalysis',now(),'Sect. 4')",[A,fact]);
await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,dataset_identifier,retrieved_at) values($1,$2,'LIMITATION','dataset','Kepler Q1 PDCSAP','MAST:KIC11446443',now())",[A,fact]);
o=await overview(fact);
assert.deepEqual([o.supporting_count,o.contradicting_count,o.limitation_count,o.evidence_state,o.is_established],[1,1,1,'contested',false]);
ok('contradicting evidence makes a FACT contested (not established); limitations are counted');

// 5. A FACT keeps its support
const [supportRow]=(await q("select id from research_claim_evidence where claim_id=$1 and stance='SUPPORTS'",[fact])).rows;
await bad('delete from research_claim_evidence where id=$1',[supportRow.id],'supporting');
await bad("update research_claim_evidence set stance='CONTRADICTS' where id=$1",[supportRow.id],'supporting');
await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at) values($1,$2,'SUPPORTS','external_url','Second source','https://example.org/second',now())",[A,fact]);
await q('delete from research_claim_evidence where id=$1',[supportRow.id]);
ok('last supporting record of a FACT cannot be deleted or flipped; a replacement allows it');

// 6. Immutability
await bad("update research_claims set claim_type='FACT' where id=$1",[hyp],'immutable');
await bad("update research_claims set claim_type='HYPOTHESIS' where id=$1",[fact],'immutable');
await bad('update research_claims set project_id=$1 where id=$2',[P2,hyp],'immutable');
await q("update research_claims set status='retired',retired_reason='Superseded' where id=$1",[hyp]);
assert.equal((await one('select status from research_claims where id=$1',[hyp])).status,'retired');
await q("update research_claims set status='open' where id=$1",[hyp]);
assert.equal((await one('select retired_reason from research_claims where id=$1',[hyp])).retired_reason,null);
await q("update research_claims set retired_reason='stray reason' where id=$1",[hyp]);
assert.equal((await one('select retired_reason from research_claims where id=$1',[hyp])).retired_reason,null,'an open claim never keeps a retirement reason');
const ev=(await one('select id from research_claim_evidence where claim_id=$1 limit 1',[interp])).id;
await bad("update research_claim_evidence set claim_id=$1 where id=$2",[hyp,ev],'immutable');
await bad("update research_claim_evidence set source_kind='dataset' where id=$1",[ev],'immutable');
ok('claim type/project and evidence claim/kind are immutable; retire and reopen work');

// 7. Evidence format validation
const badEv=[[urlEv({source_url:'javascript:alert(1)'}),'javascript URL'],[urlEv({source_url:'ftp://x.org/a'}),'ftp URL'],[urlEv({source_url:'https://a b.org'}),'URL with space'],
 [urlEv({doi:'11.1/abc'}),'bad DOI'],[urlEv({doi:'10.12/abc'}),'short DOI registrant'],[urlEv({stance:'PROVES'}),'unknown stance'],[urlEv({publication_type:'journal'}),'unknown publication type'],
 [urlEv({retrieved_at:null}),'missing retrieval date'],[urlEv({retrieved_at:'2999-01-01T00:00:00Z'}),'future retrieval date'],[urlEv({source_url:null}),'external_url without URL'],
 [urlEv({page:0}),'page 0'],[urlEv({source_title:' '}),'blank title'],[urlEv({excerpt:'x'.repeat(501)}),'long excerpt'],[urlEv({excerpt:'too short'}),'excerpt under 12 characters'],[urlEv({excerpt:'            '}),'blank excerpt'],[urlEv({provenance:[1]}),'array provenance'],
 [{stance:'SUPPORTS',source_kind:'dataset',source_title:'Unidentified data',retrieved_at:'2026-12-01T00:00:00Z'},'dataset without identifier'],
 [{stance:'SUPPORTS',source_kind:'dataset',source_title:'d',dataset_identifier:'x',page:2,retrieved_at:'2026-12-01T00:00:00Z'},'page on dataset'],
 [{stance:'SUPPORTS',source_kind:'blog',source_title:'x',source_url:'https://x.org',retrieved_at:'2026-12-01T00:00:00Z'},'unknown source kind']];
for(const [e,label] of badEv)await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Bad evidence: '+label,'',JSON.stringify([e])]);
const good=(await save('HYPOTHESIS','Valid provenance kept',[urlEv({doi:'10.1234/abcd.5678',section_ref:'Abstract',excerpt:'a short quoted note',provenance:{query:'TrES-2',catalogue:'NEA'}}),
 {stance:'SUPPORTS',source_kind:'dataset',source_title:'Kepler Q1',dataset_identifier:'MAST:KIC11446443',retrieved_at:'2026-12-02T10:00:00Z',publication_type:'dataset'}])).id;
const stored=(await q('select * from research_claim_evidence where claim_id=$1 order by source_kind',[good])).rows;
assert.equal(stored.length,2);
assert.deepEqual([stored[1].doi,stored[1].source_url,stored[1].section_ref,stored[1].publication_type,stored[1].provenance.catalogue],['10.1234/abcd.5678','https://exoplanetarchive.ipac.caltech.edu/','Abstract','announcement','NEA']);
assert.equal(new Date(stored[1].retrieved_at).toISOString(),'2026-12-01T00:00:00.000Z');
ok('malformed URL/DOI/stance/type/date/page/identifier evidence rejected; DOI, URL, section, retrieval date and provenance preserved');

// 8. Reference integrity
const ghost='99999999-9999-4999-8999-999999999999';
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Ghost paper','',JSON.stringify([paperEv({saved_paper_id:ghost})])]);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Paper kind without id','',JSON.stringify([{stance:'SUPPORTS',source_kind:'saved_paper',source_title:'x',source_url:'https://x.org'}])]);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Paper id on url kind','',JSON.stringify([urlEv({saved_paper_id:PDF})])]);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Item id on paper kind','',JSON.stringify([paperEv({item_id:EXP})])]);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Ghost experiment','',JSON.stringify([{stance:'SUPPORTS',source_kind:'experiment',item_id:ghost}])]);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Experiment that is only a paper link','',JSON.stringify([{stance:'SUPPORTS',source_kind:'experiment',item_id:LINK}])],'calculation');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Experiment from other project','',JSON.stringify([{stance:'SUPPORTS',source_kind:'experiment',item_id:EXP_P2}])],'different project');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Invented PDF page on abstract','',JSON.stringify([paperEv({saved_paper_id:ABS,page:1})])],'invented');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Page not in paper','',JSON.stringify([paperEv({page:3})])],'not in this saved paper');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[ghost,'HYPOTHESIS','Ghost project','',JSON.stringify([])]);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Not an array','','{"a":1}']);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Too many','',JSON.stringify(Array(21).fill(urlEv()))],'at most 20');
const forged=(await one("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,source_unlinked,retrieved_at) values($1,$2,'SUPPORTS','external_url','x','https://x.org',true,now()) returning source_unlinked",[A,hyp]));
assert.equal(forged.source_unlinked,false);
await save('HYPOTHESIS','Experiment and paper evidence',[{stance:'SUPPORTS',source_kind:'experiment',item_id:EXP},paperEv({page:2})]);
const exEv=await one("select source_title from research_claim_evidence where item_id=$1",[EXP]);
assert.equal(exEv.source_title,'BLS run','title snapshot taken from the experiment');
ok('ghost, mismatched, wrong-project, non-experiment and invented-page references are rejected; valid paper/experiment links accepted');

// 8b. Excerpt traceability and locator re-validation
const lig=(await save('HYPOTHESIS','Excerpt verified against page text',[paperEv({excerpt:'detect the final TRANSIT depth',page:1})])).id;
assert.equal((await one('select excerpt_verified from research_claim_evidence where claim_id=$1',[lig])).excerpt_verified,true,'ligature, case and whitespace differences are normalised');
const wrapped=(await save('HYPOTHESIS','Line-wrapped excerpt',[paperEv({excerpt:'percent. The planet shows no atmosphere',page:1})])).id;
assert.equal((await one('select excerpt_verified from research_claim_evidence where claim_id=$1',[wrapped])).excerpt_verified,true);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Fabricated quote','',JSON.stringify([paperEv({excerpt:'the planet has a thick hydrogen atmosphere',page:1})])],'not found on page');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Quote from wrong page','',JSON.stringify([paperEv({excerpt:'Second page text with distinct',page:1})])],'not found on page');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P1,'HYPOTHESIS','Excerpt without page','',JSON.stringify([paperEv({excerpt:'detect the final transit depth',page:null})])],'name the page');
const absOnly=(await save('HYPOTHESIS','Abstract-only excerpt is stored but flagged unverified',[paperEv({saved_paper_id:ABS,page:null,excerpt:'an abstract-only quotation'})])).id;
assert.deepEqual((await one('select excerpt_verified,excerpt is not null has_excerpt from research_claim_evidence where claim_id=$1',[absOnly])),{excerpt_verified:false,has_excerpt:true});
assert.equal((await overview(absOnly)).unverified_excerpt_count,1);
const forgedVerified=(await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,excerpt,excerpt_verified,retrieved_at) values($1,$2,'SUPPORTS','external_url','x','https://x.org','an unverifiable web quote',true,now()) returning excerpt_verified",[A,hyp])).rows[0];
assert.equal(forgedVerified.excerpt_verified,false,'a client cannot mark an excerpt verified');
const locEv=(await one('select id from research_claim_evidence where claim_id=$1',[lig])).id;
await bad('update research_claim_evidence set page=2 where id=$1',[locEv],'not found on page');
await bad('update research_claim_evidence set page=99 where id=$1',[locEv],'not in this saved paper');
await bad("update research_claim_evidence set excerpt='an invented sentence about spectra' where id=$1",[locEv],'not found on page');
await q("update research_claim_evidence set excerpt_verified=false where id=$1",[locEv]);
assert.equal((await one('select excerpt_verified from research_claim_evidence where id=$1',[locEv])).excerpt_verified,true,'excerpt_verified cannot be edited by the client');
await q("update research_claim_evidence set excerpt='no atmosphere signal at all' where id=$1",[locEv]);
assert.equal((await one('select excerpt_verified from research_claim_evidence where id=$1',[locEv])).excerpt_verified,true);
// explicit multi-statement transactions
await db.exec('begin');
const txClaim=(await one("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'FACT','Atomic manual fact') returning id",[A,P1])).id;
await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at) values($1,$2,'SUPPORTS','external_url','s','https://x.org/tx',now())",[A,txClaim]);
await db.exec('commit');
assert.equal((await overview(txClaim)).is_established,true);
await db.exec('begin');
await q("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'FACT','Manual fact never given evidence')",[A,P1]);
await assert.rejects(db.exec('commit'),/supporting/);
await db.exec('rollback').catch(()=>{});
assert.equal((await one("select count(*)::int n from research_claims where statement='Manual fact never given evidence'")).n,0);
// distinct source accounting is an upper bound, never record count
const twoRecs=(await save('HYPOTHESIS','Two records, one source',[paperEv({page:1}),paperEv({page:2})])).id;
const tr=await overview(twoRecs);
assert.deepEqual([tr.supporting_count,tr.supporting_sources],[2,1]);
ok('excerpts are checked against page text (ligature/case/whitespace-insensitive); page/excerpt updates are re-validated; verified flag is server-controlled; manual transactions commit or roll back atomically; distinct sources counted');

// 9. Deleting a linked source keeps an identifiable snapshot
const snapClaim=(await save('HYPOTHESIS','Snapshot survives',[paperEv({saved_paper_id:ABS,page:null}),{stance:'LIMITATION',source_kind:'experiment',item_id:EXP}])).id;
await q('delete from saved_papers where id=$1',[ABS]);
await q('delete from research_project_items where id=$1',[EXP]);
const snaps=(await q("select source_kind,source_title,saved_paper_id,item_id,source_unlinked from research_claim_evidence where claim_id=$1 order by source_kind",[snapClaim])).rows;
assert.equal(snaps.length,2);
for(const s of snaps){assert.equal(s.source_unlinked,true);assert.equal(s.saved_paper_id,null);assert.equal(s.item_id,null);assert.ok(s.source_title);}
assert.deepEqual(snaps.map(s=>s.source_title).sort(),['Abstract only paper','BLS run']);
assert.equal((await overview(snapClaim)).unlinked_evidence_count,2);
ok('deleting a saved paper or experiment keeps the evidence with a title snapshot and flags it unlinked');

// 10. Cross-user isolation
await as(B);
for(const t of ['research_claims','research_claim_evidence','research_claim_overview'])assert.equal((await q('select * from '+t)).rows.length,0,t+' hidden from other users');
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS','Into A project')",[B,P1]);
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS','Spoofed owner')",[A,P1]);
await bad("select save_research_claim($1,'HYPOTHESIS','Into A project via RPC','','[]')",[P1]);
await bad("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at) values($1,$2,'CONTRADICTS','external_url','x','https://x.org',now())",[B,hyp]);
await bad("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at) values($1,$2,'CONTRADICTS','external_url','x','https://x.org',now())",[A,hyp]);
const Bproject=(await one("insert into research_projects(user_id,name) values($1,'B project') returning id",[B])).id;
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[Bproject,'HYPOTHESIS',"Cites A's paper",'',JSON.stringify([paperEv()])]);
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[Bproject,'HYPOTHESIS',"Cites A's experiment",'',JSON.stringify([{stance:'SUPPORTS',source_kind:'experiment',item_id:EXP_P2}])]);
assert.equal((await q("update research_claims set statement='hijack' where id=$1",[hyp])).affectedRows,0);
assert.equal((await q('delete from research_claims where id=$1',[fact])).affectedRows,0);
assert.equal((await q("update research_claim_evidence set stance='LIMITATION' where claim_id=$1",[fact])).affectedRows,0);
assert.equal((await q('delete from research_claim_evidence where claim_id=$1',[fact])).affectedRows,0);
const mine=(await save('HYPOTHESIS','B own claim',[urlEv()],Bproject)).id;
await bad('update research_claims set user_id=$1 where id=$2',[A,mine]);
await as(A);
assert.equal((await one('select count(*)::int n from research_claims where id=$1',[hyp])).n,1,'A data untouched by B');
assert.equal((await one('select statement from research_claims where id=$1',[hyp])).statement,'The planet retains an atmosphere');
assert.equal((await q('select * from research_claims where id=$1',[mine])).rows.length,0);
ok('other users cannot read, write, spoof, cite or cascade into someone else\'s claims, evidence, papers or experiments');

// 11. Anonymous (not signed in) role
await db.exec('reset role; set role anon');
await bad('select * from research_claims');await bad('select * from research_claim_evidence');await bad('select * from research_claim_overview');
await bad("select save_research_claim($1,'HYPOTHESIS','anon','','[]')",[P1]);
await as(A);
ok('anon role has no access to claims, evidence, view or RPC');

// 12. Caps
await as(C);
const Cp=(await one("insert into research_projects(user_id,name) values($1,'C') returning id",[C])).id;
await q("insert into research_claims(user_id,project_id,claim_type,statement) select $1,$2,'HYPOTHESIS','H'||n from generate_series(1,500) n",[C,Cp]);
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS','one too many')",[C,Cp],'Claim limit');
const firstC=(await one('select id from research_claims limit 1')).id;
await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at) select $1,$2,'SUPPORTS','external_url','S'||n,'https://x.org/'||n,now() from generate_series(1,50) n",[C,firstC]);
await bad("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,retrieved_at) values($1,$2,'SUPPORTS','external_url','S51','https://x.org/51',now())",[C,firstC],'per claim');
ok('per-user claim cap (500) and per-claim evidence cap (50) enforced');

// 13. Cascades
await as(A);
await q('delete from research_projects where id=$1',[P1]);
assert.equal((await one('select count(*)::int n from research_claims where project_id=$1',[P1])).n,0);
assert.equal((await one('select count(*)::int n from research_claim_evidence e where not exists(select 1 from research_claims c where c.id=e.claim_id)')).n,0);
await db.exec('reset role');
await q('delete from auth.users where id in ($1,$2)',[A,C]);
assert.equal((await one('select (select count(*) from research_claims)::int c,(select count(*) from research_claim_evidence)::int e')).c,1,'only B claim remains after deleting accounts A and C');
assert.equal((await one('select count(*)::int n from research_claim_evidence')).n,1);
ok('project deletion and account deletion cascade to claims and evidence');
console.log(`\nclaims database tests: ${passed} groups passed`);
} catch(error){console.error('FAILED:',error);process.exitCode=1;} finally {await db.close();}
