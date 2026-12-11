import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { API_METHODS, type ScrubberApi } from '@ss98/core';
import { CONTROL_PORT_NAME, RpcClient, createProxy, hostAgent } from '@ss98/browser-bridge';
import { createRedditAgent } from '@ss98/platform-reddit/agent';
import { FakeReddit } from '../../../packages/platform-reddit/tests/fake-reddit.ts';
import { createFakeBrowser } from './fake-browser.ts';

const APP = join(import.meta.dirname, '..');

describe('manifest policy', () => {
  const m = JSON.parse(readFileSync(join(APP, 'manifest.json'), 'utf8'));
  it('requests only the minimum permissions', () => {
    expect(m.manifest_version).toBe(3);
    expect([...m.permissions].sort()).toEqual(['scripting', 'storage']);
    expect([...m.host_permissions].sort()).toEqual(['https://bsky.app/*', 'https://myactivity.google.com/*', 'https://old.reddit.com/*', 'https://www.reddit.com/*', 'https://x.com/*']);
    expect(m.content_scripts).toBeUndefined();
    expect(m.web_accessible_resources).toBeUndefined();
  });
  it('declares no data collection and a strict CSP', () => {
    expect(m.browser_specific_settings.gecko.data_collection_permissions).toEqual({ required: ['none'] });
    expect(m.content_security_policy.extension_pages).toMatch(/script-src 'self';/);
    expect(m.content_security_policy.extension_pages).not.toMatch(/unsafe|http:|https:/);
    expect(m.background.scripts).toEqual(['background.js']);
  });
});

async function boot(opts: { granted?: string[]; signedOutRedirect?: boolean } = {}) {
  vi.resetModules();
  const reddit = new FakeReddit().seed(25);
  reddit.rateRemaining = 10_000;
  const fb = createFakeBrowser({
    granted: opts.granted ?? ['https://old.reddit.com/*', 'https://www.reddit.com/*', 'https://myactivity.google.com/*', 'https://x.com/*', 'https://bsky.app/*'],
    visibleHosts: ['old.reddit.com', 'www.reddit.com', 'myactivity.google.com'],
    resolveUrl: (u) => (opts.signedOutRedirect && u.includes('youtube.com') ? 'https://accounts.google.com/ServiceLogin' : u),
    inject: (file, tab, connect) => {
      if (file === 'content/reddit-agent.js') {
        const port = connect('ss98-agent:reddit');
        hostAgent(port, createRedditAgent({ fetch: reddit.fetch, origin: new URL(tab.url).origin }) as never, { platform: 'reddit', url: tab.url, heartbeatMs: 60_000 });
      }
    },
  });
  (globalThis as Record<string, unknown>).browser = fb.browser;
  await import('../src/background/index.ts');
  const port = fb.connectPage(CONTROL_PORT_NAME);
  const client = new RpcClient(port);
  const ready = new Promise<void>((r) => client.onEvent((e) => (e as { type: string }).type === 'ready' && r()));
  await ready;
  const api = createProxy<ScrubberApi>(client, API_METHODS, { timeoutMs: 20_000 });
  return { fb, api, reddit, client };
}

describe('Firefox background integration (simulated browser API)', () => {
  it('serves the control API to extension pages and rejects foreign connections', async () => {
    const { fb, api } = await boot();
    const o = await api.overview();
    expect(o.platforms.map((p) => p.descriptor.id)).toEqual(['youtube', 'reddit', 'x', 'bluesky']);
    const foreign = fb.connectForeign(CONTROL_PORT_NAME);
    const disconnected = new Promise<boolean>((r) => foreign.onDisconnect.addListener(() => r(true)));
    expect(await disconnected).toBe(true);
  });

  it('opens a Reddit worker tab, injects the agent on demand, scans and deletes with verification', async () => {
    const { fb, api, reddit } = await boot();
    const auth = await api.checkAuth('reddit');
    expect(auth).toMatchObject({ state: 'signed_in', account: { id: 't2_abc123', displayName: 'u/fixture_user' } });
    expect([...fb.tabs.values()].map((t) => t.url)).toEqual(['https://old.reddit.com/prefs/']);
    await api.startScan('reddit', 'full');
    for (let i = 0; i < 1500 && (await api.overview()).platforms[1]!.scan.state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    const listing = await api.listItems('reddit');
    expect(listing.items).toHaveLength(25);
    const ids = listing.items.slice(0, 2).map((v) => v.item.id);
    const res = await api.createJob({ platform: 'reddit', operation: 'delete', itemIds: ids, expectedAccountId: 't2_abc123', replacement: null, confirmation: { acknowledged: true } });
    for (let i = 0; i < 1000; i++) {
      const j = (await api.listJobs()).find((x) => x.id === res.job.id)!;
      if (j.state === 'completed') break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const job = (await api.listJobs()).find((x) => x.id === res.job.id)!;
    expect(job.state).toBe('completed');
    expect(job.totals.completed).toBe(2);
    expect(reddit.comments.filter((c) => c.deleted)).toHaveLength(2);
    // Only one worker tab was ever opened and reused.
    expect(fb.tabs.size).toBe(1);
  }, 30_000);

  it('reports missing site permission without opening tabs', async () => {
    const { fb, api } = await boot({ granted: [] });
    const auth = await api.checkAuth('reddit');
    expect(auth.state).toBe('unknown');
    expect(auth.detail).toMatch(/site access/);
    expect(fb.tabs.size).toBe(0);
  });

  it('treats a redirect off the YouTube comment history as signed out', async () => {
    const { api } = await boot({ signedOutRedirect: true });
    const auth = await api.checkAuth('youtube');
    expect(auth.state).toBe('signed_out');
  }, 30_000);
});
