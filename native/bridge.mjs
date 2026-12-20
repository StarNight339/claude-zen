// Started by Claude Code as its only MCP server. Passes bytes between Claude Code and host.mjs.
import net from 'node:net';
const s = net.connect(process.env.CLAUDE_ZEN_PIPE, () => {
  s.write(process.env.CLAUDE_ZEN_TOKEN + '\n');
  process.stdin.pipe(s);
  s.pipe(process.stdout);
});
s.on('error', () => process.exit(1));
s.on('close', () => process.exit(0));
