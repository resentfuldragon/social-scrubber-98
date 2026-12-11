/** Small, dependency-free helpers shared by the core modules. */

export interface Clock {
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

export function isoNow(clock: Clock = systemClock): string {
  return new Date(clock.now()).toISOString();
}

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/** Abortable sleep. Rejects with an AbortError when the signal fires. */
export const sleep: Sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = (): void => {
      clearTimeout(t);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

export function abortError(): Error {
  const e = new Error('Aborted');
  e.name = 'AbortError';
  return e;
}

export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Sortable, collision-resistant identifier: `<prefix>_<time36><random>`. */
export function newId(prefix: string, clock: Clock = systemClock): string {
  return `${prefix}_${clock.now().toString(36).padStart(9, '0')}${randomHex(5)}`;
}

export { hashString } from '@ss98/shared-types';

const MAX_TEXT = 40_000;
// Control characters except tab/newline, plus bidi overrides that can disguise text.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;

/** Normalise externally retrieved text before it is stored or displayed. */
export function sanitizeText(text: string | null | undefined, max = MAX_TEXT): string | null {
  if (text === null || text === undefined) return null;
  let t = String(text).replace(/\r\n?/g, '\n').replace(UNSAFE_CHARS, '');
  if (t.length > max) t = t.slice(0, max);
  return t;
}

export function preview(text: string | null, max = 120): string | null {
  if (text === null) return null;
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/**
 * Returns the URL only if it is http(s) and its host is in (or a subdomain of) the allow-list.
 * Used before rendering any externally supplied link.
 */
export function safeUrl(url: string | null | undefined, allowedHosts: readonly string[]): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    const ok = allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
    return ok ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Any http(s) URL (used for the external link of a Reddit link post, which can
 * point anywhere). Other schemes such as javascript: are rejected.
 */
export function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Hosts whose links may appear in the UI and archives. */
export const LINK_HOSTS: readonly string[] = ['reddit.com', 'redd.it', 'youtube.com', 'youtu.be', 'google.com', 'x.com', 'twitter.com'];

/** Mask an account label for logs: `u/example` → `u/ex***`, `jane@x.com` → `ja***@x.com`. */
export function maskAccount(label: string): string {
  const at = label.indexOf('@');
  if (at > 0) return `${label.slice(0, Math.min(2, at))}***${label.slice(at)}`;
  const m = /^(u\/)?(.*)$/.exec(label);
  const prefix = m?.[1] ?? '';
  const name = m?.[2] ?? label;
  return `${prefix}${name.slice(0, 2)}***`;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Simple promise-chain mutex. */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
