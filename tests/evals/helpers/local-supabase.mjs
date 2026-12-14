/**
 * A local, hermetic Supabase-compatible backend for evaluation-pipeline tests.
 *
 * What is REAL:  @supabase/supabase-js (auth + PostgREST client), the repository's SQL migrations
 *                (RLS, consume_research_quota, save_research_turn) running in PGlite, and the actual
 *                supabase/functions/research/handler.js with its real research() code path.
 * What is STUBBED: only the outside world the handler reaches over fetch (Groq, Wikipedia), so tests
 *                need no network or secrets. Fault injection hooks simulate outages and timeouts.
 *
 * It speaks just enough of GoTrue and PostgREST for the client calls the pipeline makes.
 */
import http from 'node:http';
import {createHmac, randomUUID, timingSafeEqual} from 'node:crypto';
import {readFile, readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {vector} from '@electric-sql/pglite-pgvector';
import {createClient} from '@supabase/supabase-js';
import {makeHandler} from '../../../supabase/functions/research/handler.js';

const JWT_SECRET = 'local-test-jwt-secret';
export const PUBLISHABLE_KEY = 'sb_publishable_local_test_key';
const IDENT = /^[a-z_][a-z0-9_]*$/;
const TABLES = new Set(['chats', 'messages']);
const b64 = value => Buffer.from(value).toString('base64url');
const sign = payload => {
  const body = b64(JSON.stringify({alg: 'HS256', typ: 'JWT'})) + '.' + b64(JSON.stringify(payload));
  return body + '.' + createHmac('sha256', JWT_SECRET).update(body).digest('base64url');
};
function verify(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const expected = createHmac('sha256', JWT_SECRET).update(parts[0] + '.' + parts[1]).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  return claims.exp * 1000 > Date.now() ? claims : null;
}
const jsonText = value => JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? Number(v) : v));

