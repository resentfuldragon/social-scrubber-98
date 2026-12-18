// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { InProcessPageSession } from '@ss98/browser-bridge/testing';
import { DB_SCHEMA, PlatformRegistry, ScrubberService } from '@ss98/core';
import { MemoryDatabase, MemoryKeyValueStore } from '@ss98/storage';
import { UnlockedEntitlements } from '@ss98/entitlements';
import { createYouTubeAgent } from '../src/agent/index.ts';
import { YouTubeAdapter, normalizeActivityUrl, parseDateLabel, parseTimeLabel } from '../src/index.ts';
import { FakeMyActivity } from './fake-my-activity.ts';

function setup(page: FakeMyActivity, opts: { signedOutRedirect?: boolean } = {}) {
  const session = new InProcessPageSession('youtube', (url) => {
    if (opts.signedOutRedirect) return { agent: null, url: null, accessible: false };
    page.url = url.startsWith('https://myactivity.google.com') ? url : page.url;
    page.load();
    return { agent: createYouTubeAgent(page.env()) as never, url: page.url, accessible: true };
  });
  return { session, adapter: new YouTubeAdapter(session) };
}

const me = { platform: 'youtube', id: 'fixture.person@gmail.com', displayName: 'Fixture Person (fixture.person@gmail.com)' };

async function scanAll(adapter: YouTubeAdapter) {
  const all = [];
  let cursor: string | null = null;
  let warning: string | null = null;
  for (let i = 0; i < 100; i++) {
    const p = await adapter.scan(cursor);
    all.push(...p.items);
    warning = p.warning ?? warning;
    if (p.done) break;
    cursor = p.cursor;
  }
  return { all, warning };
}

describe('YouTube date parsing', () => {
  const now = new Date(2026, 10, 27, 15, 0);
  it('parses My Activity date headings and times', () => {
    expect(parseDateLabel('Today', now)).toEqual({ y: 2026, m: 10, d: 27 });
    expect(parseDateLabel('Yesterday', now)).toEqual({ y: 2026, m: 10, d: 26 });
    expect(parseDateLabel('Nov 3', now)).toEqual({ y: 2026, m: 10, d: 3 });
    expect(parseDateLabel('Dec 24', now)).toEqual({ y: 2025, m: 11, d: 24 });
    expect(parseDateLabel('March 5, 2021', now)).toEqual({ y: 2021, m: 2, d: 5 });
    expect(parseDateLabel('Your YouTube comments', now)).toBeNull();
    expect(parseDateLabel('Feb 30, 2023', now)).toBeNull();
    expect(parseTimeLabel('10:15 AM • Details')).toEqual({ h: 10, min: 15 });
    expect(parseTimeLabel('12:05 AM')).toEqual({ h: 0, min: 5 });
    expect(parseTimeLabel('9:41 PM')).toEqual({ h: 21, min: 41 });
    expect(parseTimeLabel('21:41')).toEqual({ h: 21, min: 41 });
  });

  it('normalises the activity URL to English while keeping account paths', () => {
    expect(normalizeActivityUrl('https://myactivity.google.com/u/1/b/123/page?page=youtube_comments&hl=de')).toBe(
      'https://myactivity.google.com/u/1/b/123/page?page=youtube_comments&hl=en',
    );
    expect(normalizeActivityUrl('https://evil.example/page')).toContain('myactivity.google.com');
  });
});

