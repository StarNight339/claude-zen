import Anthropic from '@anthropic-ai/sdk';
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { newConversation, prepare, runTask, userMessage } from '../src/agent.js';

let server, client, replies, bodies, headers;
const settings = { model: 'claude-sonnet-5-5', maxSteps: 10, effort: 'medium' };
const tab = { id: 1, url: 'https://a.test/' };
const use = (id, name = 'wait', input = {}) => ({ type: 'tool_use', id, name, input });
const say = (text) => ({ type: 'text', text });

function sse(res, { content, stop }) {
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  ev('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 1 } } });
  content.forEach((b, index) => {
    const start = { text: { type: 'text', text: '' }, tool_use: { ...b, input: {} }, thinking: { type: 'thinking', thinking: '', signature: '' } }[b.type];
    ev('content_block_start', { index, content_block: start });
    const deltas = { text: [{ type: 'text_delta', text: b.text }], tool_use: [{ type: 'input_json_delta', partial_json: JSON.stringify(b.input) }], thinking: [{ type: 'thinking_delta', thinking: b.thinking }, { type: 'signature_delta', signature: b.signature }] }[b.type];
    for (const delta of deltas) ev('content_block_delta', { index, delta });
    ev('content_block_stop', { index });
  });
  ev('message_delta', { delta: { stop_reason: stop }, usage: { output_tokens: 7 } });
  ev('message_stop', {});
  res.end();
}

before(async () => {
  server = http.createServer((req, res) => {
    let s = '';
    req.on('data', (d) => { s += d; }).on('end', () => {
      bodies.push(JSON.parse(s));
      headers.push(req.headers);
      const r = replies.shift();
      if (r) sse(res, r); // otherwise hang, for abort tests
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  client = new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${server.address().port}`, maxRetries: 0 });
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { replies = []; bodies = []; headers = []; });

async function go(convo, { exec = async () => ({ content: 'ok' }), abort = new AbortController(), text = 'hi', on = {} } = {}) {
  const notes = [];
  convo.messages.push(userMessage(text, tab));
  await runTask({ client, settings, convo, exec, signal: abort.signal, on: { notice: (n) => notes.push(n), ...on } });
  return notes;
}
const assertPaired = (messages) => messages.forEach((m, i) => {
  if (m.role !== 'assistant') return;
  const ids = m.content.filter((b) => b.type === 'tool_use').map((b) => b.id);
  if (ids.length) assert.deepEqual(messages[i + 1].content.map((b) => b.tool_use_id), ids);
});

test('tool loop sends an append-only history and round-trips blocks exactly', async () => {
  const thinking = { type: 'thinking', thinking: 'Opening it', signature: 'sig' };
  replies = [{ content: [thinking, use('t1')], stop: 'tool_use' }, { content: [use('t2'), use('t3')], stop: 'tool_use' }, { content: [say('done')], stop: 'end_turn' }];
  const c = newConversation(settings);
  await go(c);
  replies = [{ content: [say('again')], stop: 'end_turn' }];
  await go(c);
  assert.equal(bodies.length, 4);
  for (let i = 1; i < bodies.length; i++) {
    assert.deepEqual(bodies[i].messages.slice(0, bodies[i - 1].messages.length), bodies[i - 1].messages);
    assert.deepEqual(bodies[i].system, bodies[0].system);
    assert.deepEqual(bodies[i].tools, bodies[0].tools);
  }
  assert.deepEqual(bodies[1].messages[1].content, [thinking, use('t1')]);
  assertPaired(c.messages);
  assert.deepEqual(c.usage, { input: 40, cacheRead: 20, output: 28 });
  assert.match(headers[0]['anthropic-beta'], /context-management-2025-06-27/);
  assert.equal(bodies[0].betas, undefined);
  structuredClone(c);
});

test('a cut-off reply never runs its tool and leaves a valid history', async () => {
  replies = [{ content: [use('t1', 'click', { ref: 'e1' })], stop: 'max_tokens' }];
  const c = newConversation(settings);
  const notes = await go(c, { exec: () => assert.fail('tool ran') });
  assert.match(notes[0], /cut off/);
  assertPaired(c.messages);
});

test('a refusal is reported and its content is not kept or run', async () => {
  replies = [{ content: [use('t1')], stop: 'refusal' }];
  const c = newConversation(settings);
  const notes = await go(c, { exec: () => assert.fail('tool ran') });
  assert.match(notes[0], /declined/);
  assert.equal(c.messages.length, 1);
});

test('stopping mid-task only touches its own conversation and stays valid', async () => {
  replies = [{ content: [use('t1'), use('t2')], stop: 'tool_use' }];
  const abort = new AbortController();
  const old = newConversation(settings), fresh = newConversation(settings);
  const ran = [];
  await go(old, { abort, exec: async (n) => { ran.push(n); abort.abort(); return { content: 'x' }; } });
  assert.equal(ran.length, 1);
  assertPaired(old.messages);
  assert.equal(fresh.messages.length, 0);
});

test('stopping while waiting for the API ends quietly', async () => {
  const abort = new AbortController();
  const c = newConversation(settings);
  setTimeout(() => abort.abort(), 80);
  assert.deepEqual(await go(c, { abort }), ['Stopped.']);
  assert.equal(c.messages.length, 1);
});

test('prepare repairs an interrupted chat and drops thinking after a tool change', () => {
  const c = newConversation(settings);
  const thinking = { type: 'thinking', thinking: '', signature: 's' };
  c.messages = [userMessage('a', tab), { role: 'assistant', content: [thinking, use('t1')] }];
  prepare(c);
  assertPaired(c.messages);
  assert.equal(c.messages[1].content.length, 2, 'thinking kept when tools are unchanged');
  c.tools = [];
  prepare(c);
  assert.deepEqual(c.messages[1].content, [use('t1')]);
});
