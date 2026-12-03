'use strict';
const $ = (id) => document.getElementById(id);
const state = {
  user: null,
  chats: [],
  chat: null,
  busy: false,
  signup: false,
  web: false,
  prefs: null,
};
const safe = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );
const safeURL = (value) => {
  try {
    const u = new URL(value);
    return ['https:', 'http:'].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
};
let toastTimer;
let researchController;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 4500);
}
async function api(path, options = {}) {
  if (window.SpaceMindBackend) {
    try {
      return await window.SpaceMindBackend.request(path, options);
    } catch (error) {
      if (error.status === 401 && state.user) showAuth();
      throw error;
    }
  }
  let response;
  try {
    response = await fetch(path, {
      ...options,
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-SpaceMind': '1',
        ...options.headers,
      },
    });
  } catch {
    throw new Error('Connection lost. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && state.user) showAuth();
    let message =
      typeof data.detail === 'string'
        ? data.detail
        : response.status === 429
          ? 'Too many requests. Please wait a moment and try again.'
          : 'Please check your entries and try again.';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}
const post = (path, body = {}) =>
  api(path, { method: 'POST', body: JSON.stringify(body) });
function showAuth(message = 'Please sign in to continue.') {
  researchController?.abort();
  window.SpaceMindPapers?.reset();
  state.execution = null;
  state.user = null;
  state.chat = null;
  state.chats = [];
  state.prefs = null;
  $('workspace').hidden = true;
  $('loading').hidden = true;
  $('auth').hidden = false;
  $('messages').replaceChildren();
  $('chatList').replaceChildren();
  $('question').value = '';
  $('searchChats').value = '';
  $('authPassword').value = '';
  $('authError').textContent = message;
  $('authNotice').textContent = '';
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
}
function authMode(signup) {
  state.signup = signup;
  $('nameField').hidden = !signup;
  $('authName').required = signup;
  $('authTitle').textContent = signup
    ? 'Make room for curiosity.'
    : 'Welcome back.';
  $('authSubtitle').textContent = signup
    ? 'Your research starts here.'
    : 'A little curiosity goes a long way.';
  $('authSubmit').textContent = signup ? 'Create account' : 'Sign in';
  $('loginTab').classList.toggle('selected', !signup);
  $('signupTab').classList.toggle('selected', signup);
  $('authPassword').autocomplete = signup ? 'new-password' : 'current-password';
  $('authPassword').minLength = signup ? 10 : 1;
  $('authPassword').placeholder = signup
    ? 'At least 10 characters'
    : 'Your password';
  $('authError').textContent = '';
  $('authNotice').textContent = '';
}
$('loginTab').onclick = () => authMode(false);
$('signupTab').onclick = () => authMode(true);
$('showPassword').onclick = () => {
  const hidden = $('authPassword').type === 'password';
  $('authPassword').type = hidden ? 'text' : 'password';
  $('showPassword').textContent = hidden ? 'Hide' : 'Show';
  $('showPassword').setAttribute(
    'aria-label',
    hidden ? 'Hide password' : 'Show password',
  );
};
function authBusy(busy) {
  for (const id of [
    'authSubmit',
    'googleSignIn',
    'loginTab',
    'signupTab',
    'forgotPassword',
    'resendConfirmation',
  ])
    $(id).disabled = busy;
}
$('authForm').onsubmit = async (event) => {
  event.preventDefault();
  authBusy(true);
  $('authError').textContent = '';
  $('authNotice').textContent = '';
  try {
    const user = await post(state.signup ? '/auth/signup' : '/auth/login', {
      name: $('authName').value.trim(),
      email: $('authEmail').value.trim(),
      password: $('authPassword').value,
    });
    $('authPassword').value = '';
    if (user.requires_confirmation) {
      authMode(false);
      $('authNotice').textContent =
        'Check your email to confirm your account, then sign in. Check spam too, and open the link in this browser.';
    } else await enterWorkspace(user);
  } catch (error) {
    $('authError').textContent = error.message;
  } finally {
    authBusy(false);
  }
};
const hostedAuth = window.SpaceMindBackend?.provider === 'supabase';
$('auth').hidden = true;
$('signOut').hidden = true;
$('changePassword').hidden = true;
$('deleteAccount').hidden = true;
$('settingEmail').closest('label').hidden = true;
$('settingEmail').parentElement.nextElementSibling.hidden = true;
$('socialAuth').hidden = !hostedAuth;
$('resendConfirmation').hidden = !hostedAuth;
$('googleSignIn').onclick = async () => {
  // Open synchronously during the click gesture so iframe popup blockers
  // allow Google OAuth to continue in a top-level browsing context.
  const authPopup = window.open('about:blank', '_blank');
  if (!authPopup) {
    $('authError').textContent =
      'Your browser blocked the sign-in window. Allow pop-ups for Planet X or open SpaceMind separately, then try again.';
    return;
  }
  authBusy(true);
  $('authError').textContent = '';
  $('authNotice').textContent = 'Opening Google sign-in in a new tab…';
  try {
    const result = await post('/auth/oauth', { provider: 'google' });
    if (!result?.url) throw new Error('Google sign-in could not be started. Please try again.');
    authPopup.location.replace(result.url);
    $('authNotice').textContent =
      'Complete Google sign-in in the new tab. This SpaceMind panel will update automatically.';
  } catch (error) {
    authPopup.close();
    $('authNotice').textContent = '';
    $('authError').textContent = error.message;
    authBusy(false);
  }
};
window.addEventListener('pageshow', () => {
  authBusy(false);
  if ($('authNotice').textContent.startsWith('Opening '))
    $('authNotice').textContent = '';
});
$('resendConfirmation').onclick = async () => {
  if (!$('authEmail').reportValidity()) return;
  authBusy(true);
  $('authError').textContent = '';
  $('authNotice').textContent = '';
  try {
    await post('/auth/resend', { email: $('authEmail').value.trim() });
    $('authNotice').textContent =
      'If confirmation is needed, a fresh link is on its way. Check your inbox and spam folder, and open it in this browser.';
  } catch (error) {
    $('authError').textContent = error.message;
  } finally {
    authBusy(false);
  }
};
authMode(false);
function applyPreferences(prefs) {
  state.prefs = { ...prefs };
  window.SpaceUniverse?.configure(prefs);
  document.documentElement.style.setProperty(
    '--font',
    { small: '13px', medium: '15px', large: '17px' }[prefs.font_size],
  );
  $('researchMode').value = prefs.mode;
  $('answerDepth').value = prefs.depth;
  $('motionToggle').textContent = prefs.motion ? 'Ⅱ' : '▷';
  $('motionToggle').setAttribute('aria-label', prefs.motion ? 'Pause background animation' : 'Resume background animation');
  $('motionToggle').title = prefs.motion ? 'Pause background animation' : 'Resume background animation';
}
async function enterWorkspace(user) {
  state.user = user;
  $('auth').hidden = true;
  $('workspace').hidden = false;
  $('loading').hidden = true;
  $('profileName').textContent = user.name;
  $('profileInitial').textContent = user.name[0].toUpperCase();
  applyPreferences(user.settings);
  resetChat();
  try {
    await refreshChats();
    const c = await api('/capabilities');
    state.web = c.web_search;
  } catch (error) {
    toast(error.message);
  }
  updateCapabilityNote();
}
function updateCapabilityNote() {
  $('webAvailability').textContent = state.web
    ? 'Live web research is available.'
    : 'Live web research is currently unavailable.';
  $('composerNote').textContent =
    $('researchMode').value === 'web' && !state.web
      ? 'Web search is currently unavailable. Please try again later.'
      : 'Explore with curiosity. Check the sources.';
}
function sidebar(open) {
  $('sidebar').classList.toggle('open', open);
  $('sidebarShade').hidden = !open;
}
$('openSidebar').onclick = () => sidebar(true);
$('closeSidebar').onclick = () => sidebar(false);
$('sidebarShade').onclick = () => sidebar(false);
function resetChat() {
  state.execution = null;
  state.chat = null;
  $('messages').replaceChildren();
  $('empty').hidden = false;
  $('chatTitle').textContent = 'New chat';
  $('question').value = '';
  $('question').style.height = 'auto';
  renderChats();
  sidebar(false);
}
$('newChat').onclick = () => {
  if (state.busy) return toast('Please wait for the current answer.');
  resetChat();
  $('question').focus();
};
async function refreshChats() {
  state.chats = await api('/chats');
  renderChats();
}
function renderChats() {
  const box = $('chatList');
  box.replaceChildren();
  const q = $('searchChats').value.toLowerCase();
  const chats = state.chats.filter((c) => c.title.toLowerCase().includes(q));
  if (!chats.length) {
    const p = document.createElement('p');
    p.className = 'history-empty';
    p.textContent = q
      ? 'No matching conversations.'
      : 'Your conversations will appear here.';
    box.append(p);
  }
  chats.forEach((chat) => {
    const row = document.createElement('div');
    row.className = 'chat-item' + (state.chat?.id === chat.id ? ' active' : '');
    const b = document.createElement('button');
    b.className = 'chat-open';
    b.textContent = (chat.pinned ? '✦ ' : '') + chat.title;
    b.title = chat.title;
    b.onclick = () => openChat(chat.id);
    const more = document.createElement('button');
    more.className = 'chat-menu';
    more.textContent = '⋯';
    more.setAttribute('aria-label', 'Options for ' + chat.title);
    more.onclick = () => chatOptions(chat);
    row.append(b, more);
    box.append(row);
  });
}
$('searchChats').oninput = renderChats;
async function openChat(id) {
  if (state.busy) return toast('Please wait for the current answer.');
  try {
    const chat = await api('/chats/' + id);
    state.chat = chat;
    $('messages').replaceChildren();
    $('empty').hidden = chat.messages.length > 0;
    $('chatTitle').textContent = chat.title;
    chat.messages.forEach((m) => renderTurn(m.question, m));
    renderChats();
    sidebar(false);
    scrollBottom();
  } catch (error) {
    toast(error.message);
  }
}
function formattedAnswer(answer) {
  return safe(answer)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>');
}
function renderTurn(question, result = null) {
  const turn = document.createElement('article');
  turn.className = 'turn';
  turn.innerHTML =
    '<div class="user-message"></div><div class="assistant-heading"><span aria-hidden="true">✦</span><span>SpaceMind</span></div><div class="answer-body"></div>';
  turn.querySelector('.user-message').textContent = question;
  $('messages').append(turn);
  const body = turn.querySelector('.answer-body');
  if (!result) {
    body.innerHTML =
      '<p class="pending" role="status">' +
      ($('researchMode').value === 'web'
        ? 'Searching the web…'
        : $('researchMode').value === 'papers'
          ? 'Following the evidence…'
          : 'Thinking…') +
      '</p>';
  } else fillAnswer(body, result);
  return body;
}
function answerNotice(result) {
  const warnings = Array.isArray(result.warnings)
    ? result.warnings.filter((w) => typeof w === 'string')
    : [];
  const uncertain =
    result.confident === false ||
    warnings.some((w) =>
      /invalid source|missing.*reference|could not be verified/i.test(w),
    );
  // Saved conversations may contain old provider-specific diagnostics. Never render
  // those strings directly; translate them into the limitation that affects the reader.
  if (uncertain)
    return 'Some details could not be verified. Please check the sources before relying on this answer.';
  if (
    warnings.some((w) => /web.*(unavailable|not configured|no usable)/i.test(w))
  )
    return 'Live web search was unavailable. This answer uses the other sources I could access.';
  if (warnings.some((w) => w.startsWith('Evidence ranking')))
    return 'Evidence ranking was unavailable; results use the original search order.';
  if (warnings.some((w) => w.startsWith('Selected paper excerpts')))
    return 'This answer uses selected paper excerpts and may not cover every page. Check equations and tables against the original PDF.';
  if (warnings.length)
    return 'Some research sources were unavailable. This answer uses the sources I could access.';
  return '';
}
function fillAnswer(body, result, { live = false } = {}) {
  body.replaceChildren();
  const notice = answerNotice(result);
  if (notice) {
    const p = document.createElement('p');
    p.className = 'notice';
    p.textContent = notice;
    body.append(p);
  }
  if (result.used_web) {
    const n = document.createElement('p');
    n.className = 'notice';
    n.textContent = 'Researched on the live web';
    body.append(n);
  }
  const answer = document.createElement('div');
  answer.className = 'answer';
  answer.innerHTML = formattedAnswer(result.answer);
  body.append(answer);
  const toolSources = (result.citations || []).filter(
    (c) => c.origin === 'spacemind-tool-v1',
  );
  for (const c of toolSources) {
    try {
      window.SpaceMindScience?.mountTool(body, JSON.parse(c.snippet), { live });
    } catch {
      const n = document.createElement('p');
      n.textContent = 'This tool could not be opened. Try Mission lab.';
      body.append(n);
    }
  }
  const citations = (result.citations || []).filter(
    (c) => c.origin !== 'spacemind-tool-v1',
  );
  if (citations.length) {
    const sources = document.createElement('details');
    sources.className = 'sources';
    sources.open = true;
    const summary = document.createElement('summary');
    summary.textContent = citations.length + ' sources';
    sources.append(summary);
    const coverage = window.SpaceMindEvidence?.evidenceSummary(
      result.evidence_summary || citations[0]?.evidence_summary,
    );
    if (coverage) {
      const p = document.createElement('p');
      p.className = 'source-meta';
      p.textContent = coverage;
      sources.append(p);
    }
    citations.forEach((c, i) => {
      const card = document.createElement('div');
      card.className = 'source';
      const url = safeURL(c.url);
      const title = document.createElement(url ? 'a' : 'span');
      title.textContent = `[${i + 1}] ${c.source_file || c.origin || 'Source'}`;
      if (url) {
        title.href = url;
        title.target = '_blank';
        title.rel = 'noopener noreferrer';
      }
      const meta = document.createElement('p');
      meta.className = 'source-meta';
      meta.textContent = [
        Array.isArray(c.authors) && c.authors.length
          ? c.authors.join(', ')
          : null,
        c.year,
        c.arxiv_id ? 'arXiv:' + c.arxiv_id : null,
        window.SpaceMindEvidence?.sourceLabel(c) ||
          (c.origin?.includes('abstract') ? 'Abstract only' : null),
      ]
        .filter(Boolean)
        .join(' · ');
      const snippet = document.createElement('p');
      snippet.textContent = c.snippet;
      card.append(title, meta);
      if (window.SpaceMindPapers) {
        for (const [label, action] of [
          ['Save paper', () => window.SpaceMindPapers.saveSource(c)],
          ['Citations / related', () => window.SpaceMindPapers.graph(c)],
        ]) {
          const b = document.createElement('button');
          b.className = 'text-button';
          b.textContent = label;
          b.onclick = () => action().catch((e) => toast(e.message));
          card.append(b);
        }
      }
      const passages = window.SpaceMindEvidence
        ? window.SpaceMindEvidence.passages(c)
        : (c.supporting_quotes || []).map((quote) => ({
            quote,
            page: null,
            href: '',
            linkLabel: '',
          }));
      for (const passage of passages) {
        const block = document.createElement('blockquote');
        const highlight = document.createElement('mark');
        highlight.textContent = passage.quote;
        block.append(highlight);
        if (passage.page || passage.href) {
          const where = document.createElement('p');
          where.className = 'source-meta';
          if (passage.page) where.append(`Page ${passage.page} `);
          if (passage.href) {
            const a = document.createElement('a');
            a.href = passage.href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = passage.linkLabel;
            where.append(a);
          }
          block.append(where);
        }
        card.append(block);
      }
      const excerpt = document.createElement('details');
      const label = document.createElement('summary');
      label.textContent = 'Retrieved excerpt';
      excerpt.append(label, snippet);
      card.append(excerpt);
      sources.append(card);
    });
    if (window.SpaceMindCitations?.papers(citations).length) {
      const exports = document.createElement('div');
      exports.className = 'answer-actions';
      for (const [format, label] of [
        ['bibtex', 'Export BibTeX'],
        ['apa', 'Export APA draft'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'text-button';
        button.textContent = label;
        button.onclick = () => {
          try {
            window.SpaceMindCitations.download(citations, format);
            toast(
              'References exported. Check publication details before submitting.',
            );
          } catch (error) {
            toast(error.message);
          }
        };
        exports.append(button);
      }
      const note = document.createElement('p');
      note.className = 'source-meta';
      note.textContent =
        'Exports use available source metadata. Review missing publication details and author names before submitting.';
      sources.append(exports, note);
    }
    body.append(sources);
  }
  const checks = result.claim_checks || [
    ...new Map(
      citations.flatMap((c) => c.claim_checks || []).map((c) => [c.id, c]),
    ).values(),
  ];
  if (checks.length) {
    const details = document.createElement('details');
    details.className = 'claim-checks';
    const summary = document.createElement('summary');
    const flagged = checks.filter((c) => c.status !== 'supported').length;
    summary.textContent = flagged
      ? `${flagged} cited claim${flagged === 1 ? '' : 's'} need checking`
      : 'Cited claims checked against retrieved excerpts';
    details.append(summary);
    const note = document.createElement('p');
    note.className = 'notice';
    note.textContent =
      'Automated evidence checks can make mistakes. Read the original papers for context.';
    details.append(note);
    for (const check of checks) {
      const row = document.createElement('div');
      row.className = 'claim-check ' + check.status;
      const label = document.createElement('strong');
      label.textContent = window.SpaceMindEvidence
        ? window.SpaceMindEvidence.claimLabel(check)
        : {
            supported: 'Supported by excerpt',
            partial: 'Partially supported',
            unsupported: 'Unsupported',
            unverified: 'Not verified',
          }[check.status] || 'Not verified';
      const claim = document.createElement('p');
      claim.textContent = check.text;
      const reason = document.createElement('p');
      reason.textContent = check.reason;
      row.append(label, claim, reason);
      const catalogue = window.SpaceMindEvidence?.catalogueLabel(check);
      if (catalogue) {
        const link = document.createElement('a');
        link.href = catalogue.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = catalogue.text;
        row.append(link);
      }
      details.append(row);
    }
    body.append(details);
  }
  if (result.follow_up_questions?.length) {
    const follow = document.createElement('div');
    follow.className = 'followups';
    result.follow_up_questions.forEach((q) => {
      const b = document.createElement('button');
      b.textContent = q;
      b.onclick = () => {
        if (!state.busy) {
          $('question').value = q;
          $('question').focus();
        }
      };
      follow.append(b);
    });
    body.append(follow);
  }
  const actions = document.createElement('div');
  actions.className = 'answer-actions';
  const copy = document.createElement('button');
  copy.className = 'text-button';
  copy.textContent = 'Copy answer';
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(result.answer);
      toast('Answer copied.');
    } catch {
      toast('Clipboard is unavailable. You can select and copy the answer.');
    }
  };
  actions.append(copy);
  const messageId = result.message_id || result.id;
  if (messageId && hostedAuth) {
    for (const [label, rating] of [
      ['Helpful', 1],
      ['Not helpful', -1],
    ]) {
      const b = document.createElement('button');
      b.className = 'text-button';
      b.textContent = label;
      b.onclick = async () => {
        try {
          await post('/feedback', { message_id: messageId, rating });
          toast('Feedback saved.');
        } catch (e) {
          toast(e.message);
        }
      };
      actions.append(b);
    }
  }
  body.append(actions);
}
function scrollBottom() {
  $('chatScroll').scrollTop = $('chatScroll').scrollHeight;
}
$('question').oninput = () => {
  $('question').style.height = 'auto';
  $('question').style.height = Math.min($('question').scrollHeight, 180) + 'px';
};
$('question').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('chatForm').requestSubmit();
  }
};
const cancelAnswer = document.createElement('button');
cancelAnswer.type = 'button';
cancelAnswer.className = 'text-button';
cancelAnswer.textContent = 'Stop response';
cancelAnswer.hidden = true;
cancelAnswer.onclick = () => researchController?.abort();
$('chatForm').append(cancelAnswer);
$('chatForm').onsubmit = async (event) => {
  event.preventDefault();
  const question = $('question').value.trim();
  if (!question || state.busy) return;
  const requestUser = state.user;
  researchController = new AbortController();
  cancelAnswer.hidden = false;
  state.busy = true;
  $('send').disabled = true;
  $('question').disabled = true;
  $('newChat').disabled = true;
  let body;
  try {
    if (!state.chat) {
      const created = await post('/chats');
      if (state.user !== requestUser) return;
      state.chat = created;
      state.chats.unshift(state.chat);
      renderChats();
    }
    if (researchController.signal.aborted)
      throw new DOMException('Stopped', 'AbortError');
    $('empty').hidden = true;
    $('question').value = '';
    $('question').style.height = 'auto';
    body = renderTurn(question);
    scrollBottom();
    let draft = '';
    const status = document.createElement('p');
    status.className = 'notice';
    status.setAttribute('role', 'status');
    const draftAnswer = document.createElement('div');
    draftAnswer.className = 'answer';
    const result = await api('/ask', {
      method: 'POST',
      signal: researchController.signal,
      body: JSON.stringify({
        question,
        chat_id: state.chat.id,
        ...window.SpaceMindPapers?.selection(),
        ...(state.execution ? { execution: state.execution } : {}),
        depth: $('answerDepth').value,
        use_web: { auto: null, web: true, papers: false }[
          $('researchMode').value
        ],
      }),
      onEvent: (event, data) => {
        if (state.user !== requestUser) return;
        if (event === 'status') {
          if (!status.isConnected) body.replaceChildren(status, draftAnswer);
          status.textContent = data.message;
        }
        if (event === 'delta') {
          draft += data.text;
          draftAnswer.textContent = draft;
          scrollBottom();
        }
      },
    });
    if (state.user !== requestUser) return;
    if (state.bodyContext?.key) {
      try {
        const compact = {
          answer: result.answer, citations: result.citations || [],
          warnings: result.warnings || [], used_web: !!result.used_web,
          confident: result.confident, follow_up_questions: result.follow_up_questions || [],
          evidence_summary: result.evidence_summary || null, claim_checks: result.claim_checks || [],
        };
        localStorage.setItem('spacemind:planet-cache:' + state.bodyContext.key, JSON.stringify({
          question, result: compact, saved_at: Date.now(),
        }));
      } catch {}
      state.bodyContext = null;
    }
    state.execution = null;
    fillAnswer(body, result, { live: true });
    await refreshChats();
    state.chat = state.chats.find((c) => c.id === state.chat.id) || state.chat;
    $('chatTitle').textContent = state.chat.title;
  } catch (error) {
    if (state.user !== requestUser) return;
    if (researchController.signal.aborted)
      error = new Error(
        'Response stopped on this device. The server may still save a completed answer; reopen this chat before retrying.',
      );
    if (body) {
      body.replaceChildren();
      const p = document.createElement('p');
      p.className = 'error';
      p.textContent = error.message;
      body.append(p);
      const retry = document.createElement('button');
      retry.className = 'secondary';
      retry.textContent = 'Try again';
      retry.onclick = () => {
        $('question').value = question;
        $('question').focus();
        body.closest('.turn').remove();
        $('chatForm').requestSubmit();
      };
      body.append(retry);
    } else toast(error.message);
    $('question').value = question;
  } finally {
    cancelAnswer.hidden = true;
    researchController = null;
    state.busy = false;
    $('send').disabled = false;
    $('question').disabled = false;
    $('newChat').disabled = false;
    scrollBottom();
    if (state.user) $('question').focus();
  }
};
/* Planet X bridge: only accept context messages from the page embedding this app. */
window.addEventListener('message', (event) => {
  if (event.source !== window.parent || window.parent === window) return;
  let parentOrigin;
  try { parentOrigin = new URL(document.referrer).origin; } catch { return; }
  if (!parentOrigin || event.origin !== parentOrigin) return;
  const data = event.data;
  if (!data || data.type !== 'SPACEMIND_PLANET_CONTEXT' || !data.body ||
      typeof data.body.id !== 'string' || typeof data.body.name !== 'string' ||
      typeof data.prompt !== 'string') return;
  const key = data.body.id.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 48);
  if (!key) return;
  const applyContext = () => {
    if (!state.user || state.busy) { setTimeout(applyContext, 100); return; }
    resetChat();
    $('chatTitle').textContent = data.body.name + ' · Planet X';
    const cacheKey = 'spacemind:planet-cache:' + key;
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(cacheKey) || 'null'); } catch {}
    if (cached?.result?.answer) {
      $('empty').hidden = true;
      renderTurn(cached.question || data.prompt, cached.result);
      const note = document.createElement('p');
      note.className = 'notice';
      note.textContent = 'Cached research · ' + new Date(cached.saved_at || Date.now()).toLocaleDateString();
      $('messages').append(note);
      scrollBottom();
      state.bodyContext = null;
      return;
    }
    state.bodyContext = { key, name: data.body.name };
    $('question').value = data.prompt;
    $('chatForm').requestSubmit();
  };
  if (state.busy) researchController?.abort();
  applyContext();
});
$('researchMode').onchange = updateCapabilityNote;
function askAction({
  title,
  description = '',
  label = '',
  value = '',
  password = false,
  confirm = 'Confirm',
  danger = false,
}) {
  return new Promise((resolve) => {
    const dialog = $('actionDialog');
    $('actionTitle').textContent = title;
    $('actionDescription').textContent = description;
    $('actionLabel').hidden = !label;
    $('actionLabelText').textContent = label;
    $('actionInput').value = value;
    $('actionInput').type = password ? 'password' : 'text';
    $('actionInput').required = !!label;
    $('actionInput').autocomplete = password ? 'current-password' : 'off';
    $('actionConfirm').textContent = confirm;
    $('actionConfirm').className = danger ? 'danger' : 'primary';
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      dialog.close();
      resolve(result);
    };
    $('actionForm').onsubmit = (e) => {
      e.preventDefault();
      finish(label ? $('actionInput').value : true);
    };
    $('actionCancel').onclick = () => finish(null);
    dialog.oncancel = () => finish(null);
    dialog.showModal();
  });
}
async function chatOptions(chat) {
  if (state.busy) return toast('Please wait for the current answer.');
  const dialog = $('resourceDialog');
  $('resourceTitle').textContent = chat.title;
  $('resourceBody').innerHTML =
    '<div class="chat-options"><button id="renameChat" class="secondary">Rename</button><button id="pinChat" class="secondary"></button><button id="deleteChat" class="danger">Delete</button></div>';
  $('pinChat').textContent = chat.pinned ? 'Unpin' : 'Pin chat';
  dialog.showModal();
  $('renameChat').onclick = async () => {
    dialog.close();
    const title = await askAction({
      title: 'Rename conversation',
      label: 'Conversation title',
      value: chat.title,
      confirm: 'Save',
    });
    if (!title?.trim()) return;
    try {
      await api('/chats/' + chat.id, {
        method: 'PATCH',
        body: JSON.stringify({
          title: title.trim().slice(0, 120),
          pinned: !!chat.pinned,
        }),
      });
      await refreshChats();
      if (state.chat?.id === chat.id) {
        state.chat.title = title;
        $('chatTitle').textContent = title;
      }
    } catch (e) {
      toast(e.message);
    }
  };
  $('pinChat').onclick = async () => {
    try {
      await api('/chats/' + chat.id, {
        method: 'PATCH',
        body: JSON.stringify({ title: chat.title, pinned: !chat.pinned }),
      });
      dialog.close();
      await refreshChats();
    } catch (e) {
      toast(e.message);
    }
  };
  $('deleteChat').onclick = async () => {
    dialog.close();
    if (
      !(await askAction({
        title: 'Delete conversation?',
        description: 'This conversation will be permanently removed.',
        confirm: 'Delete',
        danger: true,
      }))
    )
      return;
    try {
      await api('/chats/' + chat.id, { method: 'DELETE' });
      if (state.chat?.id === chat.id) resetChat();
      await refreshChats();
    } catch (e) {
      toast(e.message);
    }
  };
}
function settingsPanel(name) {
  document
    .querySelectorAll('[data-panel]')
    .forEach((b) => b.classList.toggle('selected', b.dataset.panel === name));
  document
    .querySelectorAll('[data-section]')
    .forEach((s) => (s.hidden = s.dataset.section !== name));
}
document
  .querySelectorAll('[data-panel]')
  .forEach((b) => (b.onclick = () => settingsPanel(b.dataset.panel)));
