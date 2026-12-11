/**
 * Read-only AT Protocol client. Every call is a public, unauthenticated GET:
 *   - identity: com.atproto.identity.resolveHandle (AppView), DID document (PLC / did:web)
 *   - your repository: com.atproto.repo.listRecords / getRecord (your PDS)
 *   - enrichment: app.bsky.feed.getPosts (like counts), app.bsky.actor.getProfiles (handles)
 * The servers allow cross-origin requests (CORS *), so no extra host permission is needed.
 * No credentials are ever sent.
 */
import { PlatformError } from '@ss98/shared-types';
import { PLC_DIRECTORY, PUBLIC_APPVIEW } from './descriptor.ts';

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface PostRecordValue {
  text?: unknown;
  createdAt?: unknown;
  reply?: { root?: { uri?: unknown }; parent?: { uri?: unknown } };
  embed?: { $type?: unknown };
}

export interface RepoRecord {
  uri: string;
  cid: string;
  value: PostRecordValue;
}

export interface AtprotoClientOptions {
  fetch: FetchFn;
  appView?: string;
  plcDirectory?: string;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Self-imposed spacing between API requests. */
  minRequestIntervalMs?: number;
}

const DID = /^did:(plc:[a-z2-7]{24}|web:[a-zA-Z0-9.-]+(%3A\d+)?)$/;
const HANDLE = /^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
const RKEY = /^[A-Za-z0-9._:~-]{1,512}$/;

export function isDid(s: string): boolean {
  return DID.test(s);
}

export function isHandle(s: string): boolean {
  return HANDLE.test(s) && s.length <= 253;
}

export function isRkey(s: string): boolean {
  return RKEY.test(s) && s !== '.' && s !== '..';
}

/** at://did/collection/rkey → parts */
export function parseAtUri(uri: string): { did: string; collection: string; rkey: string } | null {
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(uri);
  return m ? { did: m[1]!, collection: m[2]!, rkey: m[3]! } : null;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new PlatformError('canceled', 'Canceled.'));
      return;
    }
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new PlatformError('canceled', 'Canceled.'));
      },
      { once: true },
    );
  });

export class AtprotoClient {
  private readonly appView: string;
  private readonly plc: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private lastRequestAt = 0;
  private readonly pdsCache = new Map<string, { pds: string; at: number }>();
  private readonly handleCache = new Map<string, { did: string; at: number }>();
  private readonly profileCache = new Map<string, string>();

  constructor(private readonly opts: AtprotoClientOptions) {
    this.appView = opts.appView ?? PUBLIC_APPVIEW;
    this.plc = opts.plcDirectory ?? PLC_DIRECTORY;
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? defaultSleep;
  }

