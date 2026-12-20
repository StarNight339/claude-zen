// Registers the native host for the current Windows user. `--uninstall` removes it again.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('The installer supports Windows only.');
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(process.env.LOCALAPPDATA, 'claude-zen');
const KEY = 'HKCU\\Software\\Mozilla\\NativeMessagingHosts\\claude_zen';

if (process.argv.includes('--uninstall')) {
  try { execFileSync('reg', ['delete', KEY, '/f'], { stdio: 'ignore' }); } catch { /* was not registered */ }
  for (const f of ['host.mjs', 'bridge.mjs', 'host.cmd', 'config.json', 'claude_zen.json', 'empty']) rmSync(path.join(dir, f), { recursive: true, force: true });
  console.log('Removed.');
} else {
  const found = execFileSync('where', ['claude'], { encoding: 'utf8' }).split(/\r?\n/).find((p) => /\.exe$/i.test(p));
  if (!found || !existsSync(found)) throw new Error('claude.exe was not found. Install Claude Code and run `claude` once to sign in.');
  mkdirSync(dir, { recursive: true });
  for (const f of ['host.mjs', 'bridge.mjs']) copyFileSync(path.join(here, f), path.join(dir, f));
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ claude: found }));
  writeFileSync(path.join(dir, 'host.cmd'), `@echo off\r\nchcp 65001 >nul\r\n"${process.execPath}" "%~dp0host.mjs"\r\n`);
  const id = JSON.parse(readFileSync(path.join(here, '../manifest.json'), 'utf8')).browser_specific_settings.gecko.id;
  const manifest = path.join(dir, 'claude_zen.json');
  writeFileSync(manifest, JSON.stringify({ name: 'claude_zen', description: 'Claude for Zen: Claude Code bridge', path: path.join(dir, 'host.cmd'), type: 'stdio', allowed_extensions: [id] }, null, 2));
  execFileSync('reg', ['add', KEY, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f'], { stdio: 'ignore' });
  console.log(`Installed in ${dir}\nUsing ${found}`);
}
