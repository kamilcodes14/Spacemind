import { readResearchStream } from './research-stream.js';
import { createClient } from '@supabase/supabase-js';
// Ignore old account callbacks, including fragments from implicit flows.
const landing = new URL(location.href);
const fragment = new URLSearchParams(landing.hash.slice(1));
let clean = false;
for (const key of [
  'code',
  'sb_flow_id',
  'error',
  'error_code',
  'error_description',
  'access_token',
  'refresh_token',
  'provider_token',
  'provider_refresh_token',
]) {
  if (landing.searchParams.has(key) || fragment.has(key)) {
    landing.searchParams.delete(key);
    landing.hash = '';
    clean = true;
  }
}
if (clean) history.replaceState(history.state, '', landing.href);

// Preserve existing guests without opening or overwriting a saved account.
function guestStorageKey() {
  const previous =
    'sb-' + new URL(__SUPABASE_URL__).hostname.split('.')[0] + '-auth-token';
  try {
    if (JSON.parse(localStorage.getItem(previous))?.user?.is_anonymous === true)
      return previous;
  } catch {
    // The SDK also supports an in-memory session when storage is blocked.
  }
  return previous + '-guest';
}
const client = createClient(__SUPABASE_URL__, __SUPABASE_KEY__, {
  auth: {
    storageKey: guestStorageKey(),
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
  },
});

let sessionReady;
async function restoreWorkspace() {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (data?.session) return data.session.user?.is_anonymous === true;
  const guest = await client.auth.signInAnonymously({
    options: { data: { name: 'Researcher' } },
  });
  return !guest.error && guest.data?.session?.user?.is_anonymous === true;
}
const defaults = {
  depth: 'technical',
  mode: 'auto',
  scene: 'universe',
  motion: true,
  speed: 0.5,
  brightness: 0.65,
  quality: 'auto',
  font_size: 'medium',
};
function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
function checked({ data, error }) {
  if (error) {
    const status =
      error.name === 'AuthSessionMissingError'
        ? 401
        : error.status ||
          (['PGRST301', 'PGRST302'].includes(error.code) ? 401 : 400);
    const messages = {
      '23505': 'This item is already saved.',
      '23503': 'A related item is no longer available. Please refresh.',
      '23514':
        'This content exceeds the allowed size or has invalid fields. Please check it and try again.',
      '42501': 'You do not have access to this item.',
    };
    fail(messages[error.code] || error.message, status);
  }
  return data;
}
let checkingUser;
function user() {
  checkingUser ??= verifyGuest().finally(() => { checkingUser = undefined; });
  return checkingUser;
}
async function verifyGuest() {
  const data = checked(await client.auth.getUser());
  if (data?.user?.is_anonymous !== true)
    fail('Guest session expired. Refresh to reconnect.', 401);
  return data.user;
}
async function profile() {
  const u = await user();
  const { data, error } = await client
    .from('profiles')
    .select('name,settings')
    .eq('id', u.id)
    .single();
  if (error)
    fail('Your profile could not be loaded. Please refresh and try again.');
  return {
    id: u.id,
    email: u.email,
    anonymous: u.is_anonymous === true,
    name: data.name,
    settings: { ...defaults, ...data.settings },
  };
}
async function allRows(table, configure = (q) => q) {
  let rows = [];
  for (let offset = 0; ; offset += 500) {
    const batch = checked(
      await configure(client.from(table).select('*')).range(
        offset,
        offset + 499,
      ),
    );
    rows.push(...batch);
    if (batch.length < 500) return rows;
  }
}
async function invoke(name, body, method = 'POST') {
  const { data, error } = await client.functions.invoke(name, { body, method });
  if (error) {
    let detail;
    try {
      detail = await error.context?.json();
    } catch {}
    fail(
      detail?.detail ||
        'The research service is unavailable. Please try again.',
      error.context?.status || 503,
    );
  }
  return data;
}

// Browser tools stay accessible even if anonymous signup is disabled or offline.
// No local profile is ever sent to Supabase or used as a server identity.
let localGuest;
function localRequest(path, method, body) {
  localGuest ??= {
    id: crypto.randomUUID(),
    name: 'Guest',
    anonymous: true,
    localOnly: true,
    settings: { ...defaults },
  };
  if (path === '/auth/me') {
    if (method === 'PATCH')
      localGuest = {
        ...localGuest,
        name: body.name,
        settings: { ...defaults, ...body.settings },
      };
    if (method === 'GET' || method === 'PATCH') return localGuest;
  }
  if (path === '/chats' && method === 'GET') return [];
  if (path === '/capabilities' && method === 'GET')
    return { web_search: false };
  fail('This feature needs a guest connection. Refresh to try again.', 503);
}

