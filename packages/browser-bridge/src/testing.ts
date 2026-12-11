/**
 * TEST UTILITY: an in-process PageSession that hosts an agent object
 * directly. "Reload" and "navigate" recreate the agent from a factory, which
 * lets adapter tests exercise the same reload-and-verify flows used against
 * real pages. Never used in production builds.
 */
import { PlatformError } from '@ss98/shared-types';
import type { EnsureReadyOptions, PageInfo, PageSession } from './page-session.ts';

export type AgentObject = Record<string, (...args: never[]) => unknown>;

export class InProcessPageSession implements PageSession {
  private agent: AgentObject | null = null;
  url: string | null = null;
  accessible = true;
  readonly log: string[] = [];

  constructor(
    readonly platform: string,
    private readonly factory: (url: string) => { agent: AgentObject | null; url: string | null; accessible: boolean },
  ) {}

  private load(url: string): PageInfo {
    const r = this.factory(url);
    this.agent = r.agent;
    this.url = r.url;
    this.accessible = r.accessible;
    return { url: this.url, accessible: this.accessible, agentReady: !!this.agent };
  }

  async ensureReady(opts: EnsureReadyOptions): Promise<PageInfo> {
    this.log.push(`ensureReady ${opts.url}`);
    if (this.agent && this.url && (opts.reusePrefixes ?? []).some((p) => this.url!.startsWith(p))) {
      return { url: this.url, accessible: true, agentReady: true };
    }
    return this.load(opts.url);
  }

  async navigate(url: string): Promise<PageInfo> {
    this.log.push(`navigate ${url}`);
    return this.load(url);
  }

  async reload(): Promise<PageInfo> {
    this.log.push('reload');
    return this.load(this.url ?? 'about:blank');
  }

  async call<T>(method: string, args: unknown[] = [], opts: { signal?: AbortSignal } = {}): Promise<T> {
    if (!this.agent) throw new PlatformError('page_unavailable', 'No agent on this page.');
    const fn = this.agent[method];
    if (!fn) throw new PlatformError('invalid_request', `Unknown method ${method}`);
    if (opts.signal?.aborted) throw new PlatformError('canceled', 'Canceled.');
    // Mirror the structured-clone boundary of real message passing.
    const signal = opts.signal ?? new AbortController().signal;
    const res = await (fn as (...a: unknown[]) => unknown)(...structuredClone(args), { signal });
    return structuredClone(res) as T;
  }

  async info(): Promise<PageInfo | null> {
    return this.url ? { url: this.url, accessible: this.accessible, agentReady: !!this.agent } : null;
  }

  async release(): Promise<void> {
    this.agent = null;
  }
}
