/**
 * Minimal request/response RPC over a message port.
 *
 * Works with any object shaped like `browser.runtime.Port` (Firefox and
 * Chromium extensions), an in-memory channel (tests, dev harness), and later
 * an Electron IPC or Native Messaging adapter.
 */
import { PlatformError, type SerializedError, deserializeError, serializeError } from '@ss98/shared-types';

export interface PortLike {
  postMessage(message: unknown): void;
  onMessage: { addListener(fn: (message: unknown) => void): void; removeListener(fn: (message: unknown) => void): void };
  onDisconnect: { addListener(fn: () => void): void; removeListener?(fn: () => void): void };
  disconnect(): void;
}

export interface RpcRequest {
  kind: 'ss98:req';
  id: number;
  method: string;
  args: unknown[];
}

export type RpcResponse = { kind: 'ss98:res'; id: number; ok: true; value: unknown } | { kind: 'ss98:res'; id: number; ok: false; error: SerializedError };

export interface RpcCancel {
  kind: 'ss98:cancel';
  id: number;
}

export interface RpcEvent<E = unknown> {
  kind: 'ss98:evt';
  event: E;
}

export interface RpcHeartbeat {
  kind: 'ss98:hb';
}

export type RpcMessage = RpcRequest | RpcResponse | RpcCancel | RpcEvent | RpcHeartbeat;

export function isRpcMessage(m: unknown): m is RpcMessage {
  return typeof m === 'object' && m !== null && typeof (m as { kind?: unknown }).kind === 'string' && (m as { kind: string }).kind.startsWith('ss98:');
}

export type Handler = (args: unknown[], ctx: { signal: AbortSignal }) => unknown;

export interface ServeOptions {
  /** Called for every event-less message the server does not understand. */
  onUnknown?: (m: unknown) => void;
}

/**
 * Serve handlers on a port. Only methods present in `handlers` can be called;
 * everything else is rejected, so a port can never be used to reach other code.
 */
export function serveRpc(port: PortLike, handlers: Readonly<Record<string, Handler>>, opts: ServeOptions = {}): { dispose(): void; emit(event: unknown): void } {
  const inflight = new Map<number, AbortController>();
  const onMessage = (m: unknown): void => {
    if (!isRpcMessage(m)) {
      opts.onUnknown?.(m);
      return;
    }
    if (m.kind === 'ss98:cancel') {
      inflight.get(m.id)?.abort();
      return;
    }
    if (m.kind !== 'ss98:req') return;
    const { id, method, args } = m;
    const reply = (r: RpcResponse): void => {
      inflight.delete(id);
      try {
        port.postMessage(r);
      } catch {
        /* port closed */
      }
    };
    if (typeof id !== 'number' || typeof method !== 'string' || !Array.isArray(args) || !Object.prototype.hasOwnProperty.call(handlers, method)) {
      reply({ kind: 'ss98:res', id, ok: false, error: new PlatformError('invalid_request', `Unknown method "${String(method)}".`).toJSON() });
      return;
    }
    const ac = new AbortController();
    inflight.set(id, ac);
    Promise.resolve()
      .then(() => handlers[method]!(args, { signal: ac.signal }))
      .then(
        (value) => reply({ kind: 'ss98:res', id, ok: true, value: value === undefined ? null : value }),
        (err) => reply({ kind: 'ss98:res', id, ok: false, error: serializeError(err) }),
      );
  };
  const onDisconnect = (): void => {
    for (const ac of inflight.values()) ac.abort();
    inflight.clear();
  };
  port.onMessage.addListener(onMessage);
  port.onDisconnect.addListener(onDisconnect);
  return {
    dispose() {
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener?.(onDisconnect);
    },
    emit(event: unknown) {
      try {
        port.postMessage({ kind: 'ss98:evt', event } satisfies RpcEvent);
      } catch {
        /* port closed */
      }
    },
  };
}