  private async get(url: string, signal?: AbortSignal): Promise<{ status: number; json: Record<string, unknown> | null }> {
    const min = this.opts.minRequestIntervalMs ?? 250;
    const since = this.now() - this.lastRequestAt;
    if (since < min) await this.sleep(min - since, signal);
    this.lastRequestAt = this.now();
    let res: Response;
    try {
      res = await this.opts.fetch(url, { method: 'GET', credentials: 'omit', cache: 'no-store', headers: { Accept: 'application/json' }, signal });
    } catch (e) {
      if (signal?.aborted) throw new PlatformError('canceled', 'Canceled.');
      throw new PlatformError('network', `Could not reach ${new URL(url).host}: ${e instanceof Error ? e.message : 'network error'}`);
    }
    let json: Record<string, unknown> | null = null;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      json = null;
    }
    if (res.status === 429) {
      const reset = Number(res.headers.get('ratelimit-reset'));
      const retry = Number.isFinite(reset) && reset > 0 ? Math.max(5_000, reset * 1000 - this.now()) : 60_000;
      throw new PlatformError('rate_limited', 'Bluesky rate limit reached.', { retryAfterMs: retry });
    }
    if (res.status >= 500) throw new PlatformError('network', `Bluesky server error (HTTP ${res.status}).`);
    return { status: res.status, json };
  }

  private xrpcError(r: { status: number; json: Record<string, unknown> | null }, what: string): PlatformError {
    const code = typeof r.json?.error === 'string' ? r.json.error : `HTTP ${r.status}`;
    const msg = typeof r.json?.message === 'string' ? `: ${r.json.message}` : '';
    if (code === 'AccountTakedown' || code === 'RepoTakendown' || code === 'RepoDeactivated' || code === 'RepoSuspended') {
      return new PlatformError('forbidden', `Your Bluesky account is not available (${code}).`);
    }
    return new PlatformError('unexpected_platform', `Unexpected response while ${what} (${code}${msg}).`);
  }

  /** Handle → DID (cached for 10 minutes; handles can change, DIDs do not). */
  async resolveHandle(handle: string, signal?: AbortSignal): Promise<string> {
    if (isDid(handle)) return handle;
    const h = handle.replace(/^@/, '').toLowerCase();
    if (!isHandle(h)) throw new PlatformError('unexpected_platform', `"${handle}" is not a valid Bluesky handle.`);
    const cached = this.handleCache.get(h);
    if (cached && this.now() - cached.at < 600_000) return cached.did;
    const r = await this.get(`${this.appView}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(h)}`, signal);
    const did = r.json?.did;
    if (r.status !== 200 || typeof did !== 'string' || !isDid(did)) throw this.xrpcError(r, 'resolving your handle');
    this.handleCache.set(h, { did, at: this.now() });
    return did;
  }

  /** DID → PDS endpoint from the DID document. */
  async resolvePds(did: string, signal?: AbortSignal): Promise<string> {
    if (!isDid(did)) throw new PlatformError('unexpected_platform', 'Invalid DID.');
    const cached = this.pdsCache.get(did);
    if (cached && this.now() - cached.at < 600_000) return cached.pds;
    const url = did.startsWith('did:plc:') ? `${this.plc}/${did}` : `https://${decodeURIComponent(did.slice('did:web:'.length))}/.well-known/did.json`;
    const r = await this.get(url, signal);
    const services = Array.isArray(r.json?.service) ? (r.json!.service as { id?: unknown; type?: unknown; serviceEndpoint?: unknown }[]) : [];
    const svc = services.find((s) => s.type === 'AtprotoPersonalDataServer' || (typeof s.id === 'string' && s.id.endsWith('#atproto_pds')));
    const endpoint = typeof svc?.serviceEndpoint === 'string' ? svc.serviceEndpoint : null;
    let pds: string | null = null;
    try {
      const u = endpoint ? new URL(endpoint) : null;
      pds = u && u.protocol === 'https:' ? u.origin : null;
    } catch {
      pds = null;
    }
    if (r.status !== 200 || !pds) throw new PlatformError('unexpected_platform', 'Could not find your Bluesky server (PDS) in your DID document.');
    this.pdsCache.set(did, { pds, at: this.now() });
    return pds;
  }

  async listPosts(pds: string, did: string, cursor: string | null, signal?: AbortSignal): Promise<{ records: RepoRecord[]; cursor: string | null }> {
    const q = new URLSearchParams({ repo: did, collection: 'app.bsky.feed.post', limit: '100' });
    if (cursor) q.set('cursor', cursor);
    const r = await this.get(`${pds}/xrpc/com.atproto.repo.listRecords?${q}`, signal);
    if (r.status !== 200 || !Array.isArray(r.json?.records)) throw this.xrpcError(r, 'reading your posts');
    const records = (r.json!.records as RepoRecord[]).filter((x) => typeof x?.uri === 'string' && typeof x?.cid === 'string' && x.value && typeof x.value === 'object');
    const next = typeof r.json!.cursor === 'string' && r.json!.cursor ? (r.json!.cursor as string) : null;
    return { records, cursor: records.length ? next : null };
  }

  /** Does the post still exist in the repository? */
  async postExists(pds: string, did: string, rkey: string, signal?: AbortSignal): Promise<boolean> {
    if (!isRkey(rkey)) throw new PlatformError('invalid_request', 'Invalid record key.');
    const q = new URLSearchParams({ repo: did, collection: 'app.bsky.feed.post', rkey });
    const r = await this.get(`${pds}/xrpc/com.atproto.repo.getRecord?${q}`, signal);
    if (r.status === 200 && r.json?.uri) return true;
    if (r.json?.error === 'RecordNotFound' || r.status === 404) return false;
    throw this.xrpcError(r, 'verifying a post');
  }

  /** Like counts for up to 25 post URIs at a time (best effort). */
  async likeCounts(uris: string[], signal?: AbortSignal): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (let i = 0; i < uris.length; i += 25) {
      const q = new URLSearchParams();
      for (const u of uris.slice(i, i + 25)) q.append('uris', u);
      const r = await this.get(`${this.appView}/xrpc/app.bsky.feed.getPosts?${q}`, signal);
      if (r.status !== 200 || !Array.isArray(r.json?.posts)) continue;
      for (const p of r.json!.posts as { uri?: unknown; likeCount?: unknown }[]) {
        if (typeof p.uri === 'string' && typeof p.likeCount === 'number') out.set(p.uri, p.likeCount);
      }
    }
    return out;
  }

  /** Handles for up to 25 DIDs at a time (cached; best effort). */
  async handles(dids: string[], signal?: AbortSignal): Promise<Map<string, string>> {
    const missing = [...new Set(dids)].filter((d) => isDid(d) && !this.profileCache.has(d));
    for (let i = 0; i < missing.length; i += 25) {
      const q = new URLSearchParams();
      for (const d of missing.slice(i, i + 25)) q.append('actors', d);
      const r = await this.get(`${this.appView}/xrpc/app.bsky.actor.getProfiles?${q}`, signal);
      if (r.status !== 200 || !Array.isArray(r.json?.profiles)) continue;
      for (const p of r.json!.profiles as { did?: unknown; handle?: unknown }[]) {
        if (typeof p.did === 'string' && typeof p.handle === 'string') this.profileCache.set(p.did, p.handle);
      }
    }
    return new Map(dids.filter((d) => this.profileCache.has(d)).map((d) => [d, this.profileCache.get(d)!]));
  }
}