describe('YouTube adapter (simulated My Activity page)', () => {
  it('identifies the signed-in Google account', async () => {
    const page = new FakeMyActivity().seed(3);
    const { adapter } = setup(page);
    expect(await adapter.checkAuth()).toMatchObject({ state: 'signed_in', account: me });
  });

  it('reports signed-out when Google redirects away from the history page', async () => {
    const { adapter } = setup(new FakeMyActivity(), { signedOutRedirect: true });
    expect((await adapter.checkAuth()).state).toBe('signed_out');
  });

  it('scans through infinite scrolling and parses comment metadata', async () => {
    const page = new FakeMyActivity().seed(75);
    const { adapter } = setup(page);
    await adapter.prepare();
    const { all, warning } = await scanAll(adapter);
    expect(warning).toBeNull();
    expect(all).toHaveLength(75);
    expect(new Set(all.map((i) => i.nativeId)).size).toBe(75);
    const c0 = all.find((i) => i.text?.startsWith('[fixture] youtube comment 0\n'))!;
    expect(c0.text).toBe('[fixture] youtube comment 0\nwith a second line');
    expect(c0.nativeId).toBe('Ugx0AaBb.reply0');
    expect(c0.contentType).toBe('reply');
    expect(c0.meta.videoTitle).toBe('Fixture video 0');
    expect(c0.permalink).toBe('https://www.youtube.com/watch?v=vid0&lc=Ugx0AaBb.reply0');
    expect(c0.meta.channel).toBeNull();
    const c1 = all.find((i) => i.text === '[fixture] youtube comment 1')!;
    expect(c1.contentType).toBe('comment');
    expect(new Date(c1.createdAt!).getHours()).toBe(page.comments[1]!.at.getHours());
    expect(new Date(c1.createdAt!).getMinutes()).toBe(page.comments[1]!.at.getMinutes());
    const noId = all.find((i) => i.text === '[fixture] youtube comment 3')!;
    expect(noId.nativeId).toMatch(/^fp:/);
  });

  it('deletes a comment deep in the history, handling the confirmation dialog, and verifies after reload', async () => {
    const page = new FakeMyActivity().seed(60);
    const { adapter, session } = setup(page);
    await adapter.prepare();
    const { all } = await scanAll(adapter);
    const target = all.find((i) => i.text === '[fixture] youtube comment 55')!;
    const ref = { itemId: 'yt:1', nativeId: target.nativeId, accountId: me.id, contentType: target.contentType, permalink: null, createdAt: target.createdAt, locator: target.locator };
    await session.reload();
    const out = await adapter.deleteItem(ref, me);
    expect(out.acknowledged).toBe(true);
    expect(page.comments[55]!.deleted).toBe(true);
    expect(page.comments.filter((c) => c.deleted)).toHaveLength(1);
    const v = await adapter.verifyMany([ref], { kind: 'deleted' });
    expect(v.get('yt:1')).toMatchObject({ verified: true, observed: 'deleted' });
    expect(session.log.filter((l) => l === 'reload').length).toBe(2);
  });

  it('detects deletions that Google did not persist', async () => {
    const page = new FakeMyActivity().seed(10);
    page.dropDeletes = () => true;
    const { adapter } = setup(page);
    await adapter.prepare();
    const { all } = await scanAll(adapter);
    const ref = { itemId: 'yt:2', nativeId: all[0]!.nativeId, accountId: me.id, contentType: all[0]!.contentType, permalink: null, createdAt: all[0]!.createdAt, locator: all[0]!.locator };
    await adapter.deleteItem(ref, me);
    const v = await adapter.verifyMany([ref], { kind: 'deleted' });
    expect(v.get('yt:2')).toMatchObject({ verified: false, observed: 'present' });
  });

  it('refuses to click when a different Google account is shown', async () => {
    const page = new FakeMyActivity().seed(3);
    const { adapter } = setup(page);
    await adapter.prepare();
    const { all } = await scanAll(adapter);
    page.account = { name: 'Other', email: 'other@gmail.com' };
    page.load();
    const ref = { itemId: 'x', nativeId: all[0]!.nativeId, accountId: me.id, contentType: 'comment' as const, permalink: null, createdAt: all[0]!.createdAt, locator: all[0]!.locator };
    await expect(adapter.deleteItem(ref, me)).rejects.toMatchObject({ code: 'account_mismatch' });
    expect(page.clicks).toBe(0);
  });

  it('stops safely when the page structure is not recognised', async () => {
    const page = new FakeMyActivity().seed(5);
    page.breakStructure = true;
    const { adapter } = setup(page);
    await expect(adapter.prepare()).rejects.toMatchObject({ code: 'unexpected_platform' });
  });

  it('asks the user to keep the page visible instead of stalling silently', async () => {
    const page = new FakeMyActivity().seed(40);
    const { adapter } = setup(page);
    await adapter.prepare();
    page.visible = false;
    const agent = createYouTubeAgent({ ...page.env(), now: (() => { let t = 0; return () => (t += 30_000); })() });
    const r = await agent.loadMore(1000);
    expect(r).toMatchObject({ error: 'hidden' });
  });

  it('reports a not-found comment so the engine can verify instead of assuming success', async () => {
    const page = new FakeMyActivity().seed(5);
    const { adapter } = setup(page);
    await adapter.prepare();
    const ref = { itemId: 'x', nativeId: 'fp:doesnotexist', accountId: me.id, contentType: 'comment' as const, permalink: null, createdAt: null, locator: { fp: 'doesnotexist', commentId: null } };
    await expect(adapter.deleteItem(ref, me)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('runs a verified bulk deletion through the shared engine with batched reload verification', async () => {
    const page = new FakeMyActivity().seed(25);
    let dropped = 0;
    // Simulate Google silently ignoring a few deletions the first time.
    page.dropDeletes = (c) => (c.text.endsWith(' 4') || c.text.endsWith(' 17')) && dropped++ < 2;
    const { adapter } = setup(page);
    const registry = new PlatformRegistry().register(adapter.descriptor, () => adapter);
    const service = await ScrubberService.create({
      db: new MemoryDatabase(DB_SCHEMA),
      kv: new MemoryKeyValueStore(),
      registry,
      entitlements: new UnlockedEntitlements(),
      appVersion: 'test',
      sleep: async () => {},
      scanPageDelayMs: 0,
    });
    await service.startScan('youtube', 'full');
    while ((await service.overview()).platforms[0]!.scan.state === 'running') await new Promise((r) => setTimeout(r, 2));
    const listing = await service.listItems('youtube');
    expect(listing.items).toHaveLength(25);
    const { job } = await service.createJob({
      platform: 'youtube',
      operation: 'delete',
      itemIds: listing.items.map((v) => v.item.id),
      expectedAccountId: me.id,
      replacement: null,
      confirmation: { acknowledged: true },
    });
    await service.engine.idle();
    const final = (await service.queue.getJob(job.id))!;
    expect(final.state).toBe('completed');
    expect(final.totals.completed).toBe(25);
    expect(page.comments.every((c) => c.deleted)).toBe(true);
    const warn = await service.queryLogs({ levels: ['WARNING'] });
    expect(warn.some((l) => /reappeared/.test(l.message))).toBe(true);
    await expect(
      service.createJob({ platform: 'youtube', operation: 'scramble', itemIds: [], expectedAccountId: me.id, replacement: { mode: 'words' }, confirmation: { acknowledged: true } }),
    ).rejects.toMatchObject({ code: 'unsupported' });
  }, 30_000);
});
