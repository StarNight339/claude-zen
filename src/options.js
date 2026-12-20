import { loadSites, saveSite, siteOf } from './permissions.js';
import { DEFAULTS, getSettings } from './settings.js';

const $ = (id) => document.getElementById(id);
const TEXT = ['backend', 'apiKey', 'model', 'effort', 'instructions'];
const CHECKS = ['requireApproval', 'saveHistory'];

function siteRow([site, rule]) {
  const tr = document.createElement('tr');
  const select = document.createElement('select');
  for (const [v, label] of [['allow', 'Always allow'], ['deny', 'Block'], ['', 'Ask (remove)']]) select.add(new Option(label, v, false, v === rule));
  select.setAttribute('aria-label', `Rule for ${site}`);
  select.onchange = async () => { await saveSite(site, select.value); renderSites(); };
  for (const c of [site, select]) { const td = tr.insertCell(); td.append(c); }
  return tr;
}
async function renderSites() {
  const sites = Object.entries(await loadSites()).sort();
  $('sites').replaceChildren(...sites.map(siteRow));
  $('nosites').hidden = sites.length > 0;
}

$('addsite').onsubmit = async (e) => {
  e.preventDefault();
  const raw = $('site').value.trim();
  const site = siteOf(/^https?:\/\//i.test(raw) ? raw : 'https://' + raw);
  if (!site) return;
  await saveSite(site, $('rule').value);
  $('site').value = '';
  renderSites();
};

$('save').onclick = async () => {
  const out = { maxSteps: Math.min(200, Math.max(1, parseInt($('maxSteps').value, 10) || DEFAULTS.maxSteps)) };
  for (const k of TEXT) out[k] = $(k).value.trim();
  for (const k of CHECKS) out[k] = $(k).checked;
  out.model ||= DEFAULTS.model;
  await browser.storage.local.set(out);
  $('msg').textContent = 'Saved ✓';
  setTimeout(() => { $('msg').textContent = ''; }, 1500);
};

const s = getSettings().then((v) => {
  for (const k of [...TEXT, 'maxSteps']) $(k).value = v[k];
  for (const k of CHECKS) $(k).checked = v[k];
});
Promise.all([s, renderSites()]);
browser.storage.onChanged.addListener((c) => { if (c.sites) renderSites(); });
