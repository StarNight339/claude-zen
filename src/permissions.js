// Site permissions: 'allow' | 'deny' | undefined (ask). One key per host; subdomains are separate sites.

export function siteOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.host : u.protocol;
  } catch {
    return '';
  }
}

// about:blank / srcdoc frames belong to whichever site embedded them.
export function frameSite(frames, frameId) {
  let f = frames.find((x) => x.frameId === frameId);
  while (f && f.parentFrameId >= 0 && /^about:/.test(f.url)) f = frames.find((x) => x.frameId === f.parentFrameId);
  return f ? siteOf(f.url) : '';
}

export class Permissions {
  // sites: saved rules. readable: tab ids this task may read without asking.
  constructor({ sites = {}, requireApproval = true, startTab, ask, save = async () => {} }) {
    this.sites = sites;
    this.requireApproval = requireApproval;
    this.ask = ask;
    this.save = save;
    this.taskSites = new Set();
    this.readable = new Set(startTab == null ? [] : [startTab]);
  }

  rule(site) {
    return Object.hasOwn(this.sites, site) ? this.sites[site] : undefined;
  }

  denied(site) {
    return this.rule(site) === 'deny';
  }

  assertNotDenied(site) {
    if (this.denied(site)) throw new Error(`The user has blocked ${site}. Do not try to reach it another way.`);
  }

  async read({ site, tabId, title = '' }) {
    this.assertNotDenied(site);
    if (this.readable.has(tabId) || this.rule(site) === 'allow') return;
    const a = await this.ask({ site, summary: `Read another tab: ${title}`, choices: ['once', 'deny'] });
    if (a === 'deny') throw new Error('The user did not allow reading that tab.');
    this.assertNotDenied(site);
    this.readable.add(tabId);
  }

  needsAsk(site) {
    return this.requireApproval && this.rule(site) !== 'allow' && !this.taskSites.has(site);
  }

  async act({ site, summary }) {
    this.assertNotDenied(site);
    if (!this.needsAsk(site)) return;
    const a = await this.ask({ site, summary, choices: ['once', 'task', 'always', 'deny'] });
    if (a === 'task') this.taskSites.add(site);
    else if (a === 'always') {
      this.sites[site] = 'allow';
      await this.save(site, 'allow');
    } else if (a !== 'once') throw new Error('The user denied this action.');
    this.assertNotDenied(site);
  }
}

export const loadSites = async () => (await browser.storage.local.get('sites')).sites || {};
export async function saveSite(site, rule) {
  const sites = await loadSites();
  if (rule) sites[site] = rule;
  else delete sites[site];
  await browser.storage.local.set({ sites });
}
