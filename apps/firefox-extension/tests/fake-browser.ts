/**
 * SIMULATED subset of the Firefox WebExtension API, sufficient to run the
 * real background script in Node. "Tabs" are records; injecting an agent file
 * runs a caller-supplied function that connects a fake content-script port.
 * This verifies the extension glue, not Firefox itself.
 */
import { createPortPair, type PortLike } from '@ss98/browser-bridge';

type Listener<A extends unknown[]> = (...args: A) => void;

function event<A extends unknown[]>() {
  const ls = new Set<Listener<A>>();
  return {
    addListener: (f: Listener<A>) => ls.add(f),
    removeListener: (f: Listener<A>) => ls.delete(f),
    hasListener: (f: Listener<A>) => ls.has(f),
    fire: (...a: A) => {
      for (const l of [...ls]) l(...a);
    },
  };
}

export interface FakeTab {
  id: number;
  url: string;
  status: 'loading' | 'complete';
  windowId: number;
}

export type RuntimePort = PortLike & { name: string; sender: { id: string; url?: string; tab?: { id: number; url?: string } } };

export interface FakeBrowserOptions {
  granted: string[];
  /** URL a tab ends up on after navigating to `url` (redirects / sign-in pages). */
  resolveUrl?: (url: string) => string;
  /** Hosts the extension may "see" (host permissions). */
  visibleHosts: string[];
  /** Called when an agent file is injected into a tab. */
  inject: (file: string, tab: FakeTab, connect: (name: string) => PortLike) => void;
}

export function createFakeBrowser(opts: FakeBrowserOptions) {
  const EXT_ID = 'ss98@test';
  const storage = new Map<string, unknown>();
  const tabs = new Map<number, FakeTab>();
  let nextTab = 1;
  const onConnect = event<[RuntimePort]>();
  const onUpdated = event<[number, { status?: string }, unknown]>();
  const onRemoved = event<[number]>();
  const badge: { text?: string; color?: string; title?: string } = {};
  const visible = (url: string) => {
    try {
      return opts.visibleHosts.includes(new URL(url).hostname);
    } catch {
      return false;
    }
  };
  const view = (t: FakeTab) => ({ id: t.id, windowId: t.windowId, status: t.status, url: visible(t.url) ? t.url : undefined });
  const load = (t: FakeTab, url: string) => {
    t.status = 'loading';
    onUpdated.fire(t.id, { status: 'loading' }, view(t));
    setTimeout(() => {
      t.url = opts.resolveUrl ? opts.resolveUrl(url) : url;
      t.status = 'complete';
      onUpdated.fire(t.id, { status: 'complete' }, view(t));
    }, 5);
  };
  const connectFrom = (sender: RuntimePort['sender']) => (name: string): PortLike => {
    const [page, bg] = createPortPair();
    const runtimePort = Object.assign(bg, { name, sender }) as RuntimePort;
    queueMicrotask(() => onConnect.fire(runtimePort));
    return page;
  };

  const browser = {
    runtime: {
      id: EXT_ID,
      getURL: (p: string) => `moz-extension://uuid/${p.replace(/^\//, '')}`,
      getManifest: () => ({ version: '0.1.0-test' }),
      onConnect,
      onStartup: event<[]>(),
      onInstalled: event<[{ reason: string }]>(),
    },
    storage: {
      local: {
        get: async (k: string | string[] | null) => {
          const keys = k === null ? [...storage.keys()] : Array.isArray(k) ? k : [k];
          return Object.fromEntries(keys.filter((x) => storage.has(x)).map((x) => [x, structuredClone(storage.get(x))]));
        },
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) storage.set(k, structuredClone(v));
        },
        remove: async (k: string | string[]) => {
          for (const x of Array.isArray(k) ? k : [k]) storage.delete(x);
        },
      },
    },
    permissions: {
      contains: async ({ origins }: { origins: string[] }) => origins.every((o) => opts.granted.includes(o)),
      request: async ({ origins }: { origins: string[] }) => {
        opts.granted.push(...origins);
        return true;
      },
    },
    tabs: {
      create: async ({ url }: { url: string }) => {
        const t: FakeTab = { id: nextTab++, url: 'about:blank', status: 'loading', windowId: 1 };
        tabs.set(t.id, t);
        load(t, url);
        return view(t);
      },
      get: async (id: number) => {
        const t = tabs.get(id);
        if (!t) throw new Error('No tab');
        return view(t);
      },
      update: async (id: number, { url }: { url?: string }) => {
        const t = tabs.get(id)!;
        if (url) load(t, url);
        return view(t);
      },
      reload: async (id: number) => {
        const t = tabs.get(id)!;
        load(t, t.url);
      },
      remove: async (id: number) => {
        tabs.delete(id);
        onRemoved.fire(id);
      },
      onUpdated,
      onRemoved,
    },
    windows: {
      create: async ({ url }: { url: string }) => {
        const t = await browser.tabs.create({ url });
        return { id: 99, tabs: [t] };
      },
      remove: async () => undefined,
      update: async () => undefined,
    },
    scripting: {
      executeScript: async ({ target, files }: { target: { tabId: number }; files: string[] }) => {
        const t = tabs.get(target.tabId)!;
        if (!visible(t.url)) throw new Error('Missing host permission for the tab');
        for (const f of files) opts.inject(f, t, connectFrom({ id: EXT_ID, url: t.url, tab: { id: t.id, url: t.url } }));
        return [];
      },
    },
    action: {
      setBadgeText: async ({ text }: { text: string }) => void (badge.text = text),
      setBadgeBackgroundColor: async ({ color }: { color: string }) => void (badge.color = color),
      setTitle: async ({ title }: { title: string }) => void (badge.title = title),
    },
  };

  /** Connect as an extension page (Control Panel). */
  const connectPage = (name: string, path = 'dashboard/index.html') => connectFrom({ id: EXT_ID, url: browser.runtime.getURL(path) })(name);
  /** Connect as a random web page (must be rejected). */
  const connectForeign = (name: string) => connectFrom({ id: 'other-extension', url: 'https://evil.example/' })(name);

  return { browser, tabs, badge, storage, connectPage, connectForeign };
}
