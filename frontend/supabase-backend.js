import { readResearchStream } from './research-stream.js';
import { createClient } from '@supabase/supabase-js';
// One owner for the callback: do not race automatic detection and a manual exchange.
const client = createClient(__SUPABASE_URL__, __SUPABASE_KEY__, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: false,
    flowType: 'pkce',
  },
});
// Restore an existing anonymous session or create one silently for a new visitor.
const ready = (async () => {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data?.session) {
    const { data: guest, error: guestError } = await client.auth.signInAnonymously({
      options: { data: { name: 'Researcher' } },
    });
    if (guestError) throw guestError;
    if (!guest?.session) throw new Error('Anonymous research session was not created.');
  }
})();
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
      email_not_confirmed:
        'Please confirm your email first. Check your inbox and spam folder, or resend the confirmation below.',
      invalid_credentials:
        'Email or password is incorrect. If you registered with Google, use Continue with Google.',
      over_email_send_rate_limit:
        'Please wait before requesting another email. Check your inbox and spam folder.',
    };
    fail(messages[error.code] || error.message, status);
  }
  return data;
}
async function user() {
  const data = checked(await client.auth.getUser());
  if (!data?.user) fail('Please sign in to continue.', 401);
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


async function saveScienceDataset(file) {
  await ready;
  const u = await user();
  if (!(file instanceof File)) fail('Choose a dataset file first.');
  if (file.size < 1 || file.size > 20 * 1024 * 1024)
    fail('Dataset files must be between 1 byte and 20 MiB.');
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (!['csv', 'json', 'xlsx', 'fits', 'fit'].includes(extension))
    fail('Supported dataset formats are CSV, JSON, XLSX and FITS.');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_. -]{0,240}$/.test(file.name))
    fail('Use a simple filename with letters, numbers, spaces, dots, underscores or hyphens.');
  const format = extension === 'fit' ? 'fits' : extension;
  const contentType = ({
    csv: 'text/csv',
    json: 'application/json',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fits: 'application/fits',
  })[format];
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
  const id = crypto.randomUUID();
  const objectPath = u.id + '/' + id + '.' + format;
  const storage = client.storage.from('science-datasets');
  const uploaded = await storage.upload(objectPath, file, { contentType, cacheControl: '3600', upsert: false });
  if (uploaded.error) fail(uploaded.error.message || 'Dataset upload failed.', 400);
  const saved = await client.from('science_datasets').insert({
    id, user_id: u.id, file_name: file.name, format, content_type: contentType,
    size_bytes: file.size, sha256, object_path: objectPath,
    inspection: { schema: 'spacemind.dataset-upload.v1', ingestion: 'browser_upload', validation: 'filename_size_and_checksum_only' },
  }).select('id,file_name,format,size_bytes,sha256,created_at').single();
  if (saved.error) {
    await storage.remove([objectPath]);
    checked(saved);
  }
  return saved.data;
}
async function listScienceDatasets() {
  await ready;
  const u = await user();
  return checked(await client.from('science_datasets')
    .select('id,file_name,format,size_bytes,sha256,created_at')
    .eq('user_id', u.id).order('created_at', { ascending: false }).limit(100));
}
async function downloadScienceDataset(id) {
  await ready;
  const u = await user();
  const row = checked(await client.from('science_datasets').select('object_path,file_name,sha256')
    .eq('id', id).eq('user_id', u.id).single());
  const result = await client.storage.from('science-datasets').download(row.object_path);
  if (result.error) fail(result.error.message || 'Dataset download failed.', 400);
  const digest = await crypto.subtle.digest('SHA-256', await result.data.arrayBuffer());
  const actual = Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
  if (actual !== row.sha256) fail('Dataset checksum mismatch. The stored file may be corrupted.', 503);
  return { file: result.data, fileName: row.file_name };
}
async function deleteScienceDataset(id) {
  await ready;
  const u = await user();
  const row = checked(await client.from('science_datasets').select('object_path')
    .eq('id', id).eq('user_id', u.id).single());
  checked(await client.from('science_datasets').delete().eq('id', id).eq('user_id', u.id));
  const removed = await client.storage.from('science-datasets').remove([row.object_path]);
  if (removed.error) fail('Dataset metadata was deleted, but its storage object could not be removed. Contact support with dataset ID ' + id + '.', 503);
  return { ok: true };
}

