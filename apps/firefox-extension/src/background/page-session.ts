/**
 * Firefox implementation of PageSession: a "worker" tab (or window) on the
 * platform's own site, signed in with the user's existing session, with the
 * platform's page agent injected on demand via scripting.executeScript.
 *
 * Nothing is injected into pages the user did not ask Social Scrubber 98 to
 * open, and the agent only runs while the extension is working.
 */
import { type EnsureReadyOptions, type PageInfo, type PageSession, type PortLike, RpcClient } from '@ss98/browser-bridge';
import { PlatformError } from '@ss98/shared-types';
import type { AgentPortRouter } from './agent-router.ts';

export interface FirefoxPageSessionConfig {
  platform: string;
  /** Script file (relative to the extension root) that hosts the page agent. */
  agentFile: string;
  /** Host permission match patterns this platform needs. */
  hostPermissions: string[];
  /** Hostnames where the agent may be injected. */
  agentHosts: string[];
  router: AgentPortRouter;
}

const LOAD_TIMEOUT_MS = 45_000;
const AGENT_TIMEOUT_MS = 15_000;
const REDIRECT_GRACE_MS = 15_000;

function abortable(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PlatformError('canceled', 'Canceled.');
}

export class FirefoxPageSession implements PageSession {
  readonly platform: string;
  private tabId: number | null = null;
  private windowId: number | null = null;
  private ownsTab = false;
  private client: RpcClient | null = null;

  constructor(private readonly cfg: FirefoxPageSessionConfig) {
    this.platform = cfg.platform;
    browser.tabs.onRemoved.addListener((tabId) => {
      if (tabId === this.tabId) {
        this.tabId = null;
        this.windowId = null;
        this.ownsTab = false;
        this.client = null;
        cfg.router.forget(tabId);
      }
    });
  }

