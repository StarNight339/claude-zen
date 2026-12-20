// Tool definitions and their execution against the browser.
import { frameSite, siteOf } from './permissions.js';

const tabProp = { tab_id: { type: 'integer', description: 'Optional. Tab to act on; defaults to the current task tab.' } };
const tool = (name, description, properties = {}, required = []) => ({
  name, description, input_schema: { type: 'object', properties, required, additionalProperties: false },
});
const str = { type: 'string' }, num = { type: 'number' }, bool = { type: 'boolean' };

export const TOOLS = [
  tool('read_page', 'Get a text outline of the page, including iframes, with [ref=…] ids for interactive elements. Use refs with click/type/etc. Call again after the page changes.',
    { filter: { type: 'string', enum: ['all', 'interactive'] }, viewport_only: bool, ...tabProp }),
  tool('page_text', 'Get the visible plain text of the page (good for reading articles/emails).', tabProp),
  tool('find', 'Find elements whose label/text contains a query. Returns refs.', { query: str, ...tabProp }, ['query']),
  tool('screenshot', "Screenshot of the visible viewport. Coordinates in click are in this image's pixel space.", tabProp),
  tool('click', 'Click an element by ref (preferred) or by x,y coordinates in the latest screenshot of that tab.',
    { ref: str, x: num, y: num, double: bool, right: bool, ...tabProp }),
  tool('type', 'Type text into an input/textarea/contenteditable by ref. Replaces existing text unless clear=false. submit=true presses Enter afterwards.',
    { ref: str, text: str, clear: bool, submit: bool, ...tabProp }, ['ref', 'text']),
  tool('key', 'Press a key or combo such as Enter, Escape, ArrowDown, ctrl+a, shift+Tab. Optionally target a ref; otherwise the focused element.',
    { key: str, ref: str, ...tabProp }, ['key']),
  tool('scroll', 'Scroll the page (direction, amount in px) or scroll a ref into view.',
    { direction: { type: 'string', enum: ['up', 'down', 'left', 'right', 'top', 'bottom'] }, amount: num, ref: str, ...tabProp }),
  tool('select_option', 'Choose an option in a <select> by value or visible text.', { ref: str, value: str, ...tabProp }, ['ref', 'value']),
  tool('navigate', 'Navigate the tab to a URL, or "back" / "forward" / "reload".', { url: str, ...tabProp }, ['url']),
  tool('tabs_list', 'List tabs in this window.'),
  tool('tab_open', 'Open a URL in a new tab and make it the task tab.', { url: str }, ['url']),
  tool('tab_switch', 'Activate a tab by id and make it the task tab.', { tab_id: { type: 'integer' } }, ['tab_id']),
  tool('wait', 'Wait up to 10 seconds for the page to settle.', { seconds: num }),
];

// Returns an error string, or null when the input fits the tool's schema.
export function validate(name, input) {
  const def = TOOLS.find((t) => t.name === name);
  if (!def) return `Unknown tool ${name}`;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Input must be an object';
  const { properties, required } = def.input_schema;
  for (const k of required) if (!Object.hasOwn(input, k)) return `Missing "${k}"`;
  for (const [k, v] of Object.entries(input)) {
    if (!Object.hasOwn(properties, k)) return `Unexpected "${k}"`;
    const p = properties[k];
    const ok = p.type === 'integer' ? Number.isInteger(v) : p.type === 'number' ? Number.isFinite(v) : typeof v === p.type;
    if (!ok) return `"${k}" must be a ${p.type}`;
    if (p.enum && !p.enum.includes(v)) return `"${k}" must be one of ${p.enum.join(', ')}`;
  }
  if (name === 'click' && !input.ref && (input.x == null || input.y == null)) return 'Give a ref, or both x and y';
  return null;
}

const frameOf = (ref) => Number(/\.f(\d+)$/.exec(ref || '')?.[1] || 0);