async function listScienceExperiments(projectId) {
  await ready;
  const u = await user();
  let query = client.from('science_experiments')
    .select('id,project_id,title,artifact_size_bytes,sha256,manifest,created_at')
    .eq('user_id', u.id).order('created_at', { ascending: false }).limit(100);
  if (projectId) query = query.eq('project_id', projectId);
  return checked(await query);
}
async function saveScienceExperiment(projectId, manifest, result) {
  await ready;
  const u = await user();
  if (typeof projectId !== 'string' || !projectId) fail('Choose a research project first.');
  if (!manifest || typeof manifest !== 'object' || !result || typeof result !== 'object') fail('Experiment manifest and result are required.');
  const id = crypto.randomUUID();
  const payload = JSON.stringify({schema:'spacemind.experiment-artifact.v1',manifest,result});
  const bytes = new TextEncoder().encode(payload);
  if (bytes.byteLength < 1 || bytes.byteLength > 10 * 1024 * 1024) fail('Experiment artifacts must be under 10 MiB.');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  const path = u.id + '/' + id + '.json';
  const uploaded = await client.storage.from('science-artifacts').upload(path,new Blob([bytes],{type:'application/json'}),{contentType:'application/json',upsert:false});
  if(uploaded.error) fail(uploaded.error.message || 'Experiment artifact upload failed.');
  const saved = await client.from('science_experiments').insert({
    id,user_id:u.id,project_id:projectId,title:String(manifest.name || 'Scientific experiment').slice(0,200),
    artifact_path:path,artifact_size_bytes:bytes.byteLength,sha256,manifest,
  }).select('id,project_id,title,artifact_size_bytes,sha256,created_at').single();
  if(saved.error){await client.storage.from('science-artifacts').remove([path]);checked(saved);}
  return saved.data;
}
async function downloadScienceExperiment(id) {
  await ready;
  const u=await user();
  const row=checked(await client.from('science_experiments').select('artifact_path,title,sha256')
    .eq('id',id).eq('user_id',u.id).single());
  const result=await client.storage.from('science-artifacts').download(row.artifact_path);
  if(result.error) fail(result.error.message || 'Experiment artifact download failed.');
  const digest=await crypto.subtle.digest('SHA-256',await result.data.arrayBuffer());
  const actual=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  if(actual!==row.sha256) fail('Experiment artifact checksum mismatch. The stored file may be corrupted.',503);
  return {file:result.data,fileName:row.title.replace(/[^a-z0-9_-]+/gi,'-')+'.json'};
}
async function request(path, options = {}) {
  await ready;
  const method = options.method || 'GET',
    body = options.body ? JSON.parse(options.body) : {};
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
    if (!session) fail('Please sign in to continue.', 401);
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
  if (path === '/learning-paths') {
    const r = await fetch('/assets/learning_paths.json');
    if (!r.ok) fail('Learning paths are unavailable.');
    return r.json();
  }
  if (path === '/export') {
    const [p, chats, messages] = await Promise.all([
      profile(),
      allRows('chats', (q) => q.eq('user_id', u.id).order('id')),
      allRows('messages', (q) => q.order('id')),
    ]);
    const [papers, collections, notes, topics, projects, project_items, science_datasets, science_experiments] =
      await Promise.all(
        [
          'saved_papers',
          'paper_collections',
          'chat_notes',
          'research_topics',
          'research_projects',
          'research_project_items',
          'science_datasets',
          'science_experiments',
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
      science_datasets,
      science_experiments,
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
  if (event === 'PASSWORD_RECOVERY') {
    window.SpaceMindRecoveryPending = true;
    setTimeout(() => window.dispatchEvent(new Event('spacemind-recovery')), 0);
  }
  if (event === 'SIGNED_OUT')
    setTimeout(
      () => window.dispatchEvent(new Event('spacemind-signed-out')),
      0,
    );
});
window.SpaceMindBackend = { request, provider: 'supabase', saveScienceDataset, listScienceDatasets, downloadScienceDataset, deleteScienceDataset, listScienceExperiments, saveScienceExperiment, downloadScienceExperiment };
