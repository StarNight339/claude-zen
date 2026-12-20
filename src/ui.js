// Sidebar UI.
import Anthropic from '@anthropic-ai/sdk';
import { newConversation, prepare, runTask, userMessage } from './agent.js';
import { runCodeTask } from './claude-code.js';
import { clearChats, deleteChat, getChat, listChats, saveChat } from './history.js';
import { createRenderer } from './markdown.js';
import { loadSites, Permissions, saveSite } from './permissions.js';
import { getSettings } from './settings.js';
import { createExecutor } from './tools.js';

const $ = (s) => document.querySelector(s);
const log = $('#log');
const markdown = createRenderer(window);

let convo = null; // the conversation on screen
let task = null; // { convo, abort } while running

// ---------- Rendering ----------
const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 80;
const toBottom = () => { log.scrollTop = log.scrollHeight; };
function el(tag, cls, text) {
  const d = document.createElement(tag);
  if (cls) d.className = cls;
  if (text != null) d.textContent = text;
  return d;
}
function add(cls, text) {
  const stick = nearBottom();
  const d = log.appendChild(el('div', cls, text));
  if (stick) toBottom();
  return d;
}
const toolLine = (t) => `${t.name}${Object.keys(t.input || {}).length ? ' ' + JSON.stringify(t.input) : ''}`;
function renderContent(content) {
  for (const b of content) {
    if (b.type === 'text' && b.text.trim()) add('msg assistant').append(markdown(b.text));
    else if (b.type === 'thinking' && b.thinking?.trim()) add('note', b.thinking);
  }
}
const setStatus = (t) => { $('#status').textContent = t || ''; };
function showUsage(u) {
  const k = (n) => (n < 1000 ? String(n) : (n / 1000).toFixed(1) + 'k');
  $('#usage').textContent = u && u.output ? `${k(u.input)} in · ${k(u.cacheRead)} cached · ${k(u.output)} out` : '';
}
function setRunning(v) {
  $('#send').hidden = v;
  $('#stop').hidden = !v;
  $('#input').disabled = v;
  if (!v) setStatus('');
}

function show(c) {
  convo = c;
  log.textContent = '';
  $('#history').hidden = true;
  showUsage(c?.usage);
  if (!c) {
    add('note', 'Claude can read and act on the current tab, using your logged-in sessions. Page contents it reads are sent to Anthropic.');
    return;
  }
  for (const m of c.messages) {
    if (m.role === 'assistant') {
      renderContent(m.content);
      for (const b of m.content) if (b.type === 'tool_use') add('tool', toolLine(b));
    } else if (m.content[0]?.type === 'text') add('msg user', m.content.at(-1).text);
  }
  toBottom();
}

const LABELS = { once: 'Allow', task: 'Allow on this site for this task', always: 'Always allow on this site', deny: 'Deny' };
const asker = (signal) => ({ site, summary, choices }) => new Promise((resolve) => {
  if (signal.aborted) return resolve('deny');
  const box = el('div', 'approve');
  const line = el('div', '', 'Claude wants to act on ');
  line.append(el('b', '', site), ':');
  const actions = el('div', 'actions');
  box.append(line, el('code', '', summary), actions);
  const done = (v) => { box.remove(); signal.removeEventListener('abort', onAbort); resolve(v); };
  const onAbort = () => done('deny');
  signal.addEventListener('abort', onAbort);
  for (const c of choices) {
    const b = el('button', c === 'once' ? 'primary' : '', LABELS[c]);
    b.onclick = () => done(c);
    actions.append(b);
  }
  log.append(box);
  toBottom();
});

async function shrink(dataUrl, w, h) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d').drawImage(img, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.7).split(',')[1];
}

function errorText(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'The API key was rejected. Check it in Settings.';
  if (e instanceof Anthropic.RateLimitError) return 'Rate limited by the API. Wait a moment and send again.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach api.anthropic.com. Check your connection.';
  if (e instanceof Anthropic.APIError) return `API error ${e.status ?? ''}: ${e.error?.error?.message || e.message}`;
  return e.message;
}

