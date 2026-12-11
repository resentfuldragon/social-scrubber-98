import { describe, expect, it } from 'vitest';
import { PlatformError } from '@ss98/shared-types';
import { RpcClient, createPortPair, createProxy, handlersFor, hostAgent, serveRpc } from '../src/index.ts';

describe('port RPC', () => {
  it('round-trips values, structured errors and events', async () => {
    const [a, b] = createPortPair();
    const server = serveRpc(b, {
      add: ([x, y]) => (x as number) + (y as number),
      boom: () => {
        throw new PlatformError('rate_limited', 'slow down', { retryAfterMs: 1234 });
      },
    });
    const client = new RpcClient(a);
    expect(await client.call('add', [2, 3])).toBe(5);
    await expect(client.call('boom')).rejects.toMatchObject({ code: 'rate_limited', retryAfterMs: 1234 });
    await expect(client.call('notAllowed')).rejects.toMatchObject({ code: 'invalid_request' });
    const got: unknown[] = [];
    client.onEvent((e) => got.push(e));
    server.emit({ type: 'hello' });
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual([{ type: 'hello' }]);
  });

  it('rejects pending calls on disconnect and supports cancellation and timeouts', async () => {
    const [a, b] = createPortPair();
    let aborted = false;
    serveRpc(b, {
      slow: (_args, { signal }) =>
        new Promise((resolve) => {
          if (signal.aborted) {
            aborted = true;
            resolve(null);
            return;
          }
          signal.addEventListener('abort', () => {
            aborted = true;
            resolve(null);
          });
        }),
    });
    const client = new RpcClient(a);
    const ac = new AbortController();
    const p = client.call('slow', [], { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'canceled' });
    await new Promise((r) => setTimeout(r, 0));
    expect(aborted).toBe(true);
    await expect(client.call('slow', [], { timeoutMs: 20 })).rejects.toMatchObject({ code: 'page_unavailable' });
    const pending = client.call('slow');
    b.disconnect(); // the page side goes away (navigation / tab closed)
    await expect(pending).rejects.toMatchObject({ code: 'page_unavailable' });
    await expect(client.call('slow')).rejects.toMatchObject({ code: 'page_unavailable' });
  });

  it('exposes only allow-listed methods through typed proxies', async () => {
    const [a, b] = createPortPair();
    const api = { greet: async (n: string) => `hi ${n}`, secret: async () => 'nope' };
    serveRpc(b, handlersFor(api, ['greet']));
    const proxy = createProxy<{ greet(n: string): Promise<string>; secret(): Promise<string> }>(new RpcClient(a), ['greet', 'secret']);
    expect(await proxy.greet('bob')).toBe('hi bob');
    await expect(proxy.secret()).rejects.toMatchObject({ code: 'invalid_request' });
  });

  it('hosts page agents with a hello message and the abort context argument', async () => {
    const [a, b] = createPortPair();
    const seen: unknown[] = [];
    a.onMessage.addListener((m) => seen.push(m));
    hostAgent(b, { echo: (x: never, ctx: never) => [x, typeof (ctx as { signal?: unknown }).signal] }, { platform: 'reddit', url: 'https://old.reddit.com/', heartbeatMs: 5 });
    const client = new RpcClient(a);
    expect(await client.call('echo', ['v'])).toEqual(['v', 'object']);
    await new Promise((r) => setTimeout(r, 15));
    expect(seen[0]).toMatchObject({ kind: 'ss98:hello', platform: 'reddit' });
    expect(seen.some((m) => (m as { kind: string }).kind === 'ss98:hb')).toBe(true);
    a.disconnect();
  });
});
