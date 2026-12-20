// Native messaging host: runs one `claude -p` per task, using whatever login Claude Code already has.
// It never reads credentials. Claude Code gets no built-in tools, only the browser tools, and every
// browser call goes back to the extension, which applies the user's site rules and approvals.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MCP = 'browser';

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([head, body]));
}

function lines(stream, onLine) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) if (buf.slice(0, i).trim()) onLine(buf.slice(0, i).trim());
  });
}

export function cliArgs({ model, effort, system, tools }, mcpConfig) {
  if (!/^[a-z0-9][\w.-]*$/i.test(model)) throw new Error('Invalid model name.');
  if (effort && !/^(low|medium|high|xhigh|max)$/.test(effort)) throw new Error('Invalid effort.');
  return [
    '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--no-session-persistence', '--model', model, ...(effort ? ['--effort', effort] : []),
    `--system-prompt=${system}`,
    '--tools=', '--restricted', '--setting-sources=', '--disable-slash-commands', '--no-chrome',
    '--strict-mcp-config', `--mcp-config=${mcpConfig}`,
    '--permission-mode', 'dontAsk', `--allowedTools=${tools.map((t) => `mcp__${MCP}__${t.name}`).join(',')}`,
  ];
}

// Drop API keys and the variables of any surrounding Claude Code session, so the saved login is used.
export function cleanEnv(env) {
  const out = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(ANTHROPIC|CLAUDE)/i.test(k) || /^CLAUDE_CONFIG_DIR$/i.test(k)));
  return { ...out, MCP_TOOL_TIMEOUT: '3600000', MAX_MCP_OUTPUT_TOKENS: '60000' };
}

const toMcp = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }]
  : content.map((b) => (b.type === 'image' ? { type: 'image', data: b.source.data, mimeType: b.source.media_type } : b)));

function main() {
  const { claude } = JSON.parse(readFileSync(path.join(here, 'config.json'), 'utf8'));
  const id = randomBytes(12).toString('hex');
  const token = randomBytes(24).toString('hex');
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\claude-zen-${id}` : path.join(tmpdir(), `claude-zen-${id}.sock`);
  const pending = new Map();
  let child, task, finished = false;

  const quit = () => {
    child?.kill();
    if (process.platform !== 'win32') rmSync(pipe, { force: true });
    process.exit(0);
  };
  const fail = (message) => { if (!finished) { finished = true; send({ type: 'error', message }); } };

  const server = net.createServer((sock) => {
    let authed = false;
    const reply = (msgId, result) => sock.write(JSON.stringify({ jsonrpc: '2.0', id: msgId, result }) + '\n');
    sock.on('error', () => {});
    lines(sock, (line) => {
      if (!authed) { authed = line === token; if (!authed) sock.destroy(); return; }
      const m = JSON.parse(line);
      if (m.id === undefined || !m.method) return;
      if (m.method === 'initialize') reply(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'claude-zen', version: '1' } });
      else if (m.method === 'ping') reply(m.id, {});
      else if (m.method === 'tools/list') reply(m.id, { tools: task.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })) });
      else if (m.method === 'tools/call') {
        const call = randomBytes(8).toString('hex');
        pending.set(call, (r) => reply(m.id, { content: toMcp(r.content), isError: !!r.error }));
        send({ type: 'tool', id: call, name: m.params.name, input: m.params.arguments ?? {} });
      } else sock.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } }) + '\n');
    });
  });

  function start(msg) {
    task = msg;
    server.on('error', (e) => fail(e.message));
    server.listen(pipe, () => {
      try {
        const cwd = path.join(here, 'empty'); // nothing to read, no project files
        mkdirSync(cwd, { recursive: true });
        const mcpConfig = JSON.stringify({ mcpServers: { [MCP]: { command: process.execPath, args: [path.join(here, 'bridge.mjs')], env: { CLAUDE_ZEN_PIPE: pipe, CLAUDE_ZEN_TOKEN: token } } } });
        child = spawn(claude, cliArgs(msg, mcpConfig), { cwd, env: cleanEnv(process.env), windowsHide: true });
      } catch (e) { return fail(e.message); }
      let stderr = '';
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
      child.on('error', (e) => fail(`Could not start Claude Code: ${e.message}`));
      child.on('close', (code) => fail(stderr.trim() || `Claude Code exited (${code}).`));
      child.stdin.on('error', () => {});
      child.stdin.end(msg.prompt);
      lines(child.stdout, (line) => {
        let e;
        try { e = JSON.parse(line); } catch { return; }
        if (e.type === 'system' && e.subtype === 'init') {
          // Fail closed if a future version hands it anything beyond the browser tools.
          const extra = (e.tools || []).filter((t) => !t.startsWith(`mcp__${MCP}__`));
          if (extra.length) { fail(`Claude Code offered unexpected tools (${extra.slice(0, 5).join(', ')}), so the task was not run.`); child.kill(); }
        } else if (e.type === 'stream_event' && e.event.type === 'content_block_delta' && e.event.delta.type === 'text_delta') {
          send({ type: 'text', delta: e.event.delta.text });
        } else if (e.type === 'assistant') {
          const text = e.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
          if (text) send({ type: 'message', text });
        } else if (e.type === 'result' && !finished) {
          finished = true;
          send({ type: 'result', error: !!e.is_error, text: String(e.result ?? e.errors?.join('\n') ?? e.subtype ?? ''), usage: e.usage });
        }
      });
    });
  }

  let buf = Buffer.alloc(0);
  process.stdin.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32LE(0)) {
      const n = buf.readUInt32LE(0);
      const msg = JSON.parse(buf.subarray(4, 4 + n).toString());
      buf = buf.subarray(4 + n);
      if (msg.type === 'start' && !task) start(msg);
      else if (msg.type === 'tool_result') { pending.get(msg.id)?.(msg); pending.delete(msg.id); }
    }
  });
  process.stdin.on('end', quit); // the extension disconnected: stop, or the task is done
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