// ---------- Task ----------
async function start(text) {
  const abort = new AbortController();
  const me = task = { convo: null, abort };
  setRunning(true);
  const active = () => task === me;
  try {
    const settings = await getSettings();
    const backend = convo ? convo.backend || 'api' : settings.backend;
    if (backend === 'api' && !settings.apiKey) {
      $('#input').value = text;
      add('note', 'Set your Anthropic API key in Settings first.');
      browser.runtime.openOptionsPage();
      return;
    }
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (!tab) throw new Error('Open a web page first. Zen’s empty new tab is not visible to extensions.');
    if (abort.signal.aborted) return;

    const c = me.convo = convo ? (backend === 'api' ? prepare(convo) : convo) : newConversation(settings);
    convo = c;
    c.title ||= text.slice(0, 80);
    c.messages.push(userMessage(text, tab));
    add('msg user', text);
    toBottom();

    const perms = new Permissions({
      sites: await loadSites(), requireApproval: settings.requireApproval, startTab: tab.id, ask: asker(abort.signal), save: saveSite,
    });
    const keep = settings.saveHistory && !browser.extension.inIncognitoContext;
    const run = backend === 'api' ? runTask : runCodeTask;
    await run({
      ...(backend === 'api'
        ? { client: new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true }) }
        : { connect: () => browser.runtime.connectNative('claude_zen') }),
      settings, convo: c, signal: abort.signal,
      exec: createExecutor({ api: browser, perms, startTab: tab.id, shrink, signal: abort.signal }),
      on: {
        status: (t) => active() && setStatus(t),
        notice: (t) => active() && add('note', t),
        usage: (u) => active() && showUsage(u),
        tool: (t) => active() && add('tool', toolLine(t)),
        save: async (x) => {
          if (!keep || x.deleted) return;
          try { await saveChat(x); } catch (e) { if (active()) add('note', `This chat could not be saved: ${e.message}`); }
        },
        turn: () => streamView(active),
      },
    });
  } catch (e) {
    if (active() && !abort.signal.aborted) add('msg error', errorText(e));
  } finally {
    if (active()) {
      task = null;
      setRunning(false);
      $('#input').focus();
    }
  }
}

// Shows text as it arrives, then replaces it with the final blocks.
function streamView(active) {
  let box = null, text = '', timer = 0;
  const paint = () => {
    timer = 0;
    if (!active()) return;
    const stick = nearBottom();
    box ??= add('msg assistant');
    box.replaceChildren(markdown(text));
    if (stick) toBottom();
  };
  return {
    text(delta) {
      text += delta;
      if (text.trim()) timer ||= setTimeout(paint, 60);
    },
    end(content) {
      clearTimeout(timer);
      if (!active()) return;
      if (content) { box?.remove(); renderContent(content); }
      else box?.classList.add('partial');
    },
  };
}

// Detach from the running task; it stops and can no longer touch the screen.
function leaveTask() {
  task?.abort.abort();
  task = null;
  setRunning(false);
}

// ---------- History panel ----------
async function renderHistory() {
  const panel = $('#history');
  const chats = await listChats();
  panel.replaceChildren();
  if (!chats.length) panel.append(el('div', 'note', 'No saved chats.'));
  for (const c of chats) {
    const row = el('div', 'chat');
    const open = el('button', 'open', c.title || 'Untitled');
    open.title = new Date(c.updatedAt).toLocaleString();
    open.onclick = async () => {
      const full = await getChat(c.id);
      if (!full) return renderHistory();
      leaveTask();
      show(full);
    };
    const del = el('button', '', '✕');
    del.title = 'Delete this chat';
    del.onclick = async () => { forget((x) => x.id === c.id); await deleteChat(c.id); renderHistory(); };
    row.append(open, del);
    panel.append(row);
  }
  if (chats.length) {
    const all = el('button', '', 'Delete all chats');
    all.onclick = async () => {
      if (all.dataset.sure) { forget(() => true); await clearChats(); renderHistory(); }
      else { all.dataset.sure = '1'; all.textContent = 'Click again to delete all'; }
    };
    panel.append(all);
  }
}
// Deleting the open chat must also keep a running task from saving it again.
function forget(match) {
  if (!convo || !match(convo)) return;
  convo.deleted = true;
  leaveTask();
  const open = !$('#history').hidden;
  show(null);
  $('#history').hidden = !open;
}

// ---------- Events ----------
function send() {
  const t = $('#input').value.trim();
  if (!t || task) return;
  $('#input').value = '';
  start(t);
}
$('#send').onclick = send;
$('#stop').onclick = () => task?.abort.abort();
$('#input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
$('#newchat').onclick = () => { leaveTask(); show(null); $('#input').focus(); };
$('#chats').onclick = async () => {
  const p = $('#history');
  if (p.hidden) await renderHistory().catch((e) => p.replaceChildren(el('div', 'note', `History is unavailable: ${e.message}`)));
  p.hidden = !p.hidden;
};
$('#settings').onclick = () => browser.runtime.openOptionsPage();
log.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a) return;
  e.preventDefault();
  browser.tabs.create({ url: a.href });
});
show(null);