export interface CallOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export class RpcClient {
  private nextId = 1;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; cleanup(): void }>();
  private readonly eventListeners = new Set<(e: unknown) => void>();
  private disconnected = false;
  private readonly onMessage = (m: unknown): void => {
    if (!isRpcMessage(m)) return;
    if (m.kind === 'ss98:evt') {
      for (const l of this.eventListeners) l(m.event);
      return;
    }
    if (m.kind !== 'ss98:res') return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    p.cleanup();
    if (m.ok) p.resolve(m.value);
    else p.reject(deserializeError(m.error));
  };
  private readonly onDisconnect = (): void => {
    this.disconnected = true;
    for (const [, p] of this.pending) {
      p.cleanup();
      p.reject(new PlatformError('page_unavailable', 'The connection was closed (page navigated, reloaded or closed).'));
    }
    this.pending.clear();
  };

  constructor(private readonly port: PortLike) {
    port.onMessage.addListener(this.onMessage);
    port.onDisconnect.addListener(this.onDisconnect);
  }

  get isDisconnected(): boolean {
    return this.disconnected;
  }

  onEvent(fn: (e: unknown) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  call<T>(method: string, args: unknown[] = [], opts: CallOptions = {}): Promise<T> {
    if (this.disconnected) return Promise.reject(new PlatformError('page_unavailable', 'Not connected.'));
    if (opts.signal?.aborted) return Promise.reject(new PlatformError('canceled', 'Canceled.'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      const onAbort = (): void => {
        this.pending.delete(id);
        cleanup();
        try {
          this.port.postMessage({ kind: 'ss98:cancel', id } satisfies RpcCancel);
        } catch {
          /* ignore */
        }
        reject(new PlatformError('canceled', 'Canceled.'));
      };
      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
      };
      if (opts.timeoutMs) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          cleanup();
          try {
            this.port.postMessage({ kind: 'ss98:cancel', id } satisfies RpcCancel);
          } catch {
            /* ignore */
          }
          reject(new PlatformError('page_unavailable', `The page did not respond within ${Math.round(opts.timeoutMs! / 1000)}s (${method}).`));
        }, opts.timeoutMs);
      }
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, cleanup });
      try {
        this.port.postMessage({ kind: 'ss98:req', id, method, args } satisfies RpcRequest);
      } catch (e) {
        this.pending.delete(id);
        cleanup();
        reject(new PlatformError('page_unavailable', 'Could not send message to the page.', { cause: e }));
      }
    });
  }

  dispose(): void {
    this.port.onMessage.removeListener(this.onMessage);
    this.port.onDisconnect.removeListener?.(this.onDisconnect);
  }

  /** Disconnect locally; pending calls are rejected (a port's own onDisconnect does not fire). */
  close(): void {
    try {
      this.port.disconnect();
    } catch {
      /* already closed */
    }
    this.onDisconnect();
    this.dispose();
  }
}

/** Build a typed proxy whose methods forward to `client.call`. */
export function createProxy<T extends object>(client: RpcClient, methods: readonly (keyof T & string)[], opts: CallOptions = {}): T {
  const out: Record<string, unknown> = {};
  for (const m of methods) out[m] = (...args: unknown[]) => client.call(m, args, opts);
  return out as T;
}

/** Expose an object's methods (allow-listed) as RPC handlers. */
export function handlersFor<T extends object>(target: T, methods: readonly (keyof T & string)[]): Record<string, Handler> {
  const out: Record<string, Handler> = {};
  for (const m of methods) {
    const fn = target[m];
    if (typeof fn !== 'function') throw new Error(`Method ${m} is not a function.`);
    out[m] = (args) => (fn as (...a: unknown[]) => unknown).apply(target, args);
  }
  return out;
}

/** Connected pair of in-memory ports (tests and the development harness). */
export function createPortPair(): [PortLike, PortLike] {
  type L = (m: unknown) => void;
  const make = () => ({ msg: new Set<L>(), disc: new Set<() => void>(), closed: false });
  const a = make();
  const b = make();
  const port = (self: ReturnType<typeof make>, other: ReturnType<typeof make>): PortLike => ({
    postMessage(m) {
      if (self.closed) throw new Error('Port closed');
      const copy = structuredClone(m);
      queueMicrotask(() => {
        if (!other.closed) for (const l of other.msg) l(copy);
      });
    },
    onMessage: { addListener: (fn) => self.msg.add(fn), removeListener: (fn) => self.msg.delete(fn) },
    onDisconnect: { addListener: (fn) => self.disc.add(fn), removeListener: (fn) => self.disc.delete(fn) },
    disconnect() {
      if (self.closed) return;
      self.closed = true;
      other.closed = true;
      queueMicrotask(() => {
        for (const l of other.disc) l();
      });
    },
  });
  return [port(a, b), port(b, a)];
}
