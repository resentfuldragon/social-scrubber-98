/**
 * Background event page: composition root for the Firefox edition.
 *
 * Firefox-specific pieces live here (IndexedDB database, browser.storage
 * settings, worker-tab PageSessions, runtime.Port transport, toolbar badge).
 * Everything else is the shared, browser-independent core.
 *
 * Listeners are registered synchronously at start-up, as required for MV3
 * event pages; the service finishes initialising asynchronously.
 */
import { API_METHODS, DB_SCHEMA, PlatformRegistry, ScrubberService, type ServiceEvent } from '@ss98/core';
import { CONTROL_PORT_NAME, type PortLike, handlersFor, serveRpc } from '@ss98/browser-bridge';
import { IndexedDbDatabase, StorageAreaKeyValueStore } from '@ss98/storage';
import { UnlockedEntitlements } from '@ss98/entitlements';
import { REDDIT_HOST_PERMISSIONS, RedditAdapter, redditDescriptor } from '@ss98/platform-reddit';
import { YOUTUBE_HOST_PERMISSIONS, YouTubeAdapter, youtubeDescriptor } from '@ss98/platform-youtube';
import { X_HOST_PERMISSIONS, XAdapter, xDescriptor } from '@ss98/platform-x';
import { BSKY_HOST_PERMISSIONS, BlueskyAdapter, blueskyDescriptor } from '@ss98/platform-bluesky';
import { AgentPortRouter } from './agent-router.ts';
import { FirefoxPageSession } from './page-session.ts';

const router = new AgentPortRouter();
const uiPorts = new Set<browser.runtime.Port>();
const panelPorts = new Set<browser.runtime.Port>();

async function init(): Promise<ScrubberService> {
  const db = await IndexedDbDatabase.open(DB_SCHEMA);
  const kv = new StorageAreaKeyValueStore(browser.storage.local as never);
  const registry = new PlatformRegistry();
  // Late-bound so the Reddit adapter can read the user's worker-host preference.
  let service: ScrubberService | null = null;

  registry.register(youtubeDescriptor, () =>
    new YouTubeAdapter(
      new FirefoxPageSession({
        platform: 'youtube',
        agentFile: 'content/youtube-agent.js',
        hostPermissions: YOUTUBE_HOST_PERMISSIONS,
        agentHosts: ['myactivity.google.com'],
        router,
      }),
    ),
  );
  registry.register(redditDescriptor, () =>
    new RedditAdapter(
      new FirefoxPageSession({
        platform: 'reddit',
        agentFile: 'content/reddit-agent.js',
        hostPermissions: REDDIT_HOST_PERMISSIONS,
        agentHosts: ['old.reddit.com', 'www.reddit.com'],
        router,
      }),
      { workerHost: () => service?.settings.get().platforms.reddit.workerHost ?? 'old' },
    ),
  );
  registry.register(xDescriptor, () =>
    new XAdapter(
      new FirefoxPageSession({
        platform: 'x',
        agentFile: 'content/x-agent.js',
        hostPermissions: X_HOST_PERMISSIONS,
        agentHosts: ['x.com'],
        router,
      }),
    ),
  );
  registry.register(blueskyDescriptor, () =>
    new BlueskyAdapter(
      new FirefoxPageSession({
        platform: 'bluesky',
        agentFile: 'content/bluesky-agent.js',
        hostPermissions: BSKY_HOST_PERMISSIONS,
        agentHosts: ['bsky.app'],
        router,
      }),
      // Public, unauthenticated AT Protocol reads (CORS-enabled); no credentials are sent.
      { fetch: (input, init) => fetch(input, init) },
    ),
  );

  service = await ScrubberService.create({
    db,
    kv,
    registry,
    entitlements: new UnlockedEntitlements(),
    appVersion: browser.runtime.getManifest().version,
  });
  service.on(onServiceEvent);
  await updateBadge(service);
  return service;
}

const ready = init();
ready.catch((e) => console.error('Social Scrubber 98 failed to start', e));

// ------------------------------------------------------------------ badge

let badgeTimer: ReturnType<typeof setTimeout> | null = null;

async function updateBadge(service: ScrubberService): Promise<void> {
  const o = await service.overview();
  let text = '';
  let color = '#000080';
  let title = 'Social Scrubber 98';
  if (o.attentionJobs.length) {
    text = '!';
    color = '#c00000';
    title = 'Social Scrubber 98 — a job needs your attention';
  } else if (o.progress) {
    text = `${o.progress.percent}%`;
    title = `Social Scrubber 98 — ${o.progress.stageLabel}`;
  } else if (o.activeJobs) {
    text = '…';
  }
  await browser.action.setBadgeText({ text });
  await browser.action.setBadgeBackgroundColor({ color });
  await browser.action.setTitle({ title });
}

function onServiceEvent(e: ServiceEvent): void {
  if (e.type === 'job' || e.type === 'progress' || e.type === 'attention') {
    if (badgeTimer) return;
    badgeTimer = setTimeout(() => {
      badgeTimer = null;
      void ready.then(updateBadge).catch(() => undefined);
    }, 500);
  }
}

// -------------------------------------------------------------- connections

function isExtensionPage(port: browser.runtime.Port): boolean {
  const url = port.sender?.url ?? '';
  return port.sender?.id === browser.runtime.id && url.startsWith(browser.runtime.getURL('')) && !port.sender?.tab?.url?.startsWith('http');
}

function attachControlPort(port: browser.runtime.Port, service: ScrubberService): void {
  const like = port as unknown as PortLike;
  const server = serveRpc(like, handlersFor(service, API_METHODS));
  const off = service.on((e) => server.emit(e));
  server.emit({ type: 'ready' });
  port.onDisconnect.addListener(() => {
    off();
    server.dispose();
    uiPorts.delete(port);
    panelPorts.delete(port);
    if (panelPorts.size === 0) void maybePauseWhenPanelClosed(service);
  });
}

async function maybePauseWhenPanelClosed(service: ScrubberService): Promise<void> {
  if (!service.settings.get().processing.pauseWhenPanelClosed) return;
  const progress = service.engine.getProgress();
  if (progress) {
    await service.pauseJob(progress.jobId);
    await service.log.paused('Job paused because the Control Panel was closed (see Settings > Processing).', { platform: progress.platform, operation: progress.operation, jobId: progress.jobId });
  }
}

browser.runtime.onConnect.addListener((port) => {
  if (router.accept(port)) return;
  if (port.name !== CONTROL_PORT_NAME || !isExtensionPage(port)) {
    port.disconnect();
    return;
  }
  uiPorts.add(port);
  if ((port.sender?.url ?? '').includes('/dashboard/')) panelPorts.add(port);
  ready.then(
    (service) => attachControlPort(port, service),
    (e) => {
      try {
        port.postMessage({ kind: 'ss98:evt', event: { type: 'fatal', message: e instanceof Error ? e.message : String(e) } });
      } catch {
        /* closed */
      }
    },
  );
});

// Wake at browser start so interrupted jobs are restored (and flagged) promptly.
browser.runtime.onStartup.addListener(() => {
  void ready;
});

browser.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    void browser.tabs.create({ url: browser.runtime.getURL('dashboard/index.html#welcome') });
  }
});
