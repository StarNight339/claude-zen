// Content script: reads the page and performs actions on behalf of the sidebar agent.
(() => {
  if (window.__claudeZenLoaded) return;
  window.__claudeZenLoaded = true;

  const refMap = new Map(); // id -> WeakRef(element)
  const idMap = new WeakMap(); // element -> id
  let counter = 0;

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
    const el = refMap.get(ref)?.deref();
    if (!el || !el.isConnected) {
      throw new Error(`Element ${ref} no longer exists. Call read_page again to get fresh refs.`);
    }
    return el;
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
    const id = refFor(el);
    const role = roleOf(el);
    const name = trunc(nameOf(el), 100);
    let s = `${role}${name ? ` "${name}"` : ''} [ref=${id}]`;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' && el.href) s += ` href="${trunc(el.getAttribute('href') || el.href, 100)}"`;
    if (tag === 'input') {
      s += ` type=${el.type}`;
      if (el.type === 'checkbox' || el.type === 'radio') s += el.checked ? ' checked' : '';
      else if (el.type !== 'password' && el.value && !['submit', 'button', 'reset'].includes(el.type)) s += ` value="${trunc(el.value, 80)}"`;
    }
    if (tag === 'textarea' && el.value) s += ` value="${trunc(el.value, 80)}"`;
    if (tag === 'select') {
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
      if (el.shadowRoot) for (const c of el.shadowRoot.childNodes) visit(c, nextDepth);
      for (const c of el.childNodes) visit(c, nextDepth);
    };
    visit(document.body || document.documentElement, 0);
    return {
      url: location.href,
      title: document.title,
      viewport: { width: vw, height: vh },
      scroll: { y: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight },
      tree: lines.join('\n') + (truncated ? '\n[output truncated — use viewportOnly, filter=interactive, or find]' : ''),
    };
  }

  function pageText(max = 30000) {
    const t = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    return { url: location.href, title: document.title, text: trunc(t, max), truncated: t.length > max };
  }

  function find(query) {
    const q = query.toLowerCase();
    const out = [];
    const all = document.querySelectorAll(INTERACTIVE_SEL + ',h1,h2,h3,h4,h5,h6,label,p,li,td,th,span,div');
    for (const el of all) {
      if (out.length >= 25) break;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const own = clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join(' '));
      const hay = (nameOf(el) + ' ' + own + ' ' + (el.placeholder || '') + ' ' + (el.getAttribute('data-testid') || '')).toLowerCase();
      if (!hay.includes(q)) continue;
      if (!el.matches(INTERACTIVE_SEL) && !own.toLowerCase().includes(q)) continue;
      out.push(describe(el));
    }
    return out.length ? out.join('\n') : 'No matching elements.';
  }

  const mouse = (el, type, init) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, ...init }));

  function doClick(el, { x, y, double = false, right = false } = {}) {
    const r = el.getBoundingClientRect();
    const cx = x ?? r.left + r.width / 2;
    const cy = y ?? r.top + r.height / 2;
    const init = { clientX: cx, clientY: cy, button: right ? 2 : 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, ...init }));
    mouse(el, 'mousedown', init);
    if (el.focus) el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, ...init }));
    mouse(el, 'mouseup', init);
    if (right) { mouse(el, 'contextmenu', init); return; }
    const click = () => (typeof el.click === 'function' ? el.click() : mouse(el, 'click', init));
    click();
    if (double) { click(); mouse(el, 'dblclick', init); }
  }

  function setValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
  }

  function doType(el, text, { clear = true, submit = false } = {}) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.focus();
    if (el.isContentEditable) {
      if (clear) { document.execCommand('selectAll', false); document.execCommand('delete', false); }
      document.execCommand('insertText', false, text);
    } else if ('value' in el) {
      const next = clear ? text : el.value + text;
      setValue(el, next);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      throw new Error('Element is not a text field.');
    }
    if (submit) pressKey('Enter', el);
  }

  function pressKey(combo, target) {
    const parts = combo.split('+');
    const key = parts.pop();
    const mods = parts.map((p) => p.toLowerCase());
    const el = target || document.activeElement || document.body;
    const init = {
      key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key,
      bubbles: true, cancelable: true,
      ctrlKey: mods.includes('ctrl') || mods.includes('control'),
      shiftKey: mods.includes('shift'), altKey: mods.includes('alt'),
      metaKey: mods.includes('meta') || mods.includes('cmd'),
    };
    const down = new KeyboardEvent('keydown', init);
    el.dispatchEvent(down);
    if (key === 'Enter') el.dispatchEvent(new KeyboardEvent('keypress', init));
    el.dispatchEvent(new KeyboardEvent('keyup', init));
    if (!down.defaultPrevented) {
      if (key === 'Enter') {
        const form = el.form || el.closest?.('form');
        if (form && el.tagName !== 'TEXTAREA') { try { form.requestSubmit(); } catch { form.submit(); } }
        else if (el.tagName === 'BUTTON' || el.tagName === 'A') el.click();
      } else if (key === 'Escape' && el.blur) el.blur();
      else if (key === 'a' && init.ctrlKey && el.select) el.select();
    }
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
    describe: (m) => {
      if (m.ref) return describe(getEl(m.ref));
      const el = document.elementFromPoint(m.x, m.y);
      return el ? describe(el) : 'nothing';
    },
    click: (m) => {
      let el;
      if (m.ref) { el = getEl(m.ref); el.scrollIntoView({ block: 'center', inline: 'center' }); doClick(el, m); }
      else {
        el = document.elementFromPoint(m.x, m.y);
        if (!el) throw new Error('No element at those coordinates.');
        doClick(el, m);
      }
      return `Clicked ${describe(el)}`;
    },
    type: (m) => { const el = getEl(m.ref); doType(el, m.text, m); return `Typed into ${describe(el)}`; },
    key: (m) => { pressKey(m.key, m.ref ? getEl(m.ref) : null); return `Pressed ${m.key}`; },
    scroll: (m) => doScroll(m),
    select_option: (m) => {
      const el = getEl(m.ref);
      if (el.tagName !== 'SELECT') throw new Error('Element is not a <select>.');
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

  browser.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.__claudeZen) return;
    const h = handlers[msg.action];
    if (!h) return Promise.resolve({ error: 'Unknown action ' + msg.action });
    try {
      return Promise.resolve(h(msg)).then((result) => ({ result })).catch((e) => ({ error: e.message }));
    } catch (e) {
      return Promise.resolve({ error: e.message });
    }
  });
})();
