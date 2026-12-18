import { describe, expect, it } from 'vitest';
import { InProcessPageSession } from '@ss98/browser-bridge/testing';
import { DB_SCHEMA, PlatformRegistry, ScrubberService } from '@ss98/core';
import { MemoryDatabase, MemoryKeyValueStore } from '@ss98/storage';
import { UnlockedEntitlements } from '@ss98/entitlements';
import type { DiscoveredItem } from '@ss98/shared-types';
import { createXAgent } from '../src/agent/index.ts';
import { XAdapter } from '../src/index.ts';
import { FakeX } from './fake-x.ts';

function setup(x: FakeX) {
  const session = new InProcessPageSession('x', (url) => {
    const landed = x.load(url);
    return { agent: createXAgent(x.agentEnv()) as never, url: landed, accessible: true };
  });
  return { session, adapter: new XAdapter(session, { loadTimeoutMs: 300, maxStalls: 2 }) };
}

const me = { platform: 'x', id: 'fixture_user', displayName: 'Fixture Person (@fixture_user)' };

async function scanTarget(adapter: XAdapter, target: 'posts' | 'comments') {
  const all: DiscoveredItem[] = [];
  let cursor: string | null = null;
  let warning: string | null = null;
  for (let i = 0; i < 200; i++) {
    const p = await adapter.scan(cursor, undefined, { target });
    all.push(...p.items);
    warning = p.warning ?? warning;
    if (p.done) break;
    cursor = p.cursor;
  }
  return { all, warning };
}

function ref(item: DiscoveredItem) {
  return { itemId: `x:${item.nativeId}`, nativeId: item.nativeId, accountId: me.id, contentType: item.contentType, permalink: item.permalink, createdAt: item.createdAt, locator: item.locator };
}

