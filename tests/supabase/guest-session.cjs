const vm = require('node:vm'),
  fs = require('node:fs'),
  assert = require('node:assert/strict'),
  { webcrypto } = require('node:crypto');
const bundle = require('esbuild').buildSync({
  entryPoints: ['frontend/supabase-backend.js'],
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  write: false,
  define: {
    __SUPABASE_URL__: JSON.stringify('https://example.supabase.co'),
    __SUPABASE_KEY__: JSON.stringify('sb_publishable_test'),
  },
}).outputFiles[0].text;
let signups = 0,
  mode = 'guest',
  blocked = false;
const values = new Map();
const uid = '11111111-1111-4111-8111-111111111111',
  user = {
    id: uid,
    email: 'test@example.com',
    role: 'authenticated',
    aud: 'authenticated',
    user_metadata: { name: 'Test' },
  };
const token =
  Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url') +
  '.' +
  Buffer.from(
    JSON.stringify({ sub: uid, exp: Math.floor(Date.now() / 1000) + 3600 }),
  ).toString('base64url') +
  '.test';
function page(url) {
  const location = {
    href: url,
    origin: new URL(url).origin,
    hash: new URL(url).hash,
    assign(u) {
      this.assigned = u;
    },
  };
  const storage = {
    getItem: (k) => values.get(k) ?? null,
    setItem(k, v) {
      if (blocked) throw new Error('blocked');
      values.set(k, v);
    },
    removeItem: (k) => values.delete(k),
  };
  const context = {
    console,
    URL,
    URLSearchParams,
    Headers,
    Request,
    Response,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    crypto: webcrypto,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    AbortSignal,
    structuredClone,
    location,
    localStorage: storage,
    sessionStorage: storage,
    navigator: {},
    WebSocket: class {},
    document: {
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    Event: class {},
    history: {
      state: null,
      replaceState(_, __, u) {
        location.href = u;
        location.hash = new URL(u).hash;
      },
    },
    fetch: async (input, opts = {}) => {
      const u = new URL(
        typeof input === 'string' ? input : input.url,
        location.href,
      );
      requests.push(u.pathname);
      let body;
      if (u.pathname.endsWith('/signup')) {
        signups++;
        if (mode === 'disabled')
          return Response.json(
            {
              code: 'anonymous_provider_disabled',
              message: 'Anonymous sign-ins are disabled',
            },
            {
              status: 422,
              headers: { 'x-supabase-api-version': '2024-01-01' },
            },
          );
        assert.equal(mode, 'guest');
        body = {
          access_token: token,
          refresh_token: 'fixture',
          expires_in: 3600,
          token_type: 'bearer',
          user: { ...user, is_anonymous: true, email: '' },
        };
      } else if (u.pathname.endsWith('/user'))
        body =
          mode === 'guest' ? { ...user, is_anonymous: true, email: '' } : user;
      else if (u.pathname.endsWith('/profiles'))
        body = { name: 'Test', settings: {} };
      else if (u.pathname.endsWith('/learning_paths.json'))
        body = [{ title: 'Orbit' }];
      else throw Error('Unexpected request ' + u.pathname);
      return Response.json(body);
    },
  };
  context.window = context;
  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(bundle, context);
  return context;
}
const requests = [];
const home = 'https://test.example/';
const legacyKey = 'sb-example-auth-token';
const me = (p) => p.SpaceMindBackend.request('/auth/me');
(async () => {
  assert.doesNotMatch(
    fs.readFileSync('frontend/index.html', 'utf8'),
    /Continue with Google|sessionSignIn|type="password"/i,
  );
  let p = page(home + '?code=obsolete&keep=1#access_token=private');
  assert.equal(p.location.href, home + '?keep=1');
  await assert.rejects(
    p.SpaceMindBackend.request('/auth/oauth', {
      method: 'POST',
      body: JSON.stringify({ provider: 'google' }),
    }),
    (e) => e.status === 404,
  );
  assert(!p.location.assigned);
  const profiles = await Promise.all([me(p), me(p)]);
  assert(
    profiles.every(
      (profile) =>
        profile.anonymous && !profile.localOnly && profile.id === uid,
    ),
  );
  assert.equal(signups, 1);
  p = page(home);
  assert.equal((await me(p)).id, uid);
  assert.equal(signups, 1);
  const guest = values.get(legacyKey + '-guest');
  assert(guest);
  values.clear();
  values.set(legacyKey, guest);
  assert.equal((await me(page(home))).id, uid);
  assert.equal(signups, 1, 'restore a guest from an older release');
  const account = JSON.stringify({
    ...JSON.parse(guest),
    user: { ...user, is_anonymous: false },
  });
  values.set(legacyKey, account);
  mode = 'disabled';
  const start = requests.length;
  p = page(home + '?error=access_denied&error_description=private');
  assert.equal(p.location.href, home);
  const local = await me(p);
  assert(local.localOnly && local.anonymous && local.id !== uid);
  assert.equal(values.get(legacyKey), account);
  assert.equal((await me(p)).id, local.id);
  for (const path of [
    '/ask',
    '/export',
    '/papers',
    '/space-data',
    '/chats/private',
  ])
    await assert.rejects(
      p.SpaceMindBackend.request(path),
      (e) => e.status === 503,
    );
  assert.deepEqual(requests.slice(start), ['/auth/v1/signup']);
  assert.equal(
    (await p.SpaceMindBackend.request('/learning-paths'))[0].title,
    'Orbit',
  );
  assert.notEqual((await me(page(home))).id, local.id);
  assert(!requests.some((path) => /authorize|token|settings/.test(path)));
  values.clear();
  blocked = true;
  assert((await me(page(home))).localOnly);
  console.log(
    'PASS: private anonymous sessions and isolated browser-only guest access.',
  );
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
