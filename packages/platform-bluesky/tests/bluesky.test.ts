import { describe, expect, it } from 'vitest';
import { InProcessPageSession } from '@ss98/browser-bridge/testing';
import { DB_SCHEMA, PlatformRegistry, ScrubberService } from '@ss98/core';
import { MemoryDatabase, MemoryKeyValueStore } from '@ss98/storage';
import { UnlockedEntitlements } from '@ss98/entitlements';
import type { DiscoveredItem } from '@ss98/shared-types';
import { createBlueskyAgent } from '../src/agent/index.ts';
import { AtprotoClient, BlueskyAdapter, isDid, parseAtUri } from '../src/index.ts';
import { FakeAtproto, FakeBskyApp, ME, OTHER, PDS } from './fake-bluesky.ts';

function setup(net: FakeAtproto, app = new FakeBskyApp(net)) {
  const session = new InProcessPageSession('bluesky', (url) => {
    const landed = app.load(url);
    return { agent: createBlueskyAgent(app.agentEnv()) as never, url: landed, accessible: true };
  });
  const adapter = new BlueskyAdapter(session, { fetch: net.fetch, minRequestIntervalMs: 0, sleep: async () => {} });
  return { app, session, adapter };
}

const me = { platform: 'bluesky', id: ME.did, displayName: `@${ME.handle}` };

async function scanTarget(adapter: BlueskyAdapter, target: 'posts' | 'comments') {
  const all: DiscoveredItem[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 100; i++) {
    const p = await adapter.scan(cursor, undefined, { target });
    all.push(...p.items);
    if (p.done) break;
    cursor = p.cursor;
  }
  return all;
}

const ref = (i: DiscoveredItem) => ({ itemId: `bluesky:${ME.did}:${i.nativeId}`, nativeId: i.nativeId, accountId: ME.did, contentType: i.contentType, permalink: i.permalink, createdAt: i.createdAt, locator: i.locator });

describe('AT Protocol read client (simulated network)', () => {
  it('resolves identity, lists records with pagination, and detects deleted records', async () => {
    const net = new FakeAtproto().seed(150);
    const api = new AtprotoClient({ fetch: net.fetch, minRequestIntervalMs: 0 });
    const did = await api.resolveHandle(`@${ME.handle}`);
    expect(did).toBe(ME.did);
    expect(isDid(did)).toBe(true);
    const pds = await api.resolvePds(did);
    expect(pds).toBe(PDS);
    const p1 = await api.listPosts(pds, did, null);
    expect(p1.records).toHaveLength(100);
    const p2 = await api.listPosts(pds, did, p1.cursor);
    expect(p2.records).toHaveLength(50);
    expect(p2.cursor).toBeNull();
    const rkey = parseAtUri(p1.records[0]!.uri)!.rkey;
    expect(await api.postExists(pds, did, rkey)).toBe(true);
    net.posts.find((p) => p.rkey === rkey)!.deleted = true;
    expect(await api.postExists(pds, did, rkey)).toBe(false);
    expect((await api.handles([OTHER.did])).get(OTHER.did)).toBe(OTHER.handle);
  });

  it('maps rate limits and bad handles', async () => {
    const net = new FakeAtproto().seed(1);
    const api = new AtprotoClient({ fetch: net.fetch, minRequestIntervalMs: 0 });
    net.rateLimitNext = 1;
    await expect(api.resolveHandle(ME.handle)).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(api.resolveHandle('nobody.example')).rejects.toMatchObject({ code: 'unexpected_platform' });
    await expect(api.resolveHandle('not a handle!')).rejects.toMatchObject({ code: 'unexpected_platform' });
    const offline = new AtprotoClient({ fetch: async () => Promise.reject(new TypeError('NetworkError')), minRequestIntervalMs: 0 });
    await expect(offline.resolveHandle(ME.handle)).rejects.toMatchObject({ code: 'network' });
  });
});

