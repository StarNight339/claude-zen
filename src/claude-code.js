// Runs a task through Claude Code on this computer (see native/host.mjs) instead of the API.
//
// Each message is a fresh Claude Code run that is given the chat so far as text. Nothing is left in
// Claude Code's own history, so deleting a chat here really deletes it.
import { TOOLS } from './tools.js';

const MAX_TRANSCRIPT = 40000;

export function buildPrompt(convo) {
  const last = convo.messages.at(-1);
  const earlier = convo.messages.slice(0, -1).map((m) => {
    const text = m.role === 'user' ? m.content.at(-1).text
      : m.content.map((b) => (b.type === 'text' ? b.text : `[used ${b.name}]`)).join('\n');
    return JSON.stringify({ [m.role]: text });
  }).join('\n').slice(-MAX_TRANSCRIPT);
  const [context, request] = last.content.map((b) => b.text);
  return `${earlier ? `Earlier in this chat, one JSON object per message (refs and page contents from then are out of date):\n${earlier}\n\n` : ''}${context}\n\nThe user's message:\n${request}`;
}

export function runCodeTask({ connect, settings, convo, exec, signal, on }) {
  return new Promise((resolve, reject) => {
    const reply = { role: 'assistant', content: [] };
    const port = connect();
    let turn = null, queue = Promise.resolve(), steps = 0, over = false;

    const finish = async (err, notice) => {
      if (over) return;
      over = true;
      signal.removeEventListener('abort', onAbort);
      turn?.end(null);
      port.disconnect();
      if (reply.content.length) convo.messages.push(reply);
      convo.updatedAt = Date.now();
      await on.save?.(convo);
      if (notice) on.notice?.(notice);
      if (err) reject(err); else resolve();
    };
    const onAbort = () => finish(null, 'Stopped.');
    signal.addEventListener('abort', onAbort);

    port.onDisconnect.addListener((p) => finish(new Error(
      `The Claude Code bridge is not available${p?.error?.message ? ` (${p.error.message})` : ''}. Run “npm run install-host” in the claude-zen folder, then try again.`)));

    port.onMessage.addListener((m) => {
      if (over) return;
      if (m.type === 'text') (turn ??= on.turn?.())?.text(m.delta);
      else if (m.type === 'message') {
        const block = { type: 'text', text: m.text };
        (turn ?? on.turn?.())?.end([block]);
        turn = null;
        reply.content.push(block);
      } else if (m.type === 'tool') {
        // One at a time: approvals and the page itself cannot handle overlapping actions.
        queue = queue.then(async () => {
          if (over) return;
          if (++steps > settings.maxSteps) return finish(null, `Stopped after ${settings.maxSteps} steps. Send a message to continue.`);
          reply.content.push({ type: 'tool_use', id: m.id, name: m.name, input: m.input });
          on.tool?.(m);
          on.status?.(`Running ${m.name}…`);
          const out = await exec(m.name, m.input);
          if (over) return;
          on.status?.('Thinking…');
          port.postMessage({ type: 'tool_result', id: m.id, content: out.content, error: !!out.error });
        }).catch(finish);
      } else if (m.type === 'result') {
        const u = m.usage || {};
        convo.usage.input += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        convo.usage.cacheRead += u.cache_read_input_tokens || 0;
        convo.usage.output += u.output_tokens || 0;
        on.usage?.(convo.usage);
        finish(m.error ? new Error(`Claude Code: ${m.text || 'the task failed.'}`) : null);
      } else if (m.type === 'error') finish(new Error(m.message));
    });

    if (signal.aborted) return onAbort();
    on.status?.('Thinking…');
    port.postMessage({ type: 'start', model: settings.model, effort: settings.effort, system: convo.system, tools: TOOLS, prompt: buildPrompt(convo) });
  });
}
