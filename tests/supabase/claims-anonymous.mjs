// PGlite tests: guests created by supabase.auth.signInAnonymously() (frontend/supabase-backend.js).
//
// Documented Supabase model (https://supabase.com/docs/guides/auth/auth-anonymous):
//   * an anonymous user uses the `authenticated` Postgres role, NOT the `anon` role;
//   * its JWT carries is_anonymous=true (readable through auth.jwt());
//   * its auth.users row has a null email and is_anonymous=true.
// This test models that. It is NOT a Supabase test: GoTrue, PostgREST and the real auth.uid()/auth.jwt() are not
// involved; both functions are shimmed below (JWT claims are passed as request.jwt.claims JSON, the way PostgREST
// does, rather than the legacy request.jwt.claim.sub the older test uses). Real-Supabase checks are listed in
// docs/architecture/SUPABASE_VALIDATION_CHECKLIST.md.
import {PGlite} from '@electric-sql/pglite';
import {vector} from '@electric-sql/pglite-pgvector';
import {readFile,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const db=new PGlite({extensions:{vector}});
const q=(sql,params)=>db.query(sql,params);
const one=async(sql,params)=>(await q(sql,params)).rows[0];
const bad=async(sql,params,pattern)=>{await assert.rejects(q(sql,params),pattern?{message:new RegExp(pattern,'i')}:undefined,sql.slice(0,90));};
// Impersonate a JWT the way PostgREST does: role switch + the claims JSON.
const session=async(id,{anonymous,role='authenticated'})=>{
  const claims=JSON.stringify({sub:id,role,aud:'authenticated',is_anonymous:anonymous});
  await db.exec(`reset role; set role ${role}; select set_config('request.jwt.claims','${claims}',false); select set_config('request.jwt.claim.sub','',false)`);
};
const guest=id=>session(id,{anonymous:true});
const member=id=>session(id,{anonymous:false});
let passed=0;const ok=name=>{passed++;console.log('ok - '+name);};
try {
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon,authenticated;
create schema auth;
create table auth.users(id uuid primary key,email text,is_anonymous boolean not null default false,raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub'))::uuid$$;
create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claim',true),''),nullif(current_setting('request.jwt.claims',true),''))::jsonb$$;
grant usage on schema public,auth to authenticated,anon,service_role; grant execute on function auth.uid(),auth.jwt() to authenticated;`);
for(const file of (await readdir('supabase/migrations')).sort())await db.exec(await readFile('supabase/migrations/'+file,'utf8'));

const G1='11111111-1111-4111-8111-111111111111',G2='22222222-2222-4222-8222-222222222222',M='33333333-3333-4333-8333-333333333333';
// Two anonymous guests (null email, is_anonymous) and one permanent member.
await q('insert into auth.users(id,email,is_anonymous) values($1,null,true),($2,null,true),($3,$4,false)',[G1,G2,M,'member@example.org']);

// 1. Modelled identity of a guest
await guest(G1);
assert.equal((await one('select current_user u')).u,'authenticated','a guest runs as the authenticated role, not anon');
assert.equal((await one('select auth.uid() id')).id,G1);
assert.equal((await one("select auth.jwt()->>'is_anonymous' a")).a,'true');
await db.exec('reset role');
assert.equal((await one('select (email is null) n,is_anonymous from auth.users where id=$1',[G1])).n,true);
assert.equal((await one('select count(*)::int n from public.profiles where id in ($1,$2)',[G1,G2])).n,2,'the profile trigger runs for guests with no email');
ok('a guest is the authenticated role with is_anonymous=true, null email, and still gets a profile row');

// 2. A guest can use Research Memory end to end, with every integrity rule intact
await guest(G1);
const P=(await one("insert into research_projects(user_id,name) values($1,'Guest project') returning id",[G1])).id;
const PDF=(await one("insert into saved_papers(user_id,title,pages) values($1,'Transit survey',$2) returning id",[G1,JSON.stringify([{page:1,text:'We detect the ﬁnal transit depth of 0.9 percent.\nThe planet shows no atmosphere signal at all.'},{page:2,text:'Second page text with distinct wording.'}])])).id;
const save=(type,statement,evidence=[],project=P)=>one('select save_research_claim($1,$2,$3,$4,$5::jsonb) as id',[project,type,statement,'',JSON.stringify(evidence)]);
const paperEv=(over={})=>({stance:'SUPPORTS',source_kind:'saved_paper',saved_paper_id:PDF,page:1,...over});
const fact=(await save('FACT','The transit depth is about 0.9 percent',[paperEv({excerpt:'detect the final TRANSIT depth'})])).id;
assert.equal((await one('select excerpt_verified from research_claim_evidence where claim_id=$1',[fact])).excerpt_verified,true);
const o=await one('select is_established,evidence_state from research_claim_overview where id=$1',[fact]);
assert.deepEqual(o,{is_established:true,evidence_state:'supported'});
await bad("select save_research_claim($1,'FACT','No evidence','','[]')",[P],'supporting');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P,'HYPOTHESIS','Fabricated quote','',JSON.stringify([paperEv({excerpt:'the planet has a thick hydrogen atmosphere'})])],'not found on page');
await bad('select save_research_claim($1,$2,$3,$4,$5::jsonb)',[P,'HYPOTHESIS','11 characters','',JSON.stringify([paperEv({excerpt:'We detect t'})])],'check constraint'); // 11 chars: rejected
const twelve=(await save('HYPOTHESIS','12 characters',[paperEv({excerpt:'We detect th'})])).id; // 12 chars: accepted and verified on the page
assert.equal((await one('select excerpt_verified from research_claim_evidence where claim_id=$1',[twelve])).excerpt_verified,true);
const hyp=(await save('HYPOTHESIS','The planet retains an atmosphere')).id;
const forged=(await q("insert into research_claim_evidence(user_id,claim_id,stance,source_kind,source_title,source_url,excerpt,excerpt_verified,retrieved_at) values($1,$2,'SUPPORTS','external_url','x','https://x.org','an unverifiable web quote',true,now()) returning excerpt_verified",[G1,hyp])).rows[0];
assert.equal(forged.excerpt_verified,false,'a guest cannot mark an excerpt verified');
ok('a guest can save claims; FACT-support, excerpt verification, 12-character minimum and database-set excerpt_verified all apply');

// 3. Guests are isolated from each other and from permanent members, in both directions
await member(M);
const MP=(await one("insert into research_projects(user_id,name) values($1,'Member project') returning id",[M])).id;
const MC=(await save('HYPOTHESIS','Member hypothesis',[],MP)).id;
await guest(G2);
const GP2=(await one("insert into research_projects(user_id,name) values($1,'Second guest') returning id",[G2])).id;
const G2C=(await save('HYPOTHESIS','Second guest hypothesis',[],GP2)).id;
await guest(G1);
assert.equal((await q('select id from research_claims where id in ($1,$2)',[MC,G2C])).rows.length,0,'guest sees no other user claims');
assert.equal((await q('select id from research_claim_overview where id in ($1,$2)',[MC,G2C])).rows.length,0);
assert.equal((await q('select id from research_claim_evidence where claim_id in ($1,$2)',[MC,G2C])).rows.length,0);
await bad("select save_research_claim($1,'HYPOTHESIS','Into another project','','[]')",[MP]);
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS','spoof')",[M,MP]);
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS','wrong owner')",[G1,MP]);
assert.equal((await q("update research_claims set statement='tampered' where id in ($1,$2)",[MC,G2C])).affectedRows,0);
assert.equal((await q('delete from research_claims where id in ($1,$2)',[MC,G2C])).affectedRows,0);
await member(M);
assert.equal((await q('select id from research_claims where id=$1',[MC])).rows.length,1,'member data untouched');
assert.equal((await q('select id from research_claims where id in ($1,$2)',[fact,hyp])).rows.length,0,'a member sees no guest claims');
ok('guest and member data are mutually isolated (read, spoofed owner, cross-project, update, delete)');

// 4. The anon API-key role is a different thing and has no access
await db.exec('reset role; set role anon');
await bad('select * from research_claims');await bad('select * from research_claim_overview');
await bad("select save_research_claim($1,'HYPOTHESIS','x','','[]')",[P]);
// An authenticated-role token with no usable sub cannot write either.
await db.exec(`reset role; set role authenticated; select set_config('request.jwt.claims','{"role":"authenticated","is_anonymous":true}',false)`);
await bad("select save_research_claim($1,'HYPOTHESIS','x','','[]')",[P]);
assert.equal((await q('select * from research_claims')).rows.length,0);
ok('the anon role, and an authenticated token without a subject, have no access');

// 5. No claims table logic depends on the is_anonymous claim (stale-claim window after identity linking)
await db.exec('reset role');
await q('update auth.users set is_anonymous=false,email=$2 where id=$1',[G1,'linked@example.org']); // guest links an identity
await guest(G1); // token still carries the stale is_anonymous=true claim
assert.equal((await q('select id from research_claims where id=$1',[fact])).rows.length,1,'stale claim does not block access');
await save('HYPOTHESIS','Written with a stale anonymous claim',[],P);
await member(G1); // refreshed token
assert.equal((await q('select id from research_claims where project_id=$1',[P])).rows.length,4,'same data after conversion');
await db.exec('reset role');
assert.equal((await one("select count(*)::int n from pg_policies where schemaname='public' and (qual ilike '%is_anonymous%' or with_check ilike '%is_anonymous%')")).n,0);
ok('conversion keeps the same data; no policy reads is_anonymous, so guests and permanent users are treated identically');

// 6. Caps are per user id, not per person (finding R2, characterised not fixed)
await q('update auth.users set is_anonymous=true,email=null where id=$1',[G1]);
await guest(G2);
await q("insert into research_claims(user_id,project_id,claim_type,statement) select $1,$2,'HYPOTHESIS','H'||n from generate_series(1,499) n",[G2,GP2]); // 1 already exists
await bad("insert into research_claims(user_id,project_id,claim_type,statement) values($1,$2,'HYPOTHESIS','501st')",[G2,GP2],'Claim limit');
await guest(G1);
await save('HYPOTHESIS','A different guest is unaffected by G2 cap',[],P);
ok('R2 characterised: the 500-claim cap binds one user id only; another anonymous user id is unaffected (abuse control must come from Supabase rate limits/CAPTCHA)');

// 7. Cleaning up stale anonymous users is not blocked by claims
await db.exec('reset role');
await q('delete from auth.users where id=$1',[G2]);
assert.equal((await one('select count(*)::int n from research_claims where user_id=$1',[G2])).n,0);
assert.equal((await one('select count(*)::int n from research_claim_evidence where user_id=$1',[G2])).n,0);
ok('deleting an anonymous user cascades to its claims and evidence');
console.log(`\nclaims anonymous-user tests: ${passed} groups passed (PGlite, modelled Supabase auth; not a Supabase test)`);
} catch(error){console.error('FAILED:',error);process.exitCode=1;} finally {await db.close();}