document
  .querySelectorAll('[data-close]')
  .forEach((b) => (b.onclick = () => $(b.dataset.close).close()));
$('settingsBtn').onclick = () => {
  const s = state.user.settings;
  $('settingName').value = state.user.name;
  $('settingEmail').value = state.user.email;
  $('settingScene').value = s.scene;
  $('settingMotion').checked = s.motion;
  $('settingSpeed').value = s.speed;
  $('settingBrightness').value = s.brightness;
  $('settingQuality').value = s.quality;
  $('settingFont').value = s.font_size;
  $('settingMode').value = s.mode;
  $('settingDepth').value = s.depth;
  $('currentPassword').value = '';
  $('newPassword').value = '';
  $('settingsStatus').textContent = '';
  settingsPanel('account');
  $('settingsDialog').showModal();
};
function readSettings() {
  return {
    ...(state.user?.settings ?? {}),
    scene: $('settingScene').value,
    motion: $('settingMotion').checked,
    speed: +$('settingSpeed').value,
    brightness: +$('settingBrightness').value,
    quality: $('settingQuality').value,
    font_size: $('settingFont').value,
    mode: $('settingMode').value,
    depth: $('settingDepth').value,
  };
}
[
  'settingScene',
  'settingMotion',
  'settingSpeed',
  'settingBrightness',
  'settingQuality',
  'settingFont',
].forEach(
  (id) =>
    ($(id).oninput = () => {
      const prefs = readSettings();
      window.SpaceUniverse?.configure(prefs);
      document.documentElement.style.setProperty(
        '--font',
        { small: '13px', medium: '15px', large: '17px' }[prefs.font_size],
      );
    }),
);
$('settingsDialog').addEventListener('close', () => {
  if (state.user) {
    window.SpaceUniverse?.configure(state.user.settings);
    document.documentElement.style.setProperty(
      '--font',
      { small: '13px', medium: '15px', large: '17px' }[
        state.user.settings.font_size
      ],
    );
  }
});
$('saveSettings').onclick = async () => {
  if (!$('settingName').value.trim()) {
    $('settingsStatus').textContent = 'Enter your name.';
    return;
  }
  $('saveSettings').disabled = true;
  try {
    state.user = await api('/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({
        name: $('settingName').value.trim(),
        settings: readSettings(),
      }),
    });
    applyPreferences(state.user.settings);
    $('profileName').textContent = state.user.name;
    $('profileInitial').textContent = state.user.name[0].toUpperCase();
    updateCapabilityNote();
    $('settingsStatus').textContent = 'Changes saved.';
  } catch (e) {
    $('settingsStatus').textContent = e.message;
  } finally {
    $('saveSettings').disabled = false;
  }
};
$('motionToggle').onclick = async () => {
  if (!state.user) return;
  const prefs = { ...state.user.settings, motion: !state.user.settings.motion };
  if (prefs.motion && !(prefs.speed > 0)) prefs.speed = 0.5;
  try {
    state.user = await api('/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ name: state.user.name, settings: prefs }),
    });
    applyPreferences(prefs);
  } catch (e) {
    toast(e.message);
  }
};
$('changePassword').onclick = async () => {
  if ($('newPassword').value.length < 10) {
    $('settingsStatus').textContent =
      'Use at least 10 characters for your new password.';
    return;
  }
  $('changePassword').disabled = true;
  try {
    await post('/auth/password', {
      current_password: $('currentPassword').value,
      new_password: $('newPassword').value,
    });
    $('currentPassword').value = '';
    $('newPassword').value = '';
    $('settingsStatus').textContent =
      'Password updated. Other sessions signed out.';
  } catch (e) {
    $('settingsStatus').textContent = e.message;
  } finally {
    $('changePassword').disabled = false;
  }
};
$('signOut').onclick = async () => {
  if (state.busy) return toast('Please wait for the current answer.');
  try {
    await post('/auth/logout');
    showAuth();
  } catch (e) {
    toast(e.message);
  }
};
$('exportData').onclick = async () => {
  try {
    const data = await api('/export');
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
    );
    const a = document.createElement('a');
    a.href = url;
    a.download = 'spacemind-conversations.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Export downloaded.');
  } catch (e) {
    toast(e.message);
  }
};
$('deleteAll').onclick = async () => {
  if (state.busy) return toast('Please wait for the current answer.');
  if (
    !(await askAction({
      title: 'Delete all conversations?',
      description: 'This permanently deletes every chat in your account.',
      confirm: 'Delete all chats',
      danger: true,
    }))
  )
    return;
  try {
    await api('/chats', { method: 'DELETE' });
    resetChat();
    await refreshChats();
    toast('All conversations deleted.');
  } catch (e) {
    toast(e.message);
  }
};
$('deleteAccount').onclick = async () => {
  if (state.busy) return toast('Please wait for the current answer.');
  const password = await askAction({
    title: 'Delete your account?',
    description:
      'Your account and all conversations will be permanently removed.',
    label: 'Confirm your password',
    password: true,
    confirm: 'Delete account',
    danger: true,
  });
  if (!password) return;
  try {
    await api('/auth/me', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    });
    showAuth();
    toast('Account deleted.');
  } catch (e) {
    toast(e.message);
  }
};
async function resources(kind) {
  const dialog = $('resourceDialog');
  $('resourceTitle').textContent =
    kind === 'library' ? 'Paper library' : 'Learning paths';
  $('resourceBody').textContent = 'Loading…';
  dialog.showModal();
  try {
    const data = await api(kind === 'library' ? '/library' : '/learning-paths');
    const items = Array.isArray(data) ? data : data.papers || [];
    const box = $('resourceBody');
    box.replaceChildren();
    if (!items.length) {
      box.textContent =
        'No ' +
        (kind === 'library' ? 'papers' : 'learning paths') +
        ' available yet.';
      return;
    }
    items.forEach((item) => {
      const card = document.createElement('article');
      card.className = 'resource-card';
      const title = document.createElement('h3');
      title.textContent =
        item.title || item.doc_id || item.file_name || 'Research paper';
      card.append(title);
      if (item.description) {
        const p = document.createElement('p');
        p.textContent = item.description;
        card.append(p);
      }
      const url = safeURL(item.url);
      if (url) {
        const a = document.createElement('a');
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = 'Open paper ↗';
        card.append(a);
      }
      (item.starter_questions || []).forEach((q) => {
        const b = document.createElement('button');
        b.className = 'secondary';
        b.textContent = q;
        b.onclick = () => {
          dialog.close();
          $('question').value = q;
          $('question').focus();
        };
        card.append(b);
      });
      box.append(card);
    });
  } catch (e) {
    $('resourceBody').textContent = e.message;
  }
}
$('libraryBtn').onclick = () =>
  window.SpaceMindPapers
    ? window.SpaceMindPapers.open().catch((e) => toast(e.message))
    : resources('library');
