/**
 * DEVELOPMENT HARNESS ONLY — never part of the extension build.
 *
 * Runs the real ScrubberService in the page with an in-memory database and
 * FIXTURE adapters that use the real YouTube/Reddit descriptors but synthetic
 * data. Used for UI development, screenshots and UI end-to-end tests.
 */
import { DB_SCHEMA, PlatformRegistry, ScrubberService } from '@ss98/core';
import { FIXTURE_NOTICE, MockPlatformAdapter, makeMockComments } from '@ss98/core/testing';
import { MemoryDatabase, MemoryKeyValueStore } from '@ss98/storage';
import { UnlockedEntitlements } from '@ss98/entitlements';
import { type PortLike, createPortPair, handlersFor, serveRpc } from '@ss98/browser-bridge';
import { API_METHODS } from '@ss98/core';
import { PlatformError } from '@ss98/shared-types';
import { redditDescriptor } from '@ss98/platform-reddit';
import { youtubeDescriptor } from '@ss98/platform-youtube';
import { xDescriptor } from '@ss98/platform-x';
import { blueskyDescriptor } from '@ss98/platform-bluesky';

const FAST = { minimumIntervalMs: 150, defaultIntervalMs: 150 };

let servicePromise: Promise<ScrubberService> | null = null;

export function harnessService(): Promise<ScrubberService> {
  servicePromise ??= (async () => {
    const yt = new MockPlatformAdapter({
      descriptor: { ...youtubeDescriptor, pacing: FAST, limitations: [FIXTURE_NOTICE, ...youtubeDescriptor.limitations] },
      account: { platform: 'youtube', id: 'fixture.person@example.com', displayName: 'Fixture Person (fixture.person@example.com)' },
      comments: makeMockComments(180, { prefix: 'Ugx', start: Date.UTC(2023, 2, 1) }),
      pageSize: 40,
      latencyMs: 60,
      verification: { mode: 'batched', batchSize: 10 },
      decorate: (c, item) => ({
        ...item,
        permalink: `https://www.youtube.com/watch?v=fixture${c.nativeId.length}&lc=${c.nativeId}`,
        meta: { videoTitle: `[fixture] Retro computing video #${(c.score + 10) % 13}`, videoUrl: `https://www.youtube.com/watch?v=fixture${(c.score + 10) % 13}`, channel: null, isReply: c.isReply },
      }),
    });
    const rd = new MockPlatformAdapter({
      descriptor: { ...redditDescriptor, pacing: FAST, limitations: [FIXTURE_NOTICE, ...redditDescriptor.limitations] },
      account: { platform: 'reddit', id: 't2_fixture', displayName: 'u/fixture_user' },
      comments: makeMockComments(320, { start: Date.UTC(2021, 5, 1), postEvery: 8 }),
      pageSize: 100,
      latencyMs: 40,
      // One fixture comment behaves like an archived Reddit comment (cannot be edited).
      fail: (op, id) => (op === 'edit' && id === 'c7' ? new PlatformError('edit_refused', 'This comment is archived and can no longer be edited (fixture).') : null),
    });
    // X fixture: every item is either a post or a reply (X has no other kind of comment).
    const xItems = makeMockComments(160, { start: Date.UTC(2026, 8, 1), prefix: '19', postEvery: 2 });
    for (const c of xItems) if (!c.post) c.isReply = true;
    const xa = new MockPlatformAdapter({
      descriptor: { ...xDescriptor, pacing: FAST, limitations: [FIXTURE_NOTICE, ...xDescriptor.limitations] },
      account: { platform: 'x', id: 'fixture_user', displayName: 'Fixture Person (@fixture_user)' },
      comments: xItems,
      pageSize: 40,
      latencyMs: 50,
      decorate: (c, item) => ({
        ...item,
        text: c.post ? `${c.post.title.replace('[fixture] Post title', '[fixture] X post')}` : item.text,
        permalink: `https://x.com/fixture_user/status/${c.nativeId}`,
        meta: { score: Math.abs(c.score), isReply: !c.post, replyTo: c.post ? undefined : `@${c.context.toLowerCase()}` },
        locator: { author: 'fixture_user' },
      }),
    });
    // Bluesky fixture: posts and replies, identified by a DID.
    const bItems = makeMockComments(120, { start: Date.UTC(2026, 9, 15), prefix: '3m', postEvery: 3 });
    for (const c of bItems) if (!c.post) c.isReply = true;
    const did = 'did:plc:fixturefixturefixture000';
    const bs = new MockPlatformAdapter({
      descriptor: { ...blueskyDescriptor, pacing: FAST, limitations: [FIXTURE_NOTICE, ...blueskyDescriptor.limitations] },
      account: { platform: 'bluesky', id: did, displayName: '@fixture.bsky.social' },
      comments: bItems,
      pageSize: 100,
      latencyMs: 40,
      decorate: (c, item) => ({
        ...item,
        text: c.post ? c.post.title.replace('[fixture] Post title', '[fixture] Bluesky post') : item.text,
        permalink: `https://bsky.app/profile/${did}/post/${c.nativeId}`,
        meta: { score: Math.abs(c.score) % 9, isReply: !c.post, replyTo: c.post ? undefined : `@${c.context.toLowerCase()}.bsky.social` },
        locator: { did, rkey: c.nativeId },
      }),
    });
    const registry = new PlatformRegistry().register(yt.descriptor, () => yt).register(rd.descriptor, () => rd).register(xa.descriptor, () => xa).register(bs.descriptor, () => bs);
    const svc = await ScrubberService.create({
      db: new MemoryDatabase(DB_SCHEMA),
      kv: new MemoryKeyValueStore(),
      registry,
      entitlements: new UnlockedEntitlements(),
      appVersion: '0.1.0-dev',
      scanPageDelayMs: 150,
    });
    // Faster pacing for the harness only (500 ms is the lowest value the settings allow).
    const s = svc.settings.get();
    await svc.settings.save({ ...s, processing: { ...s.processing, pacingMs: 500 } });
    (globalThis as Record<string, unknown>).__ss98Harness = { svc, yt, rd, xa, bs };
    return svc;
  })();
  return servicePromise;
}

/** Port factory that connects a UI page to the in-page service, like runtime.connect does. */
export function harnessPortFactory(): PortLike {
  const [ui, bg] = createPortPair();
  void harnessService().then((svc) => {
    const server = serveRpc(bg, handlersFor(svc, API_METHODS));
    svc.on((e) => server.emit(e));
    server.emit({ type: 'ready' });
  });
  return ui;
}
