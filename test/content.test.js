import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createRenderer } from '../src/markdown.js';

const src = readFileSync(new URL('../content.js', import.meta.url), 'utf8');
function load(html, url = 'https://a.test/') {
  const { window: w } = new JSDOM(html, { url, runScripts: 'outside-only' });
  let listener;
  w.browser = { runtime: { onMessage: { addListener: (f) => { listener = f; } } } };
  w.PointerEvent ??= w.MouseEvent;
  w.eval(src);
  const send = (action, m = {}) => listener({ __claudeZen: true, frameId: 0, action, ...m });
  const refs = async (frameId = 0) => [...(await send('read_page', { frameId })).result.tree.matchAll(/\[ref=(\S+?)\]/g)].map((m) => m[1]);
  return { w, send, refs };
}

test('a ref from one document never resolves in another', async () => {
  const a = load('<button>One</button>'), b = load('<button>Delete</button>');
  const [ref] = await a.refs();
  assert.match((await b.send('click', { ref })).error, /no longer exists/);
  assert.match((await a.send('click', { ref })).result, /Clicked button "One"/);
  assert.match((await a.refs(12))[0], /\.f12$/);
});

test('click refuses if the element changed or the site changed after approval', async () => {
  const { w, send, refs } = load('<button>Cancel</button>');
  let clicks = 0;
  w.document.querySelector('button').onclick = () => { clicks++; };
  const t = (await send('target', { ref: (await refs())[0] })).result;
  w.document.querySelector('button').textContent = 'Buy';
  assert.match((await send('click', { ref: t.ref, expectText: t.text })).error, /changed/);
  assert.match((await send('click', { ref: t.ref, expectSite: 'b.test' })).error, /another site/);
  assert.equal(clicks, 0);
});

test('secret fields are never filled or revealed', async () => {
  const fields = ['type=password', 'autocomplete="one-time-code"', 'autocomplete="section-a cc-number"', 'name=cardNumber', 'id=otp_code', 'placeholder="รหัสผ่าน"', 'aria-label="Security code"'];
  for (const f of fields) {
    const { w, send, refs } = load(`<input ${f} value="s3cret">`);
    const [ref] = await refs();
    assert.match((await send('type', { ref, text: 'x' })).error, /never fills/, f);
    assert.match((await send('target', { ref, fill: true })).error, /never fills/, f);
    assert.equal(w.document.querySelector('input').value, 's3cret');
    assert.doesNotMatch((await send('read_page')).result.tree, /s3cret/, f);
  }
  for (const f of ['name=shipping', 'name=q placeholder="Search"', 'name=opinion', 'name=postcode']) {
    const { send, refs } = load(`<input ${f}>`);
    assert.match((await send('type', { ref: (await refs())[0], text: 'x' })).result, /Typed/, f);
  }
});

test('typing fires input events, Enter submits once, shadow DOM is searchable', async () => {
  const { w, send, refs } = load('<form><input name=q></form><div id=h></div>');
  let inputs = 0, submits = 0;
  w.document.querySelector('input').addEventListener('input', () => { inputs++; });
  w.document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); submits++; });
  await send('type', { ref: (await refs())[0], text: 'cats', submit: true });
  assert.deepEqual([w.document.querySelector('input').value, inputs, submits], ['cats', 1, 1]);
  w.document.getElementById('h').attachShadow({ mode: 'open' }).innerHTML = '<button>Hidden gem</button>';
  assert.match((await send('find', { query: 'gem' })).result, /Hidden gem/);
});

test('markdown output cannot run code or load remote content', () => {
  const { window } = new JSDOM('');
  const html = (s) => { const d = window.document.createElement('div'); d.append(createRenderer(window)(s)); return d.innerHTML; };
  const out = html('**hi** ![x](https://evil.test/?d=1) <img src=x onerror=1> <style>a{}</style> <a href="javascript:1">j</a> [ok](https://a.test)');
  assert.match(out, /<strong>hi<\/strong>/);
  assert.doesNotMatch(out, /<img|<style|onerror|javascript:/);
  assert.match(out, /href="https:\/\/a\.test"/);
});