$('pathsBtn').onclick = () => resources('paths');
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') sidebar(false);
});
$('forgotPassword').hidden = !window.SpaceMindBackend;
$('forgotPassword').onclick = async () => {
  const email = $('authEmail').value.trim();
  if (!email) {
    $('authError').textContent = 'Enter your email address first.';
    return;
  }
  if (!$('authEmail').reportValidity()) return;
  authBusy(true);
  $('authError').textContent = '';
  $('authNotice').textContent = '';
  try {
    await post('/auth/reset', { email });
    $('authNotice').textContent =
      'If that account exists, a password-reset email is on its way. Open it in this browser.';
  } catch (e) {
    $('authError').textContent = e.message;
  } finally {
    authBusy(false);
  }
};
function showRecovery() {
  if (window.SpaceMindRecoveryPending && !$('recoveryDialog').open)
    $('recoveryDialog').showModal();
}
window.addEventListener('spacemind-recovery', showRecovery);
window.addEventListener('spacemind-signed-out', () => {
  if (state.user) showAuth();
});
window.addEventListener('spacemind-signed-in', async () => {
  if (state.user) return;
  try {
    await enterWorkspace(await api('/auth/me'));
  } catch (error) {
    toast(error.message);
  }
});
$('recoveryForm').onsubmit = async (e) => {
  e.preventDefault();
  const value = $('recoveryPassword').value;
  if (value !== $('recoveryConfirm').value) {
    $('recoveryError').textContent = 'Passwords do not match.';
    return;
  }
  $('recoverySave').disabled = true;
  try {
    await post('/auth/recovery', { new_password: value });
    window.SpaceMindRecoveryPending = false;
    $('recoveryDialog').close();
    $('recoveryForm').reset();
    toast('Your password has been updated.');
    await enterWorkspace(await api('/auth/me'));
  } catch (err) {
    $('recoveryError').textContent = err.message;
  } finally {
    $('recoverySave').disabled = false;
  }
};
(async () => {
  try {
    await enterWorkspace(await api('/auth/me'));
  } catch (error) {
    showAuth(
      error?.status === 401
        ? 'Please sign in to continue.'
        : 'SpaceMind could not restore your session. Please sign in again.',
    );
    console.error('SpaceMind startup failed:', error);
  }
  showRecovery();
})();