export async function startLocalSupabase({providerBehavior} = {}) {
  const db = new PGlite({extensions: {vector}});
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
alter default privileges in schema public grant execute on functions to anon,authenticated;
create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema public,auth to authenticated,anon,service_role; grant execute on function auth.uid() to authenticated;`);
  for (const file of (await readdir('supabase/migrations')).sort()) await db.exec(await readFile('supabase/migrations/' + file, 'utf8'));

  const users = new Map(); // email -> {id, password}
  const refreshTokens = new Map(); // refresh token -> user id
  const stats = {functionCalls: 0, restCalls: 0, tokenGrants: 0, refreshGrants: 0, logouts: 0, perQuestion: new Map()};
  const hooks = {function: null, rest: null, auth: null}; // async (info) => undefined | {status, body} | 'drop' | {delayMs}
  let queue = Promise.resolve();
  const exclusive = task => (queue = queue.then(task, task));

  async function asUser(userId, work) {
    return exclusive(() => db.transaction(async tx => {
      await tx.exec('set local role authenticated');
      await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [userId]);
      return work(tx);
    }));
  }
  const userSession = (id, email) => {
    const access = sign({sub: id, email, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600});
    const refresh = 'rt_' + randomUUID();
    refreshTokens.set(refresh, id);
    return {access_token: access, token_type: 'bearer', expires_in: 3600, refresh_token: refresh,
      user: {id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString()}};
  };

  const handlerEnv = {SUPABASE_URL: '', SUPABASE_ANON_KEY: PUBLISHABLE_KEY, GROQ_API_KEY: 'local-stub', ALLOWED_ORIGINS: ''};
  const handler = makeHandler({
    createClient,
    env: handlerEnv,
    embed: async () => { throw new Error('no embedding model in tests'); },
    fetcher: async (url, options) => providerStub(String(url), options),
  });

  async function providerStub(url, options) {
    const reply = data => new Response(JSON.stringify(data), {headers: {'Content-Type': 'application/json'}});
    if (url.includes('wikipedia.org')) {
      const search = decodeURIComponent(new URL(url).searchParams.get('gsrsearch') || 'astronomy');
      if (providerBehavior) { const override = await providerBehavior({kind: 'wikipedia', question: search}); if (override) return override; }
      return reply({query: {pages: {1: {pageid: 1, index: 1, title: 'Astronomy reference', extract: `Reference text relevant to: ${search.slice(0, 80)}.`}}}});
    }
    const body = JSON.parse(options?.body || '{}');
    const system = body.messages?.[0]?.content || '';
    const user = body.messages?.[1]?.content || '';
    if (system.startsWith('Verify each')) {
      const {claims} = JSON.parse(user);
      return reply({choices: [{message: {content: JSON.stringify({claims: claims.map(c => ({id: c.id, status: 'supported', evidence: c.snippets.map(s => ({citation: s.citation, quote: s.text}))}))})}}]});
    }
    if (system.startsWith('You are SpaceMind, a friendly')) {
      const question = (user.match(/"question"\s*:\s*"([^"]*)"/) || [])[1] || '';
      return reply({choices: [{message: {content: JSON.stringify({mode: 'research', query: question || 'astronomy'})}}]});
    }
    let asked = user;
    try { asked = JSON.parse(user).question ?? user; } catch { /* plain-text prompt */ }
    const question = String(asked).slice(0, 90).replace(/\s+/g, ' ');
    if (providerBehavior) { const override = await providerBehavior({kind: 'answer', question, body}); if (override) return override; }
    return reply({choices: [{message: {content: JSON.stringify({answer: `Evidence-based answer ${randomUUID().slice(0, 8)} for: ${question} [1]`, confident: true, follow_up_questions: ['What else?']})}}]});
  }

  function params(queryString) {
    const reserved = new Set(['select', 'order', 'limit', 'offset']);
    const out = {select: '*', filters: [], order: null, limit: null};
    for (const [key, value] of new URLSearchParams(queryString)) {
      if (key === 'select') out.select = value;
      else if (key === 'order') out.order = value;
      else if (key === 'limit') out.limit = Number(value);
      else if (!reserved.has(key)) out.filters.push([key, value]);
    }
    const cols = out.select === '*' ? ['*'] : out.select.split(',');
    if (!cols.every(c => c === '*' || IDENT.test(c))) throw Object.assign(new Error('bad select'), {status: 400});
    out.cols = cols.join(',');
    return out;
  }
  function where(filters, values) {
    const clauses = filters.map(([col, raw]) => {
      if (!IDENT.test(col)) throw Object.assign(new Error('bad filter'), {status: 400});
      const [op, ...rest] = raw.split('.'); const operand = rest.join('.');
      if (op === 'eq') { values.push(operand); return `${col} = $${values.length}`; }
      if (op === 'in') { const items = operand.replace(/^\(|\)$/g, '').split(','); const marks = items.map(item => { values.push(item); return `$${values.length}`; }); return `${col} in (${marks.join(',')})`; }
      throw Object.assign(new Error('unsupported operator ' + op), {status: 400});
    });
    return clauses.length ? ' where ' + clauses.join(' and ') : '';
  }

  async function rest(req, url, bodyText, claims) {
    const parts = url.pathname.split('/').filter(Boolean); // rest v1 <name> | rest v1 rpc <fn>
    const accept = req.headers.accept || '';
    const wantsObject = accept.includes('application/vnd.pgrst.object+json');
    if (parts[2] === 'rpc') {
      const fn = parts[3]; if (!IDENT.test(fn)) return {status: 404, body: {message: 'unknown function'}};
      const args = bodyText ? JSON.parse(bodyText) : {};
      const names = Object.keys(args); if (!names.every(n => IDENT.test(n))) return {status: 400, body: {message: 'bad argument'}};
      const values = names.map(n => (args[n] !== null && typeof args[n] === 'object' ? JSON.stringify(args[n]) : args[n]));
      const sql = `select * from public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')})`;
      const result = await asUser(claims.sub, tx => tx.query(sql, values));
      const fields = result.fields.map(f => f.name);
      const data = fields.length === 1 && fields[0] === fn ? result.rows[0]?.[fn] ?? null : result.rows;
      return {status: 200, body: data};
    }
    const table = parts[2];
    if (!TABLES.has(table)) return {status: 404, body: {message: `relation ${table} is not exposed in tests`}};
    const q = params(url.search.slice(1)); const values = [];
    let sql; let result;
    if (req.method === 'GET') {
      sql = `select ${q.cols} from public.${table}${where(q.filters, values)}`;
      if (q.order) { const [col, dir] = q.order.split('.'); if (!IDENT.test(col)) throw Object.assign(new Error('bad order'), {status: 400}); sql += ` order by ${col} ${dir === 'desc' ? 'desc' : 'asc'}`; }
      if (Number.isInteger(q.limit)) sql += ` limit ${q.limit}`;
      result = await asUser(claims.sub, tx => tx.query(sql, values));
    } else if (req.method === 'POST') {
      const rows = [].concat(JSON.parse(bodyText)); const cols = Object.keys(rows[0]);
      if (!cols.every(c => IDENT.test(c))) throw Object.assign(new Error('bad column'), {status: 400});
      const tuples = rows.map(row => `(${cols.map(c => { values.push(row[c]); return `$${values.length}`; }).join(',')})`);
      sql = `insert into public.${table}(${cols.join(',')}) values ${tuples.join(',')} returning ${q.cols}`;
      result = await asUser(claims.sub, tx => tx.query(sql, values));
      if (!(req.headers.prefer || '').includes('return=representation')) return {status: 201, body: undefined};
    } else if (req.method === 'DELETE') {
      sql = `delete from public.${table}${where(q.filters, values)} returning id`;
      result = await asUser(claims.sub, tx => tx.query(sql, values));
      return {status: 204, body: undefined};
    } else return {status: 405, body: {message: 'method not allowed'}};
    if (wantsObject) {
      if (result.rows.length !== 1) return {status: 406, body: {code: 'PGRST116', details: `The result contains ${result.rows.length} rows`, hint: null, message: 'JSON object requested, multiple (or no) rows returned'}};
      return {status: req.method === 'POST' ? 201 : 200, body: result.rows[0], contentType: 'application/vnd.pgrst.object+json; charset=utf-8'};
    }
    return {status: req.method === 'POST' ? 201 : 200, body: result.rows};
  }

  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://local');
    const send = ({status, body, contentType}) => {
      const text = body === undefined ? '' : jsonText(body);
      res.writeHead(status, {'Content-Type': contentType || 'application/json'}); res.end(text);
    };
    try {
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (url.pathname.startsWith('/auth/v1/')) {
        if (hooks.auth) { const o = await hooks.auth({path: url.pathname}); if (o === 'drop') return req.socket.destroy(); if (o?.status) return send(o); }
        if (url.pathname === '/auth/v1/token') {
          const grant = url.searchParams.get('grant_type'); const body = JSON.parse(bodyText || '{}');
          if (grant === 'password') {
            stats.tokenGrants++;
            const user = users.get(body.email);
            if (!user || user.password !== body.password) return send({status: 400, body: {code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials'}});
            return send({status: 200, body: userSession(user.id, body.email)});
          }
          if (grant === 'refresh_token') {
            stats.refreshGrants++;
            const id = refreshTokens.get(body.refresh_token);
            if (!id) return send({status: 400, body: {code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token'}});
            refreshTokens.delete(body.refresh_token);
            const email = [...users.entries()].find(([, u]) => u.id === id)?.[0];
            return send({status: 200, body: userSession(id, email)});
          }
        }
        if (url.pathname === '/auth/v1/user') {
          const claims = verify(bearer);
          if (!claims) return send({status: 401, body: {code: 401, error_code: 'bad_jwt', msg: 'invalid JWT'}});
          return send({status: 200, body: {id: claims.sub, email: claims.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString()}});
        }
        if (url.pathname === '/auth/v1/logout') { stats.logouts++; return send({status: 204}); }
        return send({status: 404, body: {msg: 'not found'}});
      }
      if (req.headers.apikey !== PUBLISHABLE_KEY) return send({status: 401, body: {message: 'No API key found in request'}});
      const claims = verify(bearer);
      if (!claims) return send({status: 401, body: {code: 'PGRST301', message: 'JWT invalid or expired'}});
      if (url.pathname === '/functions/v1/research') {
        stats.functionCalls++;
        const parsed = bodyText ? JSON.parse(bodyText) : {};
        const question = String(parsed.question || '');
        stats.perQuestion.set(question, (stats.perQuestion.get(question) || 0) + 1);
        if (hooks.function) {
          const o = await hooks.function({question, count: stats.functionCalls, perQuestion: stats.perQuestion.get(question), req});
          if (o === 'drop') return req.socket.destroy();
          if (o === 'hang') return; // never answer: client timeout
          if (o?.delayMs) await new Promise(r => setTimeout(r, o.delayMs));
          if (o?.status) return send(o);
        }
        const request = new Request(`http://local${url.pathname}`, {method: req.method, headers: req.headers, body: bodyText || undefined});
        const response = await handler(request);
        return send({status: response.status, body: await response.json()});
      }
      if (url.pathname.startsWith('/rest/v1/')) {
        stats.restCalls++;
        if (hooks.rest) { const o = await hooks.rest({method: req.method, path: url.pathname, body: bodyText}); if (o === 'drop') return req.socket.destroy(); if (o?.status) return send(o); }
        return send(await rest(req, url, bodyText, claims));
      }
      return send({status: 404, body: {message: 'not found'}});
    } catch (error) {
      const status = error.status || (error.code === '42501' ? 403 : 400);
      send({status, body: {code: error.code || 'PGRST000', message: error.message}});
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  // The research handler builds its own supabase-js clients from this env at request time.
  handlerEnv.SUPABASE_URL = url;
  return {
    url,
    publishableKey: PUBLISHABLE_KEY,
    stats,
    hooks,
    async addUser({email, password}) {
      const id = randomUUID();
      await exclusive(() => db.query('insert into auth.users(id,email) values($1,$2)', [id, email]));
      users.set(email, {id, password});
      return id;
    },
    /** Superuser SQL for assertions. */
    query: (sql, args) => exclusive(() => db.query(sql, args)),
    /** Simulate time passing so the real hourly quota window resets (the SQL function keys on now()). */
    advanceHour: () => exclusive(() => db.exec("update research_usage set window_start = window_start - interval '1 hour'")),
    close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
