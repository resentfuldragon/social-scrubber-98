/**
 * Browser interaction abstraction.
 *
 * A PageSession represents one platform page (a "worker page") opened in the
 * user's own browser, signed in with the user's own session, with a small
 * page agent running inside it. Platform adapters drive the page through this
 * interface and never see cookies or tokens.
 *
 * Implementations:
 *  - Firefox: worker tab + content-script agent over runtime.Port (apps/firefox-extension).
 *  - Chromium (future): same shape with chrome.* APIs.
 *  - Desktop (future): an extension relay over Native Messaging, or a
 *    Playwright page where the platform permits automation.
 */

export interface PageInfo {
  /** Current URL, or null when the page is outside the permissions granted to the extension. */
  url: string | null;
  /** True when the page is on a permitted host and the agent can run there. */
  accessible: boolean;
  /** Agent connected and responding. */
  agentReady: boolean;
}

export interface EnsureReadyOptions {
  /** URL to open when no suitable worker page exists. */
  url: string;
  /**
   * Existing worker pages whose URL starts with one of these prefixes are
   * reused instead of navigating.
   */
  reusePrefixes?: string[];
  /** Keep the page visible (open in its own focused window). */
  visible?: boolean;
  signal?: AbortSignal;
}

export interface PageSession {
  readonly platform: string;
  ensureReady(opts: EnsureReadyOptions): Promise<PageInfo>;
  navigate(url: string, signal?: AbortSignal): Promise<PageInfo>;
  reload(signal?: AbortSignal): Promise<PageInfo>;
  call<T>(method: string, args?: unknown[], opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<T>;
  info(): Promise<PageInfo | null>;
  /** Close the worker page if this session opened it. */
  release(): Promise<void>;
}

/** Message the agent sends right after connecting. */
export interface AgentHello {
  kind: 'ss98:hello';
  platform: string;
  url: string;
  agentVersion: number;
}

export const AGENT_PORT_PREFIX = 'ss98-agent:';
export const CONTROL_PORT_NAME = 'ss98-control';
export const AGENT_VERSION = 1;