function webUrl(raw) {
  const url = /^[a-z][a-z\d+.-]*:/i.test(raw) && !/^[^/:]+:\d+(\/|$)/.test(raw) ? raw : 'https://' + raw;
  let u;
  try { u = new URL(url); } catch { throw new Error('That is not a valid URL.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http(s) URLs are allowed.');
  return u.href;
}

// One executor per task. `api` is the browser.* namespace, `shrink(dataUrl, w, h)` re-encodes a screenshot.
export function createExecutor({ api, perms, startTab, shrink, signal, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let taskTab = startTab;
  const scales = new Map(); // tabId -> scale of the last screenshot

  const checkAbort = () => { if (signal?.aborted) throw new Error('Cancelled by user.'); };

  async function send(tabId, frameId, msg) {
    const go = () => api.tabs.sendMessage(tabId, { __claudeZen: true, frameId, ...msg }, { frameId });
    let r;
    try { r = await go(); } catch (e) {
      // Retry only when nothing was listening. Any other failure may mean the action already ran.
      if (!/Receiving end does not exist/i.test(e.message)) throw Object.assign(new Error('The page went away (it probably navigated). Read the page again.'), { gone: true });
      try { await api.tabs.executeScript(tabId, { file: 'content.js', frameId, matchAboutBlank: true }); }
      catch { throw new Error('This page cannot be accessed by extensions (about:, the add-ons site, PDF viewer…).'); }
      r = await go();
    }
    if (!r) throw new Error('No response from the page.');
    if (r.error) throw new Error(r.error);
    return r.result;
  }

  async function waitForLoad(tabId, timeout = 15000) {
    await sleep(200);
    for (const end = Date.now() + timeout; Date.now() < end && !signal?.aborted;) {
      if ((await api.tabs.get(tabId)).status === 'complete') break;
      await sleep(200);
    }
    await send(tabId, 0, { action: 'settle' }).catch(() => {});
  }

  const getTab = (id) => api.tabs.get(id).catch(() => { throw new Error('Tab no longer exists. Use tabs_list.'); });
  const getFrames = async (tabId) => (await api.webNavigation.getAllFrames({ tabId })) || [];

  // Runs a read action in the top frame and every visible iframe the user has not blocked.
  async function readFrames(tab, msg, format) {
    const frames = await getFrames(tab.id);
    const top = await send(tab.id, 0, { ...msg, expectSite: siteOf(tab.url) });
    const parts = [format(top)];
    const subs = frames.filter((f) => f.frameId !== 0 && /^(https?:|about:(blank|srcdoc))/.test(f.url)).slice(0, 12);
    for (const f of subs) {
      const site = frameSite(frames, f.frameId);
      if (perms.denied(site)) { parts.push(`--- iframe from ${site}: blocked by the user`); continue; }
      try {
        const vp = await send(tab.id, f.frameId, { action: 'viewport', expectSite: site });
        if (vp.width < 40 || vp.height < 20) continue;
        const body = format(await send(tab.id, f.frameId, { ...msg, maxChars: 10000, expectSite: site }), true);
        if (body.trim()) parts.push(`--- iframe from ${site}\n${body}`);
      } catch { /* frame vanished or is not scriptable */ }
    }
    return parts.filter(Boolean).join('\n\n');
  }

  async function screenshot(tab) {
    if (!tab.active) { await api.tabs.update(tab.id, { active: true }); await sleep(300); }
    const frames = await getFrames(tab.id);
    for (const f of frames) perms.assertNotDenied(frameSite(frames, f.frameId));
    const vp = await send(tab.id, 0, { action: 'viewport' });
    const data = await api.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 70 });
    const now = await getTab(tab.id);
    if (!now.active || now.url !== tab.url) throw new Error('The visible tab changed during the screenshot. Try again.');
    const scale = Math.min(1, 1280 / vp.width, 1280 / vp.height);
    const w = Math.round(vp.width * scale), h = Math.round(vp.height * scale);
    const out = await shrink(data, w, h);
    scales.set(tab.id, scale);
    return [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: out } },
      { type: 'text', text: `Screenshot ${w}x${h}px of ${tab.url}` },
    ];
  }

  // click / type / key / select_option: resolve the exact element, get permission for it, then act on that same element.
  async function act(name, input, tab) {
    const frameId = frameOf(input.ref);
    const site = frameId ? frameSite(await getFrames(tab.id), frameId) : siteOf(tab.url);
    if (!site) throw new Error('That frame no longer exists. Read the page again.');
    perms.assertNotDenied(site);
    const point = {};
    if (name === 'click' && !input.ref) {
      const scale = scales.get(tab.id);
      if (!scale) throw new Error('Take a screenshot of this tab before clicking by coordinates.');
      point.x = input.x / scale;
      point.y = input.y / scale;
    }
    const target = await send(tab.id, frameId, { action: 'target', fill: name === 'type' || name === 'select_option', ref: input.ref, ...point, expectSite: site });
    const detail = name === 'type' ? ` ← "${input.text}"${input.submit ? ' then press Enter' : ''}`
      : name === 'key' ? ` ← ${input.key}` : name === 'select_option' ? ` ← "${input.value}"`
      : input.right ? ' (right click)' : input.double ? ' (double click)' : '';
    await perms.act({ site, summary: `${name}: ${target.text}${detail}` });
    checkAbort();
    const { tab_id, ...args } = input;
    let out;
    try {
      out = await send(tab.id, frameId, { ...args, ...point, action: name, ref: target.ref, expectText: target.text, expectSite: site });
    } catch (e) {
      if (!e.gone) throw e;
      out = `${name} was sent and the page navigated.`;
    }
    await waitForLoad(tab.id);
    const now = await getTab(tab.id);
    return now.url === tab.url ? out : `${out}\nThe tab is now at ${now.url}`;
  }

  async function exec(name, input) {
    if (name === 'tabs_list') {
      const tabs = (await api.tabs.query({ currentWindow: true })).filter((t) => !perms.denied(siteOf(t.url)));
      return tabs.map((t) => `id=${t.id}${t.active ? ' (active)' : ''}${t.id === taskTab ? ' (task)' : ''} "${t.title}" ${t.url}`).join('\n');
    }
    if (name === 'wait') {
      const s = Math.max(0, Math.min(10, input.seconds ?? 2));
      for (const end = Date.now() + s * 1000; Date.now() < end;) { checkAbort(); await sleep(Math.min(250, end - Date.now())); }
      return 'Waited.';
    }
    if (name === 'tab_open') {
      const url = webUrl(input.url);
      await perms.act({ site: siteOf(url), summary: `Open in a new tab: ${url}` });
      checkAbort();
      const t = await api.tabs.create({ url });
      taskTab = t.id;
      perms.readable.add(t.id);
      await waitForLoad(t.id);
      return `Opened tab id=${t.id}`;
    }

    const tab = await getTab(input.tab_id ?? taskTab);
    const site = siteOf(tab.url);
    switch (name) {
      case 'tab_switch':
        perms.assertNotDenied(site);
        await api.tabs.update(tab.id, { active: true });
        taskTab = tab.id;
        return `Switched to tab ${tab.id}`;
      case 'navigate': {
        const history = { back: 'goBack', forward: 'goForward', reload: 'reload' }[input.url];
        const url = history ? null : webUrl(input.url);
        // Sending a tab somewhere destroys what is on it, so a tab outside the task needs permission for its own site too.
        if (history || !perms.readable.has(tab.id)) await perms.act({ site, summary: `navigate: ${input.url} (${tab.title})` });
        if (url) await perms.act({ site: siteOf(url), summary: `Go to ${url}` });
        checkAbort();
        if (history) await api.tabs[history](tab.id);
        else await api.tabs.update(tab.id, { url });
        await waitForLoad(tab.id);
        return `Navigated. Now at ${(await getTab(tab.id)).url}`;
      }
      case 'click': case 'type': case 'key': case 'select_option':
        await perms.read({ site, tabId: tab.id, title: tab.title });
        return act(name, input, tab);
    }

    await perms.read({ site, tabId: tab.id, title: tab.title });
    checkAbort();
    switch (name) {
      case 'read_page':
        return readFrames(tab, { action: 'read_page', filter: input.filter, viewportOnly: input.viewport_only },
          (r, sub) => (sub ? r.tree : `URL: ${r.url}\nTitle: ${r.title}\nViewport: ${r.viewport.width}x${r.viewport.height}, scrollY ${r.scroll.y}/${r.scroll.pageHeight}\n\n${r.tree}`));
      case 'page_text':
        return readFrames(tab, { action: 'page_text' },
          (r, sub) => (sub ? r.text : `URL: ${r.url}\nTitle: ${r.title}\n\n${r.text}`) + (r.truncated ? '\n[truncated]' : ''));
      case 'find':
        return (await readFrames(tab, { action: 'find', query: input.query }, (r) => r)) || 'No matching elements.';
      case 'scroll': {
        const frameId = frameOf(input.ref);
        const s = frameId ? frameSite(await getFrames(tab.id), frameId) : site;
        perms.assertNotDenied(s);
        const { tab_id, ...args } = input;
        return send(tab.id, frameId, { ...args, action: 'scroll', expectSite: s });
      }
      case 'screenshot':
        return screenshot(tab);
    }
    throw new Error('Unknown tool ' + name);
  }

  return async (name, input) => {
    const bad = validate(name, input);
    if (bad) return { error: true, content: `Invalid input: ${bad}. Received: ${JSON.stringify(input)}` };
    try { return { content: (await exec(name, input)) || '(empty)' }; }
    catch (e) { return { error: true, content: 'Error: ' + e.message }; }
  };
}
