import { AGENT_PORT_PREFIX, type AgentHello, type PortLike } from '@ss98/browser-bridge';

type Waiter = { tabId: number; platform: string; resolve(p: PortLike): void };

/**
 * Receives page-agent connections (content scripts) and hands each one to the
 * PageSession that is waiting for that tab. Registered synchronously at
 * background start-up so no connection is missed.
 */
export class AgentPortRouter {
  private readonly waiters: Waiter[] = [];
  private readonly latest = new Map<number, { platform: string; port: PortLike }>();

  /** Returns true when the port was an agent port (handled here). */
  accept(port: browser.runtime.Port): boolean {
    if (!port.name.startsWith(AGENT_PORT_PREFIX)) return false;
    const platform = port.name.slice(AGENT_PORT_PREFIX.length);
    const tabId = port.sender?.tab?.id;
    // Only content scripts of this extension, running in a tab, may register as agents.
    if (port.sender?.id !== browser.runtime.id || tabId === undefined) {
      port.disconnect();
      return true;
    }
    const like = port as unknown as PortLike;
    // Wait for the agent's hello before handing the port over.
    const onHello = (m: unknown): void => {
      const hello = m as Partial<AgentHello>;
      if (hello?.kind !== 'ss98:hello') return;
      port.onMessage.removeListener(onHello);
      if (hello.platform !== platform) {
        port.disconnect();
        return;
      }
      this.latest.set(tabId, { platform, port: like });
      port.onDisconnect.addListener(() => {
        if (this.latest.get(tabId)?.port === like) this.latest.delete(tabId);
      });
      const idx = this.waiters.findIndex((w) => w.tabId === tabId && w.platform === platform);
      if (idx >= 0) {
        const [w] = this.waiters.splice(idx, 1);
        w!.resolve(like);
      }
    };
    port.onMessage.addListener(onHello);
    return true;
  }

  /** Wait for an agent from a tab. Resolves immediately if a live one already connected. */
  waitFor(tabId: number, platform: string, timeoutMs: number, signal?: AbortSignal): Promise<PortLike | null> {
    const existing = this.latest.get(tabId);
    if (existing && existing.platform === platform) return Promise.resolve(existing.port);
    return new Promise((resolve) => {
      const w: Waiter = {
        tabId,
        platform,
        resolve: (p) => {
          clearTimeout(t);
          resolve(p);
        },
      };
      const t = setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve(null);
      }, timeoutMs);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve(null);
      });
      this.waiters.push(w);
    });
  }

  forget(tabId: number): void {
    this.latest.delete(tabId);
  }
}