  private accessible(url: string | undefined): boolean {
    if (!url) return false;
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && this.cfg.agentHosts.includes(u.hostname);
    } catch {
      return false;
    }
  }

  private async assertPermission(): Promise<void> {
    const ok = await browser.permissions.contains({ origins: this.cfg.hostPermissions });
    if (!ok) {
      throw new PlatformError('permission_required', `Social Scrubber 98 needs site access for ${this.cfg.agentHosts.join(', ')}. Use "Grant Access…" in the Control Panel.`);
    }
  }

  private async tab(): Promise<browser.tabs.Tab | null> {
    if (this.tabId === null) return null;
    try {
      return await browser.tabs.get(this.tabId);
    } catch {
      this.tabId = null;
      return null;
    }
  }

  /** Wait until the tab finished loading, following client-side redirects onto a permitted host. */
  private async waitForLoad(tabId: number, signal?: AbortSignal): Promise<browser.tabs.Tab> {
    const start = Date.now();
    let accessibleSince: number | null = null;
    for (;;) {
      abortable(signal);
      const tab = await browser.tabs.get(tabId);
      const done = tab.status === 'complete';
      if (done && this.accessible(tab.url)) {
        // Small settle time so late redirects are not missed.
        accessibleSince ??= Date.now();
        if (Date.now() - accessibleSince > 400) return tab;
      } else accessibleSince = null;
      // A page outside our permissions (e.g. the sign-in page) after the grace period.
      if (done && !tab.url && Date.now() - start > REDIRECT_GRACE_MS) return tab;
      if (Date.now() - start > LOAD_TIMEOUT_MS) {
        if (done) return tab;
        throw new PlatformError('page_unavailable', 'The page took too long to load.');
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  private async connectAgent(tab: browser.tabs.Tab, signal?: AbortSignal): Promise<PageInfo> {
    if (!this.accessible(tab.url)) {
      this.client = null;
      return { url: tab.url ?? null, accessible: false, agentReady: false };
    }
    if (this.client && !this.client.isDisconnected) return { url: tab.url ?? null, accessible: true, agentReady: true };
    const wait = this.cfg.router.waitFor(tab.id!, this.platform, AGENT_TIMEOUT_MS, signal);
    try {
      await browser.scripting.executeScript({ target: { tabId: tab.id! }, files: [this.cfg.agentFile] });
    } catch (e) {
      throw new PlatformError('page_unavailable', `Could not start the page helper: ${e instanceof Error ? e.message : String(e)}`);
    }
    const port = await wait;
    abortable(signal);
    if (!port) throw new PlatformError('page_unavailable', 'The page helper did not respond.');
    this.attach(port);
    return { url: tab.url ?? null, accessible: true, agentReady: true };
  }

  private attach(port: PortLike): void {
    const client = new RpcClient(port);
    this.client = client;
    port.onDisconnect.addListener(() => {
      if (this.client === client) this.client = null;
    });
  }

  async ensureReady(opts: EnsureReadyOptions): Promise<PageInfo> {
    await this.assertPermission();
    abortable(opts.signal);
    let tab = await this.tab();
    if (tab) {
      const reusable = this.accessible(tab.url) && (opts.reusePrefixes ?? []).some((p) => tab!.url!.startsWith(p));
      if (reusable) {
        if (tab.status !== 'complete') tab = await this.waitForLoad(tab.id!, opts.signal);
        return this.connectAgent(tab, opts.signal);
      }
      return this.navigate(opts.url, opts.signal);
    }
    if (opts.visible) {
      // Dynamic pages stop loading in hidden tabs, so use a separate window the user can keep visible.
      const win = await browser.windows.create({ url: opts.url, focused: true, width: 1100, height: 820 });
      this.windowId = win.id ?? null;
      this.tabId = win.tabs?.[0]?.id ?? null;
    } else {
      const created = await browser.tabs.create({ url: opts.url, active: false });
      this.tabId = created.id ?? null;
    }
    this.ownsTab = true;
    if (this.tabId === null) throw new PlatformError('page_unavailable', 'Could not open a browser tab.');
    tab = await this.waitForLoad(this.tabId, opts.signal);
    return this.connectAgent(tab, opts.signal);
  }

  /** Start a navigation and wait for the NEW document (never the old one that is unloading). */
  private async navigateAndWait(start: (tabId: number) => Promise<unknown>, signal?: AbortSignal): Promise<PageInfo> {
    const tabId = this.tabId!;
    this.client?.close();
    this.client = null;
    this.cfg.router.forget(tabId);
    const sawLoading = new Promise<void>((resolve) => {
      const listener = (id: number, info: browser.tabs._OnUpdatedChangeInfo): void => {
        if (id === tabId && info.status === 'loading') {
          browser.tabs.onUpdated.removeListener(listener);
          clearTimeout(t);
          resolve();
        }
      };
      const t = setTimeout(() => {
        browser.tabs.onUpdated.removeListener(listener);
        resolve();
      }, 5000);
      browser.tabs.onUpdated.addListener(listener);
    });
    await start(tabId);
    await sawLoading;
    const tab = await this.waitForLoad(tabId, signal);
    return this.connectAgent(tab, signal);
  }

  async navigate(url: string, signal?: AbortSignal): Promise<PageInfo> {
    if (this.tabId === null) return this.ensureReady({ url, signal });
    return this.navigateAndWait((id) => browser.tabs.update(id, { url }), signal);
  }

  async reload(signal?: AbortSignal): Promise<PageInfo> {
    if (this.tabId === null) throw new PlatformError('page_unavailable', 'The worker tab was closed.');
    return this.navigateAndWait((id) => browser.tabs.reload(id, { bypassCache: true }), signal);
  }

  async call<T>(method: string, args: unknown[] = [], opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<T> {
    const c = this.client;
    if (!c || c.isDisconnected) throw new PlatformError('page_unavailable', 'The platform page is not connected (it may have been closed or navigated).');
    return c.call<T>(method, args, opts);
  }

  async info(): Promise<PageInfo | null> {
    const tab = await this.tab();
    if (!tab) return null;
    return { url: tab.url ?? null, accessible: this.accessible(tab.url), agentReady: !!this.client && !this.client.isDisconnected };
  }

  async release(): Promise<void> {
    const tabId = this.tabId;
    this.client?.close();
    this.client = null;
    if (tabId !== null && this.ownsTab) {
      try {
        if (this.windowId !== null) await browser.windows.remove(this.windowId);
        else await browser.tabs.remove(tabId);
      } catch {
        /* already closed */
      }
    }
    this.tabId = null;
    this.windowId = null;
    this.ownsTab = false;
  }
}
