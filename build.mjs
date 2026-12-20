import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
// Not minified, so the signed package stays readable for reviewers.
await build({
  entryPoints: { sidebar: 'src/ui.js', options: 'src/options.js' },
  bundle: true, format: 'iife', target: 'firefox140', outdir: 'dist', legalComments: 'inline', charset: 'utf8',
});
for (const f of ['background.js', 'content.js', 'sidebar.html', 'sidebar.css', 'options.html', 'icons', 'LICENSE']) {
  await cp(f, `dist/${f}`, { recursive: true });
}
const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
manifest.version = JSON.parse(await readFile('package.json', 'utf8')).version; // single source of truth
await writeFile('dist/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
