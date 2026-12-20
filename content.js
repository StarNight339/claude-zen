// Content script: reads the page and performs actions on behalf of the sidebar agent.
(() => {
  if (window.__claudeZenLoaded) return;
  window.__claudeZenLoaded = true;

  const refMap = new Map(); // id -> WeakRef(element)
  const idMap = new WeakMap(); // element -> id
  let counter = 0;
  // Refs look like e5.k3f9 (top frame) or e5.k3f9.f12 (iframe). The middle part is unique to this
  // document, so a ref from an earlier page can never resolve to an element of the current one.
  const DOC = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  let frameSuffix = '';

  const INTERACTIVE_SEL = [
    'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary',
    '[role=button]', '[role=link]', '[role=checkbox]', '[role=radio]', '[role=tab]',
    '[role=menuitem]', '[role=option]', '[role=switch]', '[role=combobox]',
    '[role=textbox]', '[role=searchbox]', '[role=slider]',
    '[contenteditable=""]', '[contenteditable=true]', '[onclick]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(',');
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'svg', 'head', 'link', 'meta']);
  const LANDMARKS = new Set(['nav', 'main', 'header', 'footer', 'aside', 'form', 'dialog']);

  const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

  function refFor(el) {
    let id = idMap.get(el);
    if (!id) {
      id = 'e' + ++counter;
      idMap.set(el, id);
      refMap.set(id, new WeakRef(el));
    }
    return id;
  }

  function getEl(ref) {
    const [id, doc] = String(ref).split('.');
    const el = doc === DOC ? refMap.get(id)?.deref() : null;
    if (!el || !el.isConnected) {
      throw new Error(`Element ${ref} no longer exists (the page changed). Call read_page again to get fresh refs.`);
    }
    return el;
  }

  const shadowOf = (el) => el.openOrClosedShadowRoot ?? el.shadowRoot;

  function* walk(root) {
    for (const el of root.children || []) {
      if (SKIP.has(el.tagName.toLowerCase())) continue;
      yield el;
      const sr = shadowOf(el);
      if (sr) yield* walk(sr);
      yield* walk(el);
    }
  }

  function elementAt(x, y) {
    let el = document.elementFromPoint(x, y);
    while (el) {
      const inner = shadowOf(el)?.elementFromPoint?.(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (!el) throw new Error('No element at those coordinates.');
    if (/^I?FRAME$/.test(el.tagName)) throw new Error('That point is inside an iframe. Use a ref from read_page instead of coordinates.');
    return el;
  }

  // Fields the agent must never fill in and whose values it must never see.
  const SECRET_AUTOCOMPLETE = /^(current-password|new-password|one-time-code|cc-.+)$/;
  const SECRET_WORDS = /pass ?(word|code|phrase)|\bpasswd\b|\b(otp|totp|2fa|mfa|cvv|cvc|csc|pin)\b|one time (code|password)|verification code|security code|(credit|debit|card) ?(card )?(number|no)\b|รหัสผ่าน|รหัสยืนยัน|เลขบัตร|หมายเลขบัตร/i;
  function isSecret(el) {
    const tag = el.tagName.toLowerCase();
    if (tag !== 'input' && tag !== 'select' && tag !== 'textarea') return false;
    if (el.type === 'password') return true;
    if (['submit', 'button', 'reset', 'checkbox', 'radio', 'search'].includes(el.type)) return false;
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
    if (ac.some((t) => SECRET_AUTOCOMPLETE.test(t))) return true;
    const words = [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), ...[...(el.labels || [])].map((l) => l.textContent)]
      .filter(Boolean).join(' ').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_\s]+/g, ' ');
    return SECRET_WORDS.test(words);
  }
  function refuseSecret(el) {
    if (isSecret(el)) throw new Error('This looks like a password, one-time code or payment field. The extension never fills these in; ask the user to do it.');
  }

  function nameOf(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return clean(aria);
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb.split(/\s+/).map((i) => clean(document.getElementById(i)?.textContent)).filter(Boolean).join(' ');
      if (t) return t;
    }
    if (el.labels && el.labels.length) {
      const t = [...el.labels].map((l) => clean(l.textContent)).join(' ');
      if (t) return t;
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      if (['submit', 'button', 'reset'].includes(el.type)) return el.value || '';
      return el.placeholder || el.title || el.name || '';
    }
    if (tag === 'textarea' || tag === 'select') return el.placeholder || el.title || el.name || '';
    if (tag === 'img') return el.alt || '';
    const txt = clean(el.innerText || el.textContent);
    return txt || el.title || el.querySelector('img[alt]')?.alt || '';
  }

  function roleOf(el) {
    const r = el.getAttribute('role');
    if (r) return r;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const t = el.type;
      if (t === 'checkbox' || t === 'radio') return t;
      if (['submit', 'button', 'reset', 'image'].includes(t)) return 'button';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return tag;
  }

  function describe(el) {
    const id = `${refFor(el)}.${DOC}${frameSuffix}`;
    const secret = isSecret(el);
    const role = roleOf(el);
    const name = trunc(nameOf(el), 100);
    let s = `${role}${name ? ` "${name}"` : ''} [ref=${id}]`;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.href) s += ` href="${trunc(el.getAttribute('href') || el.href, 100)}"`;
    if (tag === 'input') {
      s += ` type=${el.type}`;
      if (el.type === 'checkbox' || el.type === 'radio') s += el.checked ? ' checked' : '';
      else if (secret) s += ' [secret field: the user must fill this in]';
      else if (el.value && !['submit', 'button', 'reset'].includes(el.type)) s += ` value="${trunc(el.value, 80)}"`;
    }
    if (tag === 'textarea' && el.value && !secret) s += ` value="${trunc(el.value, 80)}"`;
    if (tag === 'select' && !secret) {
      const opts = [...el.options].slice(0, 15).map((o) => (o.selected ? '*' : '') + trunc(clean(o.text), 40) + (o.value !== o.text ? `=${trunc(o.value, 30)}` : ''));
      s += ` options=[${opts.join(' | ')}${el.options.length > 15 ? ' | …' : ''}]`;
    }
    if (el.disabled) s += ' disabled';
    if (el.getAttribute('aria-expanded')) s += ` expanded=${el.getAttribute('aria-expanded')}`;
    if (el.getAttribute('aria-checked')) s += ` checked=${el.getAttribute('aria-checked')}`;
    if (el.getAttribute('aria-selected') === 'true') s += ' selected';
    return s;
  }

  function readPage({ filter = 'all', viewportOnly = false, maxChars = 40000 } = {}) {
    const lines = [];
    let chars = 0;
    let truncated = false;
    const vh = innerHeight, vw = innerWidth;
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      return (r.width > 0 || r.height > 0) && r.bottom >= 0 && r.right >= 0 && r.top <= vh && r.left <= vw;
    };
    const push = (depth, s) => {
      if (chars > maxChars) { truncated = true; return; }
      const line = ' '.repeat(Math.min(depth, 10)) + s;
      lines.push(line);
      chars += line.length + 1;
    };
    const visit = (node, depth) => {
      if (chars > maxChars) { truncated = true; return; }
      if (node.nodeType === 3) {
        if (filter === 'interactive') return;
        const t = clean(node.nodeValue);
        if (t && (!viewportOnly || (node.parentElement && inView(node.parentElement)))) push(depth, `text "${trunc(t, 200)}"`);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node;
      const tag = el.tagName.toLowerCase();
      if (SKIP.has(tag) || el.hidden || el.getAttribute('aria-hidden') === 'true') return;
      const cs = getComputedStyle(el);
      if (cs.display === 'none') return;
      const hidden = cs.visibility === 'hidden';
      let nextDepth = depth;
      if (!hidden && el.matches(INTERACTIVE_SEL)) {
        if (!viewportOnly || inView(el)) push(depth, describe(el));
        if (!el.querySelector(INTERACTIVE_SEL) && tag !== 'select') return;
        nextDepth = depth + 1;
      } else if (!hidden && /^h[1-6]$/.test(tag)) {
        const t = nameOf(el);
        if (t && (!viewportOnly || inView(el))) push(depth, `heading${tag[1]} "${trunc(t, 150)}"`);
        return;
      } else if (!hidden && LANDMARKS.has(tag) && filter !== 'interactive') {
        push(depth, `<${tag}>`);
        nextDepth = depth + 1;
      }
      const sr = shadowOf(el);
      if (sr) for (const c of sr.childNodes) visit(c, nextDepth);
      for (const c of el.childNodes) visit(c, nextDepth);
    };
    visit(document.body || document.documentElement, 0);
    return {
      url: location.href,
      title: document.title,
      viewport: { width: vw, height: vh },
      scroll: { y: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight },
      tree: lines.join('\n') + (truncated ? '\n[output truncated — use viewport_only, filter=interactive, or find]' : ''),
    };
  }

  function pageText(max = 30000) {
    const t = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    return { url: location.href, title: document.title, text: trunc(t, max), truncated: t.length > max };
  }

  function find(query) {
    const q = query.toLowerCase();
    const out = [];
    const sel = INTERACTIVE_SEL + ',h1,h2,h3,h4,h5,h6,label,p,li,td,th,span,div';
    for (const el of walk(document.documentElement)) {
      if (!el.matches(sel)) continue;
      if (out.length >= 25) break;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const own = clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' '));
      const hay = (nameOf(el) + ' ' + own + ' ' + (el.placeholder || '') + ' ' + (el.getAttribute('data-testid') || '')).toLowerCase();
      if (!hay.includes(q)) continue;
      if (!el.matches(INTERACTIVE_SEL) && !own.toLowerCase().includes(q)) continue;
      out.push(describe(el));
    }
    return out.join('\n');
  }

  function doClick(el, { x, y, double = false, right = false } = {}) {
    if (el.disabled) throw new Error('That element is disabled.');
    const r = el.getBoundingClientRect();
    const at = { clientX: x ?? r.left + r.width / 2, clientY: y ?? r.top + r.height / 2 };
    const button = right ? 2 : 0;
    const base = { bubbles: true, cancelable: true, composed: true, view: window, ...at };
    const fire = (type, init = {}) => {
      const pointer = type.startsWith('pointer');
      return el.dispatchEvent(pointer
        ? new PointerEvent(type, { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, ...init })
        : new MouseEvent(type, { ...base, ...init }));
    };
    fire('pointerover'); fire('mouseover'); fire('pointermove'); fire('mousemove');
    const press = (detail) => {
      const held = { button, buttons: right ? 2 : 1, detail };
      fire('pointerdown', held);
      if (fire('mousedown', held)) {
        for (let n = el; n; n = n.parentElement) {
          if (n.matches(INTERACTIVE_SEL)) { n.focus?.({ preventScroll: true }); break; }
        }
      }
      fire('pointerup', { button, detail });
      fire('mouseup', { button, detail });
      if (right) fire('contextmenu', { button });
      else if (typeof el.click === 'function') el.click();
      else fire('click', { button, detail });
    };
    press(1);
    if (double && !right) { press(2); fire('dblclick', { detail: 2 }); }
  }

  function setValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Rich text editors differ in which input path they accept: try them in order, checking after each.
  async function typeRich(el, text, clear) {
    const sel = getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    if (!clear) range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
    const probe = clean(text).slice(0, 40);
    const current = () => clean(el.innerText ?? el.textContent);
    const before = current();
    const accepted = async () => {
      await sleep(120);
      const now = current();
      return probe ? now.includes(probe) && (now !== before || clear) : now !== before || !before;
    };
    if (text) document.execCommand('insertText', false, text);
    else document.execCommand('delete', false);
    if (await accepted()) return;
    if (text && current() === before) {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, composed: true, clipboardData: dt }));
      if (await accepted()) return;
    }
    throw new Error('The editor did not accept the text as expected. Take a screenshot to see its current state.');
  }

  async function doType(el, text, { clear = true, submit = false } = {}) {
    refuseSecret(el);
    if (el.disabled || el.readOnly) throw new Error('That field is disabled or read-only.');
    el.scrollIntoView?.({ block: 'center', inline: 'center' });
    el.focus();
    if (el.isContentEditable) {
      await typeRich(el, text, clear);
    } else if ((el.tagName === 'INPUT' && !NOT_TEXT.has(el.type)) || el.tagName === 'TEXTAREA') {
      const next = clear ? text : el.value + text;
      const ev = { bubbles: true, composed: true, inputType: 'insertText', data: text };
      if (!el.dispatchEvent(new InputEvent('beforeinput', { ...ev, cancelable: true }))) throw new Error('The page blocked this input.');
      setValue(el, next);
      el.dispatchEvent(new InputEvent('input', ev));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      if (el.value !== next) throw new Error(`The field now contains "${trunc(el.value, 80)}" instead of the requested text.`);
    } else {
      throw new Error('Element is not a text field.');
    }
    if (submit) pressKey('Enter', el);
  }
  const NOT_TEXT = new Set(['checkbox', 'radio', 'file', 'submit', 'button', 'reset', 'image', 'range', 'color', 'hidden']);

  const KEY_CODES = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, PageUp: 33, PageDown: 34, End: 35, Home: 36 };
  const activeEl = () => {
    let el = document.activeElement;
    while (el && shadowOf(el)?.activeElement) el = shadowOf(el).activeElement;
    return el || document.body;
  };

  function pressKey(combo, target) {
    const parts = combo === '+' ? ['+'] : combo.split('+');
    let key = parts.pop();
    if (key.toLowerCase() === 'space') key = ' ';
    const mods = parts.map((p) => p.toLowerCase());
    const el = target || activeEl();
    const code = key === ' ' ? 'Space' : /^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : /^\d$/.test(key) ? 'Digit' + key : key;
    const keyCode = KEY_CODES[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
    const init = {
      key, code, keyCode, which: keyCode,
      bubbles: true, cancelable: true, composed: true,
      ctrlKey: mods.includes('ctrl') || mods.includes('control'),
      shiftKey: mods.includes('shift'), altKey: mods.includes('alt'),
      metaKey: mods.includes('meta') || mods.includes('cmd'),
    };
    let proceed = el.dispatchEvent(new KeyboardEvent('keydown', init));
    if (proceed && (key === 'Enter' || key.length === 1)) proceed = el.dispatchEvent(new KeyboardEvent('keypress', init));
    if (proceed) {
      if (key === 'Enter') {
        const form = el.form || el.closest?.('form');
        if (el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SUMMARY') el.click();
        else if (form && el.tagName === 'INPUT') form.requestSubmit();
      } else if (key === 'Escape') el.blur?.();
      else if (key === 'a' && init.ctrlKey) el.select?.();
    }
    el.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  // Resolves once the DOM has been quiet for `quiet` ms, or after `max` ms.
  function settle({ quiet = 400, max = 4000 } = {}) {
    return new Promise((resolve) => {
      const done = () => { mo.disconnect(); clearTimeout(t); clearTimeout(cap); resolve('settled'); };
      const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, quiet); });
      let t = setTimeout(done, quiet);
      const cap = setTimeout(done, max);
      mo.observe(document, { childList: true, subtree: true, attributes: true, characterData: true });
    });
  }

  function doScroll({ direction = 'down', amount = 600, ref } = {}) {
    if (ref) { getEl(ref).scrollIntoView({ block: 'center', behavior: 'instant' }); }
    else {
      const dx = direction === 'right' ? amount : direction === 'left' ? -amount : 0;
      const dy = direction === 'down' ? amount : direction === 'up' ? -amount : 0;
      if (direction === 'top') scrollTo({ top: 0 });
      else if (direction === 'bottom') scrollTo({ top: document.documentElement.scrollHeight });
      else scrollBy({ left: dx, top: dy, behavior: 'instant' });
    }
    return `Scrolled. scrollY=${Math.round(scrollY)} of ${document.documentElement.scrollHeight}`;
  }

  const handlers = {
    read_page: (m) => readPage(m),
    page_text: () => pageText(),
    find: (m) => find(m.query),
    viewport: () => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, url: location.href, title: document.title }),
    settle: (m) => settle(m),
    // Resolves what an action will hit. The returned ref + text are sent back with the action and re-checked.
    target: (m) => {
      const el = m.ref ? getEl(m.ref) : m.x != null ? elementAt(m.x, m.y) : activeEl();
      if (m.fill) refuseSecret(el); // before the user is asked to approve it
      return { ref: `${refFor(el)}.${DOC}${frameSuffix}`, text: describe(el) };
    },
    click: (m) => {
      const el = getEl(m.ref);
      const label = describe(el);
      if (m.x != null) {
        if (elementAt(m.x, m.y) !== el) throw new Error('The page moved and a different element is at those coordinates now. Take a new screenshot.');
      } else el.scrollIntoView?.({ block: 'center', inline: 'center' });
      doClick(el, m);
      return `Clicked ${label}`;
    },
    type: async (m) => { const el = getEl(m.ref); await doType(el, m.text, m); return `Typed into ${describe(el)}`; },
    key: (m) => { pressKey(m.key, getEl(m.ref)); return `Pressed ${m.key}`; },
    scroll: (m) => doScroll(m),
    select_option: (m) => {
      const el = getEl(m.ref);
      if (el.tagName !== 'SELECT') throw new Error('Element is not a <select>.');
      refuseSecret(el);
      const v = String(m.value).toLowerCase();
      const opt = [...el.options].find((o) => o.value.toLowerCase() === v || clean(o.text).toLowerCase() === v)
        || [...el.options].find((o) => clean(o.text).toLowerCase().includes(v));
      if (!opt) throw new Error('No matching option.');
      el.value = opt.value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return `Selected "${clean(opt.text)}"`;
    },
  };

  // Same key the sidebar uses for site permissions (see src/permissions.js).
  const siteKey = () => (/^https?:$/.test(location.protocol) ? location.host : location.protocol);

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.__claudeZen) return;
    frameSuffix = msg.frameId ? `.f${msg.frameId}` : '';
    return (async () => {
      const h = Object.hasOwn(handlers, msg.action) ? handlers[msg.action] : null;
      if (!h) throw new Error('Unknown action ' + msg.action);
      // The permission was decided for one site; refuse if the frame has navigated elsewhere since.
      if (msg.expectSite && /^https?:$/.test(location.protocol) && siteKey() !== msg.expectSite) {
        throw new Error('The page navigated to another site before the action ran. Read the page again.');
      }
      if (msg.expectText != null && describe(getEl(msg.ref)) !== msg.expectText) {
        throw new Error('The element changed since it was checked. Read the page again.');
      }
      return h(msg);
    })().then((result) => ({ result }), (e) => ({ error: e.message }));
  });
})();