$('scienceBtn').onclick = () => window.SpaceMindScience?.open();
$('nasaDataBtn').onclick = () => window.SpaceMindScience?.open('asteroids');
$('spaceWeatherBtn').onclick = () => window.SpaceMindScience?.open('space-weather');

window.SpaceMindUI = {
  toast,
  accountId: () => state.user?.id,
  async openChat(id) {
    if (state.busy)
      throw Error('Wait for the current answer or stop it first.');
    await openChat(id);
  },
  prepare(question) {
    $('question').value = question;
    $('question').focus();
  },
  explain(execution) {
    if (state.busy) return toast('Please wait for the current answer.');
    if (execution.code.length > 16000)
      return toast(
        'This calculation is too long to attach. Shorten the code to 16,000 characters.',
      );
    state.execution = {
      code: execution.code,
      output:
        execution.output.slice(0, 11900) +
        (execution.output.length > 11900
          ? '\n[Output truncated for explanation]'
          : ''),
    };
    window.SpaceMindPapers?.reset();
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    $('question').value =
      'Explain this executed Python result, including units, checks and limitations.';
    $('question').focus();
    toast(
      'Calculation attached. Send your question to request an explanation.',
    );
  },
};
const paperSelection = document.createElement('p');
paperSelection.id = 'paperSelection';
paperSelection.className = 'notice';
$('chatForm').prepend(paperSelection);
const notesButton = document.createElement('button');
notesButton.className = 'text-button';
notesButton.textContent = 'Chat notes';
$('chatTitle').parentElement.append(notesButton);
notesButton.onclick = async () => {
  if (!state.chat) return toast('Start a conversation before adding notes.');
  const id = state.chat.id;
  try {
    const current = await api('/notes/' + id);
    const dialog = $('resourceDialog');
    $('resourceTitle').textContent = 'Conversation notes';
    const text = document.createElement('textarea');
    text.rows = 12;
    text.style.width = '100%';
    text.maxLength = 20000;
    text.value = current.note;
    text.setAttribute('aria-label', 'Conversation notes');
    const save = document.createElement('button');
    save.className = 'primary';
    save.textContent = 'Save notes';
    save.onclick = async () => {
      try {
        await post('/notes/' + id, { note: text.value });
        dialog.close();
        toast('Notes saved.');
      } catch (e) {
        toast(e.message);
      }
    };
    $('resourceBody').replaceChildren(text, save);
    dialog.showModal();
  } catch (e) {
    toast(e.message);
  }
};


try {
  const parentOrigin = new URL(document.referrer).origin;
  if (parentOrigin !== location.origin)
    window.parent.postMessage({ type: 'SPACEMIND_READY' }, parentOrigin);
} catch {}
