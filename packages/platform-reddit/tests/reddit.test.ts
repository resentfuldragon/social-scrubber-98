import { describe, expect, it } from 'vitest';
import { InProcessPageSession } from '@ss98/browser-bridge/testing';
import { PlatformRegistry, ScrubberService, DB_SCHEMA, seededRng } from '@ss98/core';
import { MemoryDatabase, MemoryKeyValueStore } from '@ss98/storage';
import { UnlockedEntitlements } from '@ss98/entitlements';
import { createRedditAgent } from '../src/agent/index.ts';
import { RedditAdapter, parseRateLimitMessage } from '../src/index.ts';
import { FakeReddit } from './fake-reddit.ts';

function setup(reddit: FakeReddit, accessible = true) {
  const session = new InProcessPageSession('reddit', (url) => ({
    agent: accessible ? (createRedditAgent({ fetch: reddit.fetch, origin: new URL(url).origin }) as never) : null,
    url: accessible ? url : null,
    accessible,
  }));
  const sleeps: number[] = [];
  const adapter = new RedditAdapter(session, {
    workerHost: () => 'old',
    minRequestIntervalMs: 0,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { session, adapter, sleeps };
}

const me = { platform: 'reddit', id: 't2_abc123', displayName: 'u/fixture_user' };

describe('Reddit adapter (simulated server)', () => {
  it('detects the signed-in account and signed-out state', async () => {
    const r = new FakeReddit();
    const { adapter } = setup(r);
    await adapter.prepare();
    expect(await adapter.checkAuth()).toMatchObject({ state: 'signed_in', account: me });
    r.user = null;
    expect((await adapter.checkAuth()).state).toBe('signed_out');
    expect(await adapter.getCurrentAccount()).toBeNull();
  });

  it('reports missing site permission instead of failing silently', async () => {
    const { adapter } = setup(new FakeReddit(), false);
    await expect(adapter.prepare()).rejects.toMatchObject({ code: 'permission_required' });
  });

  it('paginates the full history and keeps only the user\'s own comments', async () => {
    const r = new FakeReddit().seed(250);
    r.comments.push({ id: 'zz1', author: 'someone_else', body: 'not mine', subreddit: 'pics', created_utc: 1, score: 1, parent_id: 't3_x' });
    const { adapter } = setup(r);
    await adapter.prepare();
    const all = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await adapter.scan(cursor);
      all.push(...page.items);
      cursor = page.cursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(all).toHaveLength(250);
    expect(all.some((i) => i.nativeId === 't1_zz1')).toBe(false);
    const first = all[0]!;
    expect(first).toMatchObject({ nativeId: 't1_c0', contentType: 'comment', meta: { subreddit: 'retrobattlestations', score: 0 } });
    expect(first.permalink).toBe('https://www.reddit.com/r/retrobattlestations/comments/x/_/c0/');
    expect(all[1]!.contentType).toBe('reply');
    // Only whitelisted fields cross the agent boundary.
    expect(JSON.stringify(all)).not.toContain('secret flair');
  });

  it('walks additional sort orders when the 1000-item listing cap is hit', async () => {
    const r = new FakeReddit().seed(1200);
    const { adapter } = setup(r);
    await adapter.prepare();
    const ids = new Set<string>();
    let cursor: string | null = null;
    let warning: string | null = null;
    do {
      const page = await adapter.scan(cursor);
      page.items.forEach((i) => ids.add(i.nativeId));
      cursor = page.cursor;
      warning = page.warning ?? warning;
    } while (cursor);
    expect(ids.size).toBeGreaterThan(1000);
    expect(warning).toMatch(/1,000/);
    const sorts = new Set(r.requests.filter((q) => q.path.includes('comments.json')).map((q) => new URL(`https://x${q.path}`).searchParams.get('sort')));
    expect([...sorts]).toEqual(['new', 'top', 'controversial', 'hot']);
  });

  it('deletes and verifies; never sends the modhash anywhere but Reddit', async () => {
    const r = new FakeReddit().seed(1);
    const { adapter } = setup(r);
    await adapter.prepare();
    const ref = { itemId: 'reddit:t2_abc123:t1_c0', nativeId: 't1_c0', accountId: 't2_abc123', contentType: 'comment' as const, permalink: null, createdAt: null };
    expect((await adapter.verify(ref, { kind: 'deleted' })).verified).toBe(false);
    await adapter.deleteItem(ref, me);
    expect(await adapter.verify(ref, { kind: 'deleted' })).toMatchObject({ verified: true, observed: 'deleted' });
    const post = r.requests.find((q) => q.path === '/api/del')!;
    expect(post.body).toContain('uh=mh-secret-1');
    expect(post.body).toContain('id=t1_c0');
  });

  it('overwrites, verifies the exact replacement, and maps archived comments to edit_refused', async () => {
    const r = new FakeReddit().seed(2);
    r.comments[1]!.archived = true;
    const { adapter } = setup(r);
    await adapter.prepare();
    const ref = (n: string) => ({ itemId: `x:${n}`, nativeId: n, accountId: 't2_abc123', contentType: 'comment' as const, permalink: null, createdAt: null });
    await adapter.editItem(ref('t1_c0'), 'maple chair read forest.', me);
    expect(await adapter.verify(ref('t1_c0'), { kind: 'edited', text: 'maple chair read forest.' })).toMatchObject({ verified: true });
    expect((await adapter.verify(ref('t1_c0'), { kind: 'edited', text: 'Something else' })).verified).toBe(false);
    await expect(adapter.editItem(ref('t1_c1'), 'x', me)).rejects.toMatchObject({ code: 'edit_refused' });
  });

  it('refuses to act when the signed-in account differs from the job account', async () => {
    const r = new FakeReddit().seed(1);
    const { adapter } = setup(r);
    await adapter.prepare();
    const ref = { itemId: 'x', nativeId: 't1_c0', accountId: 't2_abc123', contentType: 'comment' as const, permalink: null, createdAt: null };
    r.user = { id: 'zzz999', name: 'other', modhash: 'mh-2' };
    await expect(adapter.deleteItem(ref, me)).rejects.toMatchObject({ code: 'account_mismatch' });
    expect(r.comments[0]!.deleted).toBeFalsy();
    expect(r.requests.some((q) => q.path === '/api/del')).toBe(false);
  });

  it('maps rate limits, auth loss, server errors and network failures', async () => {
    const r = new FakeReddit().seed(1);
    const { adapter, sleeps } = setup(r);
    await adapter.prepare();
    const ref = { itemId: 'x', nativeId: 't1_c0', accountId: 't2_abc123', contentType: 'comment' as const, permalink: null, createdAt: null };
    r.failNext.push({ match: (p) => p === '/api/del', status: 429, times: 1 });
    await expect(adapter.deleteItem(ref, me)).rejects.toMatchObject({ code: 'rate_limited' });
    r.failNext.push({ match: (p) => p === '/api/editusertext', status: 200, body: { json: { errors: [['RATELIMIT', 'you are doing that too much. try again in 7 minutes.', 'ratelimit']] } }, times: 1 });
    await expect(adapter.editItem(ref, 'x', me)).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 300_000 });
    r.failNext.push({ match: (p) => p === '/api/info.json', status: 503, times: 1 });
    await expect(adapter.verify(ref, { kind: 'deleted' })).rejects.toMatchObject({ code: 'network' });
    r.user = null;
    await expect(adapter.deleteItem(ref, me)).rejects.toMatchObject({ code: 'auth_required' });
    expect(parseRateLimitMessage('try again in 7 minutes')).toBe(420_000);

    // Header-driven budget: when nearly exhausted, the adapter waits for the window to reset.
    r.user = { id: 'abc123', name: 'fixture_user', modhash: 'mh-secret-1' };
    r.rateRemaining = 2;
    await adapter.getCurrentAccount();
    await expect(adapter.getCurrentAccount()).rejects.toMatchObject({ code: 'rate_limited' });
    void sleeps;

    const broken = setup(r).adapter;
    await broken.prepare();
    const orig = r.fetch;
    r.fetch = async () => {
      throw new TypeError('NetworkError when attempting to fetch resource.');
    };
    // The agent captured the original fetch; emulate a network outage via a fresh agent.
    const offline = new InProcessPageSession('reddit', (url) => ({ agent: createRedditAgent({ fetch: r.fetch, origin: new URL(url).origin }) as never, url, accessible: true }));
    const a2 = new RedditAdapter(offline, { workerHost: () => 'old', minRequestIntervalMs: 0, sleep: async () => {} });
    await a2.prepare();
    await expect(a2.getCurrentAccount()).rejects.toMatchObject({ code: 'network' });
    r.fetch = orig;
  });

  it('runs a full scramble-and-delete job end to end through the shared engine', async () => {
    const r = new FakeReddit().seed(30);
    r.rateRemaining = 10_000; // this test is not about rate limits
    r.comments[5]!.archived = true;
    const { adapter } = setup(r);
    const registry = new PlatformRegistry().register(adapter.descriptor, () => adapter);
    const service = await ScrubberService.create({
      db: new MemoryDatabase(DB_SCHEMA),
      kv: new MemoryKeyValueStore(),
      registry,
      entitlements: new UnlockedEntitlements(),
      appVersion: 'test',
      sleep: async () => {},
      rng: seededRng(7),
      scanPageDelayMs: 0,
    });
    await service.startScan('reddit', 'full');
    while ((await service.overview()).platforms[0]!.scan.state === 'running') await new Promise((x) => setTimeout(x, 1));
    const listing = await service.listItems('reddit');
    expect(listing.items).toHaveLength(30);
    expect(listing.account?.displayName).toBe('u/fixture_user');
    const ids = listing.items.map((v) => v.item.id);
    const { job } = await service.createJob({
      platform: 'reddit',
      operation: 'scramble_delete',
      itemIds: ids,
      expectedAccountId: 't2_abc123',
      replacement: { mode: 'words', wordsLength: 'match' },
      options: { deleteIfEditRefused: false },
      confirmation: { acknowledged: true },
    });
    await service.engine.idle();
    const final = (await service.queue.getJob(job.id))!;
    expect(final.state).toBe('completed');
    expect(final.totals.completed).toBe(29);
    expect(final.totals.failed).toBe(1); // the archived comment cannot be overwritten
    expect(final.totals.partial).toBe(0);
    expect(r.comments.filter((c) => c.deleted)).toHaveLength(29);
    expect(r.comments[5]!.deleted).toBeFalsy();
    // Every edit was followed by an info read before the delete.
    const seq = r.requests.filter((q) => q.path.includes('t1_c0') || q.body?.includes('t1_c0')).map((q) => q.path.split('?')[0]);
    expect(seq).toEqual(['/api/editusertext', '/api/info.json', '/api/del', '/api/info.json']);
    // Every overwrite posted to Reddit ends with the signature.
    const edits = r.requests.filter((q) => q.path.startsWith('/api/editusertext')).map((q) => new URLSearchParams(q.body ?? '').get('text') ?? '');
    expect(edits.length).toBeGreaterThan(0);
    for (const text of edits) expect(text).toMatch(/\S\n\nScrambled by Social Scrubber 98$/);
    const logs = await service.queryLogs({});
    expect(JSON.stringify(logs)).not.toContain('mh-secret-1');
  });
});