describe('Bluesky adapter (simulated bsky.app + network)', () => {
  it('identifies the signed-in account by DID and detects signed-out', async () => {
    const net = new FakeAtproto();
    const { adapter, app } = setup(net);
    expect(await adapter.checkAuth()).toMatchObject({ state: 'signed_in', account: me });
    app.signedIn = null;
    const { adapter: a2 } = setup(net, app);
    expect((await a2.checkAuth()).state).toBe('signed_out');
  });

  it('scans the complete repository, splitting posts and replies exactly, with likes and reply handles', async () => {
    const net = new FakeAtproto().seed(250);
    const { adapter } = setup(net);
    await adapter.prepare();
    const posts = await scanTarget(adapter, 'posts');
    const replies = await scanTarget(adapter, 'comments');
    expect(posts.length + replies.length).toBe(250);
    expect(replies.map((r) => r.nativeId).sort()).toEqual(net.posts.filter((p) => p.replyTo).map((p) => p.rkey).sort());
    expect(posts.every((p) => p.contentType === 'post')).toBe(true);
    const r = replies[0]!;
    expect(r).toMatchObject({ contentType: 'reply', meta: { replyTo: `@${OTHER.handle}`, isReply: true } });
    const p0 = posts.find((p) => p.text === '[fixture] bluesky post 0')!;
    expect(p0).toMatchObject({ meta: { score: 0 }, permalink: `https://bsky.app/profile/${ME.did}/post/${net.posts[0]!.rkey}`, createdAt: net.posts[0]!.createdAt });
    // No credentials or cookies are ever sent: all reads are public GETs.
    expect(net.requests.every((u) => !u.includes('createSession'))).toBe(true);
  });

  it('deletes a post with the page buttons and verifies through the repository', async () => {
    const net = new FakeAtproto().seed(4);
    const { adapter, app } = setup(net);
    await adapter.prepare();
    const replies = await scanTarget(adapter, 'comments');
    const target = replies[0]!;
    const out = await adapter.deleteItem(ref(target), me);
    expect(out.detail).toMatch(/Post deleted/);
    expect(app.clicks.filter((c) => c.startsWith('item:'))).toEqual(['item:postDropdownDeleteBtn']);
    expect(await adapter.verify(ref(target), { kind: 'deleted' })).toMatchObject({ verified: true, observed: 'deleted' });
  });

  it('detects a deletion that did not reach the repository', async () => {
    const net = new FakeAtproto().seed(2);
    const { adapter, app } = setup(net);
    app.dropDeletes = true;
    await adapter.prepare();
    const posts = await scanTarget(adapter, 'posts');
    await adapter.deleteItem(ref(posts[0]!), me);
    expect(await adapter.verify(ref(posts[0]!), { kind: 'deleted' })).toMatchObject({ verified: false, observed: 'present' });
  });

  it('refuses to act when bsky.app is signed in as someone else, without clicking anything', async () => {
    const net = new FakeAtproto().seed(2);
    const { adapter, app } = setup(net);
    await adapter.prepare();
    const posts = await scanTarget(adapter, 'posts');
    app.signedIn = OTHER.handle;
    app.load(app.url);
    await expect(adapter.deleteItem(ref(posts[0]!), me)).rejects.toMatchObject({ code: 'account_mismatch' });
    expect(app.clicks).toEqual([]);
  });

  it('reports already-deleted posts as not found, and maps error toasts', async () => {
    const net = new FakeAtproto().seed(3);
    const { adapter, app } = setup(net);
    await adapter.prepare();
    const posts = await scanTarget(adapter, 'posts');
    net.posts.find((p) => p.rkey === posts[0]!.nativeId)!.deleted = true;
    await expect(adapter.deleteItem(ref(posts[0]!), me)).rejects.toMatchObject({ code: 'not_found' });
    app.errorToast = 'Failed to delete post, please try again';
    await expect(adapter.deleteItem(ref(posts[1]!), me)).rejects.toMatchObject({ code: 'network' });
  });

  it('asks for a visible window instead of stalling', async () => {
    const net = new FakeAtproto().seed(1);
    const app = new FakeBskyApp(net);
    app.load(`https://bsky.app/profile/${ME.did}/post/${net.posts[0]!.rkey}`);
    app.visible = false;
    let t = 0;
    const agent = createBlueskyAgent({ ...app.agentEnv(), now: () => (t += 30_000) });
    expect(await agent.deletePost(net.posts[0]!.rkey, ME.handle)).toMatchObject({ error: 'hidden' });
  });

  it('deletes only the targeted replies through the shared engine, leaving posts alone', async () => {
    const net = new FakeAtproto().seed(15);
    const { adapter } = setup(net);
    const registry = new PlatformRegistry().register(adapter.descriptor, () => adapter);
    const service = await ScrubberService.create({ db: new MemoryDatabase(DB_SCHEMA), kv: new MemoryKeyValueStore(), registry, entitlements: new UnlockedEntitlements(), appVersion: 'test', sleep: async () => {}, scanPageDelayMs: 0 });
    await service.startScan('bluesky', 'full', 'all');
    while ((await service.overview()).platforms[0]!.scan.state === 'running') await new Promise((r) => setTimeout(r, 2));
    expect((await service.overview()).platforms[0]!.scan.state).toBe('completed');
    const items = (await service.listItems('bluesky')).items;
    expect(items).toHaveLength(15);
    const replies = items.filter((v) => v.item.contentType === 'reply');
    const preview = await service.previewJob('bluesky', 'delete', replies.map((v) => v.item.id));
    expect(preview.byType).toEqual({ posts: 0, comments: replies.length });
    expect(preview.account.id).toBe(ME.did);
    const { job } = await service.createJob({ platform: 'bluesky', operation: 'delete', itemIds: replies.map((v) => v.item.id), expectedAccountId: ME.did, replacement: null, confirmation: { acknowledged: true } });
    await service.engine.idle();
    const final = (await service.queue.getJob(job.id))!;
    expect(final.state).toBe('completed');
    expect(final.totals.completed).toBe(replies.length);
    for (const p of net.posts) expect(!!p.deleted).toBe(!!p.replyTo);
  }, 60_000);
});
