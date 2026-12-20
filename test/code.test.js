import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanEnv, cliArgs } from '../native/host.mjs';
import { newConversation, userMessage } from '../src/agent.js';
import { buildPrompt, runCodeTask } from '../src/claude-code.js';

const settings = { backend: 'code', model: 'claude-sonnet-5-5', effort: '', maxSteps: 3 };
const tab = { id: 1, url: 'https://a.test/' };
function fakePort() {
  const on = { msg: null, dis: null }, sent = [];
  return { sent, on, closed: false, postMessage(m) { sent.push(m); }, disconnect() { this.closed = true; }, onMessage: { addListener: (f) => { on.msg = f; } }, onDisconnect: { addListener: (f) => { on.dis = f; } } };
}
function begin({ exec = async () => ({ content: 'ok' }) } = {}) {
  const port = fakePort(), convo = newConversation(settings), abort = new AbortController(), notes = [];
  convo.messages.push(userMessage('hi', tab));
  const done = runCodeTask({ connect: () => port, settings, convo, exec, signal: abort.signal, on: { notice: (n) => notes.push(n) } });
  return { port, convo, abort, notes, done };
}
const tick = () => new Promise((r) => setTimeout(r, 5));

test('Claude Code is started with browser tools only and without API keys', () => {
  const a = cliArgs({ model: 'claude-sonnet-5-5', effort: 'low', system: '--evil', tools: [{ name: 'click' }] }, '{}');
  for (const f of ['--tools=', '--restricted', '--setting-sources=', '--strict-mcp-config', '--no-session-persistence', '--allowedTools=mcp__browser__click', '--system-prompt=--evil']) assert.ok(a.includes(f), f);
  assert.throws(() => cliArgs({ model: '--dangerously-skip-permissions', system: '', tools: [] }, '{}'));
  const env = cleanEnv({ PATH: 'x', ANTHROPIC_API_KEY: 'k', CLAUDECODE: '1' });
  assert.deepEqual([env.PATH, env.ANTHROPIC_API_KEY, env.CLAUDECODE], ['x', undefined, undefined]);
});

test('tool calls run one at a time and the reply is stored', async () => {
  let now = 0, most = 0;
  const t = begin({ exec: async () => { most = Math.max(most, ++now); await tick(); now--; return { content: 'ok' }; } });
  t.port.on.msg({ type: 'tool', id: 'a', name: 'wait', input: {} });
  t.port.on.msg({ type: 'tool', id: 'b', name: 'wait', input: {} });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(most, 1);
  assert.deepEqual(t.port.sent.slice(1).map((m) => m.id), ['a', 'b']);
  t.port.on.msg({ type: 'message', text: 'done' });
  t.port.on.msg({ type: 'result', error: false, usage: { input_tokens: 3, output_tokens: 2 } });
  await t.done;
  assert.equal(t.convo.messages.at(-1).content.at(-1).text, 'done');
  t.convo.messages.push(userMessage('next', tab));
  assert.match(buildPrompt(t.convo), /\{"user":"hi"\}\n\{"assistant":"\[used wait\].*done"\}[\s\S]*The user's message:\nnext$/);
});

test('stop, the step limit and a missing bridge all end the task', async () => {
  const s = begin();
  s.abort.abort();
  await s.done;
  assert.ok(s.port.closed);
  assert.deepEqual(s.notes, ['Stopped.']);

  const l = begin();
  for (let i = 0; i < 4; i++) l.port.on.msg({ type: 'tool', id: String(i), name: 'wait', input: {} });
  await l.done;
  assert.match(l.notes[0], /3 steps/);

  const m = begin();
  m.port.on.dis({ error: { message: 'No such native application' } });
  await assert.rejects(m.done, /install-host/);
});