describe('Reddit posts (simulated server)', () => {
  const ref = (n: string, extra: Record<string, unknown> = {}) => ({ itemId: `x:${n}`, nativeId: n, accountId: 't2_abc123', contentType: 'post' as const, permalink: null, createdAt: null, locator: extra as Record<string, boolean> });

  it('scans posts from the submitted listing with titles and links, separately from comments', async () => {
    const r = new FakeReddit().seed(5).seedPosts(6);
    const { adapter } = setup(r);
    await adapter.prepare();
    const posts = await adapter.scan(null, undefined, { target: 'posts' });
    expect(posts.done).toBe(true);
    expect(posts.items).toHaveLength(6);
    expect(posts.items.every((i) => i.contentType === 'post' && i.nativeId.startsWith('t3_'))).toBe(true);
    const text = posts.items.find((i) => i.nativeId === 't3_p0')!;
    expect(text).toMatchObject({ text: '[fixture] text post body 0', meta: { title: '[fixture] Post 0', linkUrl: null }, locator: { isSelf: true } });
    const link = posts.items.find((i) => i.nativeId === 't3_p2')!;
    expect(link).toMatchObject({ text: '', meta: { linkUrl: 'https://example.com/link/2' }, locator: { isSelf: false } });
    expect(r.requests.some((q) => q.path.startsWith('/user/fixture_user/submitted.json'))).toBe(true);
    const comments = await adapter.scan(null, undefined, { target: 'comments' });
    expect(comments.items.every((i) => i.contentType !== 'post')).toBe(true);
  });

  it('deletes a post and verifies it, scrambles a text post, and refuses to scramble a link post', async () => {
    const r = new FakeReddit().seedPosts(3);
    const { adapter } = setup(r);
    await adapter.prepare();
    await adapter.deleteItem(ref('t3_p1'), me);
    expect(await adapter.verify(ref('t3_p1'), { kind: 'deleted' })).toMatchObject({ verified: true });
    await adapter.editItem(ref('t3_p0', { isSelf: true }), 'ocean axiom rug.', me);
    expect(await adapter.verify(ref('t3_p0'), { kind: 'edited', text: 'ocean axiom rug.' })).toMatchObject({ verified: true });
    await expect(adapter.editItem(ref('t3_p2', { isSelf: false }), 'x', me)).rejects.toMatchObject({ code: 'edit_refused' });
    expect(r.requests.some((q) => q.path === '/api/editusertext' && q.body?.includes('t3_p2'))).toBe(false);
  });

  it('runs a mixed posts-and-comments scramble-and-delete job, deleting link posts without overwrite when allowed', async () => {
    const r = new FakeReddit().seed(4).seedPosts(3);
    r.rateRemaining = 10_000;
    const { adapter } = setup(r);
    const registry = new PlatformRegistry().register(adapter.descriptor, () => adapter);
    const service = await ScrubberService.create({ db: new MemoryDatabase(DB_SCHEMA), kv: new MemoryKeyValueStore(), registry, entitlements: new UnlockedEntitlements(), appVersion: 'test', sleep: async () => {}, rng: seededRng(3), scanPageDelayMs: 0 });
    await service.startScan('reddit', 'full', 'all');
    while ((await service.overview()).platforms[0]!.scan.state === 'running') await new Promise((x) => setTimeout(x, 1));
    const items = (await service.listItems('reddit')).items;
    expect(items.filter((v) => v.item.contentType === 'post')).toHaveLength(3);
    expect(items.filter((v) => v.item.contentType !== 'post')).toHaveLength(4);
    const preview = await service.previewJob('reddit', 'scramble_delete', items.map((v) => v.item.id));
    expect(preview.byType).toEqual({ posts: 3, comments: 4 });
    const { job } = await service.createJob({
      platform: 'reddit',
      operation: 'scramble_delete',
      itemIds: items.map((v) => v.item.id),
      expectedAccountId: 't2_abc123',
      replacement: { mode: 'words', wordsLength: 'short' },
      options: { deleteIfEditRefused: true },
      confirmation: { acknowledged: true },
    });
    await service.engine.idle();
    const final = (await service.queue.getJob(job.id))!;
    expect(final.state).toBe('completed');
    expect(final.totals.completed).toBe(7);
    expect(r.comments.every((c) => c.deleted)).toBe(true);
    const tasks = await service.listTasks(job.id);
    const linkTask = tasks.find((t) => t.nativeId === 't3_p2')!;
    expect(linkTask.contentType).toBe('post');
    expect(linkTask.stages.map((s) => s.state)).toEqual(['skipped', 'skipped', 'completed', 'completed']);
    const logs = await service.queryLogs({ levels: ['SUCCESS'] });
    expect(logs.some((l) => /Reddit post t3_p0 overwritten and deleted/.test(l.message))).toBe(true);
  });
});

