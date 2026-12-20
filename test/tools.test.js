import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameSite, Permissions, siteOf } from '../src/permissions.js';
import { createExecutor, validate } from '../src/tools.js';

function setup({ answer = 'once', sites = {}, requireApproval = true, frames, vp = { width: 2560, height: 1000 }, onSend } = {}) {
  const tabs = new Map([[1, { id: 1, windowId: 9, active: true, status: 'complete', title: 'A', url: 'https://a.test/x' }], [2, { id: 2, windowId: 9, active: false, status: 'complete', title: 'Bank', url: 'https://bank.test/' }]]);
  const sent = [], asked = [], saved = [];
  const api = {
    tabs: {
      get: async (id) => { if (!tabs.has(id)) throw new Error('no'); return { ...tabs.get(id) }; },
      query: async () => [...tabs.values()],
      update: async (id, p) => { if (p.active) for (const t of tabs.values()) t.active = false; Object.assign(tabs.get(id), p); },
      create: async ({ url }) => { tabs.set(3, { id: 3, windowId: 9, active: true, status: 'complete', title: 'N', url }); return tabs.get(3); },
      captureVisibleTab: async () => 'data:image/jpeg;base64,AA',
      executeScript: async () => {},
      sendMessage: async (id, m, { frameId }) => {
        sent.push({ id, ...m, frameId });
        const custom = await onSend?.(m, tabs);
        if (custom) return custom;
        if (m.action === 'viewport') return { result: vp };
        if (m.action === 'target') return { result: { ref: m.ref || 'e7.doc1', text: 'button "Pay"' } };
        if (m.action === 'read_page') return { result: { url: 'u', title: 't', viewport: vp, scroll: {}, tree: 'tree' } };
        return { result: 'done' };
      },
    },
    webNavigation: { getAllFrames: async () => frames || [{ frameId: 0, parentFrameId: -1, url: 'https://a.test/x' }] },
  };
  const perms = new Permissions({ sites, requireApproval, startTab: 1, ask: async (q) => { asked.push(q); return typeof answer === 'function' ? answer(q, tabs) : answer; }, save: async (...a) => saved.push(a) });
  return { exec: createExecutor({ api, perms, startTab: 1, shrink: async () => 'AA', sleep: async () => {} }), sent, asked, saved, tabs };
}
const acts = (s, name) => s.sent.filter((m) => m.action === name);

test('coordinates are unscaled once: the approved element is the clicked one', async () => {
  const s = setup();
  assert.match((await s.exec('click', { x: 100, y: 50 })).content, /screenshot/);
  await s.exec('screenshot', {});
  await s.exec('click', { x: 100, y: 50 });
  const [target] = acts(s, 'target'), [click] = acts(s, 'click');
  assert.deepEqual([target.x, target.y], [200, 100]);
  assert.deepEqual([click.x, click.y, click.ref, click.expectText], [200, 100, 'e7.doc1', 'button "Pay"']);
  assert.match(s.asked[0].summary, /button "Pay"/);
});

test('denying stops the action; "task" covers only that site', async () => {
  const no = setup({ answer: 'deny' });
  assert.equal((await no.exec('click', { ref: 'e1.d' })).error, true);
  assert.equal(acts(no, 'click').length, 0);

  const s = setup({ answer: 'task' });
  await s.exec('click', { ref: 'e1.d' });
  await s.exec('click', { ref: 'e1.d' });
  assert.equal(s.asked.length, 1);
  await s.exec('navigate', { url: 'b.test' });
  assert.deepEqual(s.asked.map((a) => a.site), ['a.test', 'b.test']);
});

test('"always" is saved for the site; a blocked site cannot be read, captured, opened or acted on', async () => {
  const s = setup({ answer: 'always' });
  await s.exec('click', { ref: 'e1.d' });
  assert.deepEqual(s.saved, [['a.test', 'allow']]);

  const b = setup({ sites: { 'a.test': 'deny' }, requireApproval: false });
  for (const [n, i] of [['read_page', {}], ['page_text', {}], ['find', { query: 'x' }], ['screenshot', {}], ['scroll', {}], ['click', { ref: 'e1.d' }], ['tab_open', { url: 'https://a.test' }], ['tab_switch', { tab_id: 1 }]]) {
    assert.match((await b.exec(n, i)).content, /blocked a\.test/, n);
  }
  assert.equal(b.sent.length, 0);
  assert.doesNotMatch((await b.exec('tabs_list', {})).content, /a\.test/);
});

test('reading another tab asks first, even with approvals off', async () => {
  const s = setup({ answer: 'deny', requireApproval: false });
  assert.equal((await s.exec('read_page', { tab_id: 2 })).error, true);
  assert.equal(s.asked[0].site, 'bank.test');
  await s.exec('tab_switch', { tab_id: 2 });
  assert.equal((await s.exec('screenshot', {})).error, true);
  assert.equal(s.sent.length, 0);
});

test('iframes use their own site for permissions', async () => {
  const frames = [{ frameId: 0, parentFrameId: -1, url: 'https://a.test/x' }, { frameId: 5, parentFrameId: 0, url: 'https://pay.test/' }, { frameId: 6, parentFrameId: 5, url: 'about:srcdoc' }];
  assert.equal(frameSite(frames, 6), 'pay.test');
  const s = setup({ frames, sites: { 'a.test': 'allow' } });
  await s.exec('click', { ref: 'e1.d.f5' });
  assert.equal(s.asked[0].site, 'pay.test');
  assert.equal(acts(s, 'click')[0].frameId, 5);

  const d = setup({ frames, sites: { 'pay.test': 'deny' } });
  assert.match((await d.exec('read_page', {})).content, /pay\.test: blocked/);
  assert.equal(d.sent.filter((m) => m.frameId !== 0).length, 0);
  assert.match((await d.exec('screenshot', {})).content, /blocked pay\.test/);
});

test('an action is never re-sent when the page goes away mid-click', async () => {
  const s = setup({ onSend: (m) => { if (m.action === 'click') throw new Error('Message manager disconnected'); } });
  const r = await s.exec('click', { ref: 'e1.d' });
  assert.equal(r.error, undefined);
  assert.equal(acts(s, 'click').length, 1);
});

test('a screenshot is discarded if the user switched tabs', async () => {
  const s = setup({ onSend: (m, tabs) => { if (m.action === 'viewport') tabs.get(1).active = false; } });
  assert.match((await s.exec('screenshot', {})).content, /changed during/);
});

test('input and URL validation', async () => {
  assert.equal(validate('click', { ref: 'e1' }), null);
  assert.ok(validate('click', { x: 1 }));
  assert.ok(validate('type', { ref: 'e1' }));
  assert.ok(validate('key', { key: 5 }));
  assert.ok(validate('toString', {}));
  assert.ok(validate('wait', { constructor: 1 }));
  const s = setup();
  for (const url of ['javascript:alert(1)', 'file:///c:/x', 'about:config', 'data:text/html,x']) assert.equal((await s.exec('navigate', { url })).error, true, url);
  assert.equal(s.asked.length, 0);
  await s.exec('navigate', { url: 'localhost:3000/x' });
  assert.equal(s.tabs.get(1).url, 'https://localhost:3000/x');
  assert.equal(siteOf('https://A.test:8080/q'), 'a.test:8080');
});