async function request(path, options = {}) {
  const method = options.method || 'GET',
    body = options.body ? JSON.parse(options.body) : {};
  if (path.startsWith('/auth/') && path !== '/auth/me')
    fail('SpaceMind uses guest access only.', 404);
  if (path === '/learning-paths') {
    const r = await fetch('/assets/learning_paths.json');
    if (!r.ok) fail('Learning paths are unavailable.');
    return r.json();
  }
  sessionReady ??= restoreWorkspace().catch(() => false);
  if (!(await sessionReady)) return localRequest(path, method, body);
  if (path === '/auth/me') {
    if (method === 'GET') return profile();
    if (method === 'PATCH') {
      const u = await user();
      checked(
        await client
          .from('profiles')
          .update({ name: body.name, settings: body.settings })
          .eq('id', u.id),
      );
      return profile();
    }
  }
  const u = await user();
  if (path === '/chats') {
    if (method === 'GET')
      return allRows('chats', (q) =>
        q
          .eq('user_id', u.id)
          .order('pinned', { ascending: false })
          .order('updated_at', { ascending: false })
          .order('id'),
      );
    if (method === 'POST')
      return checked(
        await client
          .from('chats')
          .insert({ user_id: u.id, title: 'New chat' })
          .select()
          .single(),
      );
    if (method === 'DELETE') {
      checked(await client.from('chats').delete().eq('user_id', u.id));
      return { ok: true };
    }
  }
  if (path.startsWith('/chats/')) {
    const id = path.slice(7);
    if (method === 'GET') {
      const chat = checked(
        await client
          .from('chats')
          .select('*')
          .eq('id', id)
          .eq('user_id', u.id)
          .single(),
      );
      chat.messages = await allRows('messages', (q) =>
        q.eq('chat_id', id).order('id'),
      );
      return chat;
    }
    if (method === 'PATCH') {
      checked(
        await client
          .from('chats')
          .update({ title: body.title, pinned: body.pinned })
          .eq('id', id)
          .eq('user_id', u.id)
          .select('id')
          .single(),
      );
      return { ok: true };
    }
    if (method === 'DELETE') {
      checked(
        await client
          .from('chats')
          .delete()
          .eq('id', id)
          .eq('user_id', u.id)
          .select('id')
          .single(),
      );
      return { ok: true };
    }
  }
  if (path === '/projects') {
    if (method === 'GET')
      return checked(
        await client
          .from('research_projects')
          .select('*')
          .eq('user_id', u.id)
          .order('created_at', { ascending: false }),
      );
    if (method === 'POST')
      return checked(
        await client
          .from('research_projects')
          .insert({ user_id: u.id, name: body.name })
          .select()
          .single(),
      );
  }
  if (path.startsWith('/projects/')) {
    const id = path.slice(10);
    if (method === 'GET')
      return {
        project: checked(
          await client
            .from('research_projects')
            .select('*')
            .eq('id', id)
            .eq('user_id', u.id)
            .single(),
        ),
        items: checked(
          await client
            .from('research_project_items')
            .select('*')
            .eq('project_id', id)
            .eq('user_id', u.id)
            .order('created_at'),
        ),
      };
    if (method === 'PATCH')
      return checked(
        await client
          .from('research_projects')
          .update({ notes: body.notes })
          .eq('id', id)
          .eq('user_id', u.id)
          .select()
          .single(),
      );
    if (method === 'DELETE') {
      checked(
        await client
          .from('research_projects')
          .delete()
          .eq('id', id)
          .eq('user_id', u.id)
          .select('id')
          .single(),
      );
      return { ok: true };
    }
  }
  if (path === '/project-items' && method === 'POST')
    return checked(
      await client
        .from('research_project_items')
        .insert({
          user_id: u.id,
          project_id: body.project_id,
          title: body.title,
          paper_id: body.paper_id || null,
          chat_id: body.chat_id || null,
          execution: body.execution || null,
        })
        .select('id')
        .single(),
    );
  if (path.startsWith('/project-items/') && method === 'DELETE') {
    checked(
      await client
        .from('research_project_items')
        .delete()
        .eq('id', path.slice(15))
        .eq('user_id', u.id)
        .select('id')
        .single(),
    );
    return { ok: true };
  }
  if (path === '/papers') {
    if (method === 'GET')
      return checked(
        await client
          .from('saved_papers')
          .select('id,title,metadata,collection_id,notes,created_at')
          .eq('user_id', u.id)
          .order('created_at', { ascending: false })
          .limit(500),
      );
    if (method === 'POST')
      return checked(
        await client
          .from('saved_papers')
          .insert({
            user_id: u.id,
            title: body.title,
            metadata: body.metadata || {},
            pages: body.pages || [],
            collection_id: body.collection_id || null,
          })
          .select('id,title')
          .single(),
      );
  }
  if (path.startsWith('/papers/')) {
    const id = path.slice(8);
    if (method === 'GET')
      return checked(
        await client
          .from('saved_papers')
          .select('*')
          .eq('id', id)
          .eq('user_id', u.id)
          .single(),
      );
    if (method === 'PATCH')
      return checked(
        await client
          .from('saved_papers')
          .update({
            ...(typeof body.notes === 'string' ? { notes: body.notes } : {}),
            ...('collection_id' in body
              ? { collection_id: body.collection_id || null }
              : {}),
          })
          .eq('id', id)
          .eq('user_id', u.id)
          .select('id')
          .single(),
      );
    if (method === 'DELETE') {
      checked(
        await client
          .from('saved_papers')
          .delete()
          .eq('id', id)
          .eq('user_id', u.id),
      );
      return { ok: true };
    }
  }
  if (path === '/collections') {
    if (method === 'GET')
      return checked(
        await client
          .from('paper_collections')
          .select('*')
          .eq('user_id', u.id)
          .order('name'),
      );
    if (method === 'POST')
      return checked(
        await client
          .from('paper_collections')
          .insert({ user_id: u.id, name: body.name })
          .select()
          .single(),
      );
  }
  if (path.startsWith('/notes/')) {
    const chat_id = path.slice(7);
    if (method === 'GET')
      return (
        checked(
          await client
            .from('chat_notes')
            .select('note')
            .eq('chat_id', chat_id)
            .eq('user_id', u.id)
            .maybeSingle(),
        ) || { note: '' }
      );
    return checked(
      await client
        .from('chat_notes')
        .upsert({ chat_id, user_id: u.id, note: body.note })
        .select()
        .single(),
    );
  }
  if (path === '/topics') {
    if (method === 'GET')
      return checked(
        await client
          .from('research_topics')
          .select('*')
          .eq('user_id', u.id)
          .order('created_at'),
      );
    if (method === 'POST')
      return checked(
        await client
          .from('research_topics')
          .insert({ user_id: u.id, topic: body.topic })
          .select()
          .single(),
      );
  }
  if (path.startsWith('/topics/') && method === 'DELETE') {
    checked(
      await client
        .from('research_topics')
        .delete()
        .eq('id', path.slice(8))
        .eq('user_id', u.id),
    );
    return { ok: true };
  }
  if (path === '/alerts')
    return checked(
      await client
        .from('paper_alerts')
        .select('*')
        .eq('user_id', u.id)
        .order('created_at', { ascending: false })
        .limit(100),
    );
  if (path.startsWith('/alerts/') && method === 'PATCH') {
    checked(
      await client
        .from('paper_alerts')
        .update({ seen: true })
        .eq('id', path.slice(8))
        .eq('user_id', u.id),
    );
    return { ok: true };
  }
  if (path === '/feedback')
    return checked(
      await client
        .from('answer_feedback')
        .upsert({
          message_id: body.message_id,
          user_id: u.id,
          rating: body.rating,
        })
        .select('rating')
        .single(),
    );
  if (path === '/discovery') return invoke('paper-discovery', body);
  if (path === '/space-data') return invoke('space-data', body);
  if (path === '/ask') {
    if (!options.onEvent) return invoke('research', body);
    const session = checked(await client.auth.getSession())?.session;
    if (session?.user?.is_anonymous !== true)
      fail('Guest session expired. Refresh to reconnect.', 401);
    const response = await fetch(__SUPABASE_URL__ + '/functions/v1/research', {
      method: 'POST',
      signal: options.signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        apikey: __SUPABASE_KEY__,
        Authorization: 'Bearer ' + session.access_token,
      },
      body: JSON.stringify({ ...body, stream: true }),
    });
    return readResearchStream(response, options.onEvent);
  }
  if (path === '/capabilities') return invoke('research', undefined, 'GET');
  if (path === '/library')
    return allRows('paper_library', (q) => q.order('doc_id'));
  if (path === '/export') {
    const [p, chats, messages] = await Promise.all([
      profile(),
      allRows('chats', (q) => q.eq('user_id', u.id).order('id')),
      allRows('messages', (q) => q.order('id')),
    ]);
    const [papers, collections, notes, topics, projects, project_items] =
      await Promise.all(
        [
          'saved_papers',
          'paper_collections',
          'chat_notes',
          'research_topics',
          'research_projects',
          'research_project_items',
        ].map((t) => allRows(t, (q) => q.eq('user_id', u.id))),
      );
    return {
      profile: p,
      papers,
      collections,
      notes,
      topics,
      projects,
      project_items,
      chats: chats.map((c) => ({
        ...c,
        messages: messages.filter((m) => m.chat_id === c.id),
      })),
    };
  }
  fail('Unknown request.', 404);
}
client.auth.onAuthStateChange((event) => {
  // Never await an auth method inside this callback (SDK locks can deadlock).
  if (event === 'SIGNED_OUT')
    setTimeout(
      () => window.dispatchEvent(new Event('spacemind-signed-out')),
      0,
    );
});
// Begin guest validation while the deferred science and PDF bundles load.
// Only the initial application boot consumes this promise. Later reads revalidate.
const initialProfile = request('/auth/me');
initialProfile.catch(() => {});
window.SpaceMindBackend = { request, provider: 'supabase', initialProfile };