describe('Reddit when /api/info is refused or answers unexpectedly (simulated server)', () => {
  async function serviceFor(r: FakeReddit) {
    r.rateRemaining = 10_000;
    const { adapter } = setup(r);
    const registry = new PlatformRegistry().register(adapter.descriptor, () => adapter);
    const service = await ScrubberService.create({
      db: new MemoryDatabase(DB_SCHEMA),
      kv: new MemoryKeyValueStore(),
      registry,
      entitlements: new UnlockedEntitlements(),
      appVersion: 'test',
      sleep: async () => {},
      rng: seededRng(3),
      scanPageDelayMs: 0,
    });
    await service.startScan('reddit', 'full');
    while ((await service.overview()).platforms[0]!.scan.state === 'running') await new Promise((x) => setTimeout(x, 1));
    const ids = (await service.listItems('reddit')).items.map((v) => v.item.id);
    return { service, ids };
  }
  const job = (service: ScrubberService, operation: 'scramble' | 'scramble_delete' | 'delete', ids: string[]) =>
    service.createJob({
      platform: 'reddit',
      operation,
      itemIds: ids,
      expectedAccountId: 't2_abc123',
      replacement: operation === 'delete' ? null : { mode: 'words', wordsLength: 'short' },
      confirmation: { acknowledged: true },
    });

  it('verifies overwrites and deletions on each item\'s own page when /api/info returns 403', async () => {
    const r = new FakeReddit().seed(6).seedPosts(3);
    r.infoForbidden = true;
    const { service, ids } = await serviceFor(r);
    const { job: j } = await job(service, 'scramble_delete', ids);
    await service.engine.idle();
    const final = (await service.queue.getJob(j.id))!;
    expect(final.state).toBe('completed');
    // 6 comments and 2 text posts; the link post cannot be overwritten and fails.
    expect(final.totals.completed).toBe(8);
    expect(final.totals.failed).toBe(1);
    expect(r.comments.filter((c) => c.deleted)).toHaveLength(8);
    // /api/info was tried once, then every check used the item's page.
    expect(r.requests.filter((q) => q.path.startsWith('/api/info.json'))).toHaveLength(1);
    expect(r.requests.filter((q) => /\/comments\/.+\/\.json/.test(q.path)).length).toBeGreaterThanOrEqual(16);
    const tasks = await service.listTasks(j.id);
    const done = tasks.find((t) => t.state === 'completed')!;
    expect(done.stages.find((s) => s.kind === 'verify_edit')?.detail).toContain('checked on its own page');
  });

  it('does not count an edit as done when Reddit answers with a page instead of JSON', async () => {
    const r = new FakeReddit().seed(2);
    const { service, ids } = await serviceFor(r);
    const before = r.comments.map((c) => c.body);
    r.htmlNext.push({ match: (p) => p === '/api/editusertext', times: 10 });
    const { job: j } = await job(service, 'scramble', ids);
    await service.engine.idle();
    const final = (await service.queue.getJob(j.id))!;
    expect(final.totals.completed).toBe(0);
    expect(r.comments.map((c) => c.body)).toEqual(before);
    const logs = await service.queryLogs({});
    expect(JSON.stringify(logs)).toContain('UNEXPECTED_RESPONSE');
  });

  it('does not confirm a deletion from an answer it cannot read', async () => {
    const r = new FakeReddit().seed(1);
    const { service, ids } = await serviceFor(r);
    r.htmlNext.push({ match: (p) => p === '/api/info.json', times: 10 });
    const { job: j } = await job(service, 'delete', ids);
    await service.engine.idle();
    const final = (await service.queue.getJob(j.id))!;
    expect(final.totals.completed).toBe(0);
    const task = (await service.listTasks(j.id))[0]!;
    expect(task.stages.find((s) => s.kind === 'verify_delete')?.state).not.toBe('completed');
  });
});