describe('X adapter (simulated x.com)', () => {
  it('identifies the signed-in account and the signed-out state', async () => {
    const x = new FakeX();
    const { adapter } = setup(x);
    expect(await adapter.checkAuth()).toMatchObject({ state: 'signed_in', account: me });
    x.account = null;
    const { adapter: a2 } = setup(x);
    expect((await a2.checkAuth()).state).toBe('signed_out');
  });

  it('scans posts and replies separately through a virtualised timeline, skipping reposts and other people', async () => {
    const x = new FakeX().seed(30);
    const { adapter } = setup(x);
    await adapter.prepare();
    const posts = await scanTarget(adapter, 'posts');
    const replies = await scanTarget(adapter, 'comments');
    const mine = x.tweets.filter((t) => !t.repostOf);
    const expectedReplies = mine.filter((t) => x.isReply(t));
    expect(replies.all.map((i) => i.nativeId).sort()).toEqual(expectedReplies.map((t) => t.id).sort());
    expect(posts.all.map((i) => i.nativeId).sort()).toEqual(mine.filter((t) => !x.isReply(t)).map((t) => t.id).sort());
    expect(posts.all.every((i) => i.contentType === 'post')).toBe(true);
    expect(replies.all.every((i) => i.contentType === 'reply')).toBe(true);
    // Never other people's posts (parents or reposts).
    const ids = new Set([...posts.all, ...replies.all].map((i) => i.nativeId));
    expect(x.tweets.filter((t) => t.repostOf).some((t) => ids.has(t.id))).toBe(false);
    const r1 = replies.all.find((i) => i.text === '[fixture] x post number 1')!;
    expect(r1.meta.replyTo).toBe('@someone1');
    const r7 = replies.all.find((i) => i.text === '[fixture] x post number 7')!;
    expect(r7.meta.replyTo).toBe('@deleted_user');
    const p0 = posts.all.find((i) => i.text === '[fixture] x post number 0')!;
    expect(p0).toMatchObject({ meta: { score: 0 }, locator: { pinned: true, author: 'fixture_user' } });
    expect(p0.permalink).toBe(`https://x.com/fixture_user/status/${x.tweets[0]!.id}`);
    expect(p0.createdAt).toBe(x.tweets[0]!.at.toISOString());
    expect(posts.warning).toMatch(/3,200/);
  });

  it('classifies correctly when the timeline renders only a few posts at a time', async () => {
    const x = new FakeX().seed(40);
    x.windowSize = 6;
    x.step = 4;
    const { adapter } = setup(x);
    await adapter.prepare();
    const replies = await scanTarget(adapter, 'comments');
    const posts = await scanTarget(adapter, 'posts');
    const mine = x.tweets.filter((t) => !t.repostOf);
    expect(replies.all.map((i) => i.nativeId).sort()).toEqual(mine.filter((t) => x.isReply(t)).map((t) => t.id).sort());
    expect(posts.all.map((i) => i.nativeId).sort()).toEqual(mine.filter((t) => !x.isReply(t)).map((t) => t.id).sort());
  });

  it('deletes a post from its own page and verifies it with a fresh load', async () => {
    const x = new FakeX().seed(5);
    const { adapter } = setup(x);
    await adapter.prepare();
    const { all } = await scanTarget(adapter, 'posts');
    const target = all[1]!;
    const out = await adapter.deleteItem(ref(target), me);
    expect(out.detail).toMatch(/deleted/);
    expect(x.clicks.filter((c) => c.startsWith('menu:'))).toEqual(['menu:Delete']);
    expect(await adapter.verify(ref(target), { kind: 'deleted' })).toMatchObject({ verified: true, observed: 'deleted' });
    expect(x.tweets.filter((t) => t.deleted)).toHaveLength(1);
  });

  it('detects a deletion that did not stick', async () => {
    const x = new FakeX().seed(3);
    x.dropDeletes = () => true;
    const { adapter } = setup(x);
    await adapter.prepare();
    const { all } = await scanTarget(adapter, 'posts');
    await adapter.deleteItem(ref(all[0]!), me);
    expect(await adapter.verify(ref(all[0]!), { kind: 'deleted' })).toMatchObject({ verified: false, observed: 'present' });
  });

  it('refuses to act for a different account and never clicks', async () => {
    const x = new FakeX().seed(3);
    const { adapter } = setup(x);
    await adapter.prepare();
    const { all } = await scanTarget(adapter, 'posts');
    x.account = { handle: 'other_person', name: 'Other' };
    await expect(adapter.deleteItem(ref(all[0]!), me)).rejects.toMatchObject({ code: 'account_mismatch' });
    expect(x.clicks).toEqual([]);
  });

  it('reports an already-deleted post as not found (the engine then verifies it)', async () => {
    const x = new FakeX().seed(3);
    const { adapter } = setup(x);
    await adapter.prepare();
    const { all } = await scanTarget(adapter, 'posts');
    x.tweets.find((t) => t.id === all[0]!.nativeId)!.deleted = true;
    await expect(adapter.deleteItem(ref(all[0]!), me)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('recognises the Delete item in French and stops safely in an unrecognised language', async () => {
    const x = new FakeX().seed(4);
    const { adapter } = setup(x);
    await adapter.prepare();
    const { all } = await scanTarget(adapter, 'posts');
    x.lang = 'fr';
    await adapter.deleteItem(ref(all[0]!), me);
    x.lang = 'xx';
    await expect(adapter.deleteItem(ref(all[1]!), me)).rejects.toMatchObject({ code: 'unexpected_platform', message: expect.stringMatching(/English/) });
    expect(x.clicks.filter((c) => c.startsWith('confirm:'))).toHaveLength(1);
  });

  it('maps X error and rate-limit toasts', async () => {
    const x = new FakeX().seed(4);
    const { adapter } = setup(x);
    await adapter.prepare();
    const { all } = await scanTarget(adapter, 'posts');
    x.errorToast = 'Something went wrong. Try reloading.';
    await expect(adapter.deleteItem(ref(all[0]!), me)).rejects.toMatchObject({ code: 'network' });
    x.errorToast = 'You are over the daily limit for this action.';
    await expect(adapter.deleteItem(ref(all[1]!), me)).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('asks for a visible window instead of stalling', async () => {
    const x = new FakeX().seed(4);
    x.visible = false;
    let t = 0;
    const agent = createXAgent({ ...x.agentEnv(), now: () => (t += 30_000) });
    expect(await agent.loadMore(1000, 'fixture_user')).toMatchObject({ error: 'hidden' });
  });

  it('deletes only the targeted posts through the shared engine, leaving replies alone', async () => {
    const x = new FakeX().seed(12);
    const { adapter } = setup(x);
    const registry = new PlatformRegistry().register(adapter.descriptor, () => adapter);
    const service = await ScrubberService.create({ db: new MemoryDatabase(DB_SCHEMA), kv: new MemoryKeyValueStore(), registry, entitlements: new UnlockedEntitlements(), appVersion: 'test', sleep: async () => {}, scanPageDelayMs: 0 });
    await service.startScan('x', 'full', 'all');
    while ((await service.overview()).platforms[0]!.scan.state === 'running') await new Promise((r) => setTimeout(r, 2));
    const scan = (await service.overview()).platforms[0]!.scan;
    expect(scan.state).toBe('completed');
    expect(scan.targets).toEqual(['posts', 'comments']);
    const items = (await service.listItems('x')).items;
    const posts = items.filter((v) => v.item.contentType === 'post');
    const replies = items.filter((v) => v.item.contentType === 'reply');
    expect(posts.length + replies.length).toBe(x.tweets.filter((t) => !t.repostOf).length);
    const preview = await service.previewJob('x', 'delete', posts.map((v) => v.item.id));
    expect(preview.byType).toEqual({ posts: posts.length, comments: 0 });
    const { job } = await service.createJob({ platform: 'x', operation: 'delete', itemIds: posts.map((v) => v.item.id), expectedAccountId: me.id, replacement: null, confirmation: { acknowledged: true } });
    await service.engine.idle();
    const final = (await service.queue.getJob(job.id))!;
    expect(final.state).toBe('completed');
    expect(final.totals.completed).toBe(posts.length);
    for (const t of x.tweets.filter((t) => !t.repostOf)) expect(!!t.deleted).toBe(!x.isReply(t));
    await expect(
      service.createJob({ platform: 'x', operation: 'scramble', itemIds: replies.map((v) => v.item.id), expectedAccountId: me.id, replacement: { mode: 'words' }, confirmation: { acknowledged: true } }),
    ).rejects.toMatchObject({ code: 'unsupported' });
  }, 60_000);
});
