import { API_METHODS, type ScrubberApi, type ServiceEvent } from '@ss98/core';
import { CONTROL_PORT_NAME, type PortLike, RpcClient } from '@ss98/browser-bridge';
import { PlatformError } from '@ss98/shared-types';

export type ClientEvent = ServiceEvent | { type: 'connection'; connected: boolean } | { type: 'fatal'; message: string };

/** Returns a port to the background (overridable by the development harness). */
export type PortFactory = () => PortLike;

export const defaultPortFactory: PortFactory = () => browser.runtime.connect({ name: CONTROL_PORT_NAME }) as unknown as PortLike;

/**
 * Typed client for the background ScrubberService. Re-connects automatically
 * if Firefox restarts the background page.
 */
export class ControlClient {
  readonly api: ScrubberApi;
  private rpc: RpcClient | null = null;
  private ready: Promise<void>;
  private readonly listeners = new Set<(e: ClientEvent) => void>();
  private retry = 0;

  constructor(private readonly factory: PortFactory = defaultPortFactory) {
    this.ready = this.connect();
    const api: Record<string, unknown> = {};
    for (const m of API_METHODS) api[m] = (...args: unknown[]) => this.call(m, args);
    this.api = api as unknown as ScrubberApi;
  }

  on(fn: (e: ClientEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: ClientEvent): void {
    for (const l of this.listeners) l(e);
  }

  private connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      let port: PortLike;
      try {
        port = this.factory();
      } catch (e) {
        reject(e);
        return;
      }
      const rpc = new RpcClient(port);
      this.rpc = rpc;
      const timer = setTimeout(() => reject(new PlatformError('page_unavailable', 'The Social Scrubber 98 background service did not respond.')), 15_000);
      rpc.onEvent((ev) => {
        const e = ev as ClientEvent | { type: 'ready' };
        if (e.type === 'ready') {
          clearTimeout(timer);
          this.retry = 0;
          resolve();
          this.emit({ type: 'connection', connected: true });
          return;
        }
        this.emit(e as ClientEvent);
      });
      port.onDisconnect.addListener(() => {
        if (this.rpc !== rpc) return;
        this.rpc = null;
        this.emit({ type: 'connection', connected: false });
        const delay = Math.min(5000, 250 * 2 ** this.retry++);
        this.ready = new Promise((r) => setTimeout(r, delay)).then(() => this.connect());
        this.ready.catch(() => undefined);
      });
    });
  }

  async call<T>(method: string, args: unknown[]): Promise<T> {
    await this.ready;
    if (!this.rpc) {
      await this.ready;
    }
    return this.rpc!.call<T>(method, args);
  }
}

export function errorMessage(e: unknown): string {
  return PlatformError.from(e).message;
}
