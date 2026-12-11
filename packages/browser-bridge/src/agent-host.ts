/**
 * Helpers for the page-agent side (content script). Platform agents are
 * plain objects of async methods; `hostAgent` exposes them on a port with a
 * hello message and a heartbeat so the background knows the agent is alive.
 */
import { type Handler, type PortLike, serveRpc } from './rpc.ts';
import { AGENT_VERSION, type AgentHello } from './page-session.ts';

export interface AgentMethods {
  [method: string]: (...args: never[]) => unknown;
}

export interface HostAgentOptions {
  platform: string;
  url: string;
  heartbeatMs?: number;
}

/**
 * Agent methods receive their declared arguments followed by `{ signal }` so
 * long DOM waits can be canceled.
 */
export function hostAgent(port: PortLike, agent: AgentMethods, opts: HostAgentOptions): { dispose(): void } {
  const handlers: Record<string, Handler> = {};
  for (const [name, fn] of Object.entries(agent)) {
    handlers[name] = (args, ctx) => (fn as (...a: unknown[]) => unknown)(...args, { signal: ctx.signal });
  }
  const server = serveRpc(port, handlers);
  const hello: AgentHello = { kind: 'ss98:hello', platform: opts.platform, url: opts.url, agentVersion: AGENT_VERSION };
  port.postMessage(hello);
  const hb = setInterval(() => {
    try {
      port.postMessage({ kind: 'ss98:hb' });
    } catch {
      clearInterval(hb);
    }
  }, opts.heartbeatMs ?? 10_000);
  port.onDisconnect.addListener(() => clearInterval(hb));
  return {
    dispose() {
      clearInterval(hb);
      server.dispose();
    },
  };
}

/** Extract the trailing `{ signal }` context argument agents receive. */
export function signalFrom(args: unknown[]): AbortSignal | undefined {
  const last = args[args.length - 1] as { signal?: unknown } | undefined;
  return last && typeof last === 'object' && last.signal instanceof AbortSignal ? last.signal : undefined;
}
