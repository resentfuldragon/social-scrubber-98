/**
 * Reddit page agent — runs as a content script INSIDE a reddit.com tab.
 *
 * It performs same-origin requests using the user's existing session, exactly
 * like the Reddit website does when the user edits or deletes their own
 * comment. The CSRF "modhash" is fetched and used only inside this agent; it
 * is never returned to the background script, stored, or logged.
 *
 * Only a fixed set of operations is exposed; there is no generic "fetch any
 * URL" method.
 */

export interface RateInfo {
  remaining: number | null;
  resetSeconds: number | null;
  used: number | null;
  retryAfterSeconds: number | null;
}

export interface AgentHttpResult {
  status: number;
  rate: RateInfo;
  /** Reddit API error tuples, e.g. [["RATELIMIT", "you are doing that too much...", "ratelimit"]]. */
  errors: [string, string][];
  networkError: string | null;
}

/**
 * The subset of a Reddit comment (t1) or post (t3) the extension needs.
 * Nothing else crosses the boundary. For posts, `body` holds the self-text.
 */
export interface RawComment {
  kind: 't1' | 't3';
  id: string;
  name: string;
  author: string;
  author_fullname: string | null;
  body: string | null;
  subreddit: string | null;
  created_utc: number | null;
  score: number | null;
  score_hidden: boolean;
  permalink: string | null;
  link_title: string | null;
  link_permalink: string | null;
  parent_id: string | null;
  edited: boolean;
  archived: boolean;
  locked: boolean;
  /** Posts only: title, whether it is a text ("self") post, and the external link for link posts. */
  title: string | null;
  isSelf: boolean | null;
  url: string | null;
}

/** Alias: a comment or a post. */
export type RawThing = RawComment;

export interface WhoAmI extends AgentHttpResult {
  account: { id: string; name: string } | null;
}

export interface ListingResult extends AgentHttpResult {
  after: string | null;
  comments: RawComment[];
}

export interface InfoResult extends AgentHttpResult {
  comments: RawComment[];
}

export interface RedditAgentEnv {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  origin: string;
  now?: () => number;
}

const MODHASH_TTL_MS = 15_000;

function num(v: string | null): number | null {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function rateOf(res: Response | null): RateInfo {
  const h = res?.headers;
  return {
    remaining: num(h?.get('x-ratelimit-remaining') ?? null),
    resetSeconds: num(h?.get('x-ratelimit-reset') ?? null),
    used: num(h?.get('x-ratelimit-used') ?? null),
    retryAfterSeconds: num(h?.get('retry-after') ?? null),
  };
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function toRaw(kind: 't1' | 't3', d: Record<string, unknown>): RawComment {
  const post = kind === 't3';
  return {
    kind,
    id: String(d.id ?? ''),
    name: String(d.name ?? ''),
    author: String(d.author ?? ''),
    author_fullname: str(d.author_fullname),
    body: post ? str(d.selftext) : str(d.body),
    subreddit: str(d.subreddit),
    created_utc: typeof d.created_utc === 'number' ? d.created_utc : null,
    score: typeof d.score === 'number' ? d.score : null,
    score_hidden: d.score_hidden === true,
    permalink: str(d.permalink),
    link_title: str(d.link_title),
    link_permalink: str(d.link_permalink),
    parent_id: str(d.parent_id),
    edited: d.edited !== false && d.edited !== undefined && d.edited !== null,
    archived: d.archived === true,
    locked: d.locked === true,
    title: post ? str(d.title) : null,
    isSelf: post ? d.is_self === true : null,
    url: post && d.is_self !== true ? str(d.url) : null,
  };
}

function commentsOf(json: unknown): { after: string | null; comments: RawComment[] } {
  const data = (json as { data?: { after?: unknown; children?: unknown } } | null)?.data;
  const children = Array.isArray(data?.children) ? (data!.children as { kind?: string; data?: Record<string, unknown> }[]) : [];
  return {
    after: typeof data?.after === 'string' ? data.after : null,
    comments: children.filter((c) => (c?.kind === 't1' || c?.kind === 't3') && c.data).map((c) => toRaw(c.kind as 't1' | 't3', c.data!)),
  };
}

function errorsOf(json: unknown): [string, string][] {
  const errs = (json as { json?: { errors?: unknown } } | null)?.json?.errors;
  if (!Array.isArray(errs)) return [];
  return errs.filter(Array.isArray).map((e) => [String(e[0] ?? 'UNKNOWN'), String(e[1] ?? '')] as [string, string]);
}

const FULLNAME = /^t[13]_[a-z0-9]{1,16}$/i;
/** A post or comment permalink path as Reddit returns it (`/r/sub/comments/<post>/<slug>/[<comment>/]`). */
const PERMALINK = /^\/(?:r|u|user)\/[A-Za-z0-9_-]{1,32}\/comments\/[a-z0-9]{1,16}\/(?:[^/?#]{0,300}\/)?(?:[a-z0-9]{1,16}\/?)?$/i;

/** Error tuple for a 200 answer that is not in the shape Reddit's API uses (e.g. an HTML page). */
const UNEXPECTED: [string, string] = ['UNEXPECTED_RESPONSE', 'Reddit did not answer in the expected format.'];

function isListing(json: unknown): boolean {
  return Array.isArray((json as { data?: { children?: unknown } } | null)?.data?.children);
}
const WHERE = new Set(['comments', 'submitted']);
const USERNAME = /^[A-Za-z0-9_-]{1,32}$/;
const SORTS = new Set(['new', 'top', 'controversial', 'hot']);

export function createRedditAgent(env: RedditAgentEnv) {
  const now = env.now ?? (() => Date.now());
  let me: { id: string; name: string; modhash: string; at: number } | null = null;

  async function request(path: string, init: RequestInit = {}): Promise<{ res: Response | null; json: unknown; base: AgentHttpResult }> {
    const url = new URL(path, env.origin);
    if (url.origin !== new URL(env.origin).origin) throw new Error('Cross-origin request refused.');
    let res: Response | null = null;
    try {
      res = await env.fetch(url.toString(), {
        credentials: 'include',
        cache: 'no-store',
        redirect: 'follow',
        ...init,
        headers: { Accept: 'application/json', ...(init.headers ?? {}) },
      });
    } catch (e) {
      return { res: null, json: null, base: { status: 0, rate: rateOf(null), errors: [], networkError: e instanceof Error ? e.message : 'Network error' } };
    }
    let json: unknown = null;
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('json')) {
      try {
        json = await res.json();
      } catch {
        json = null;
      }
    }
    return { res, json, base: { status: res.status, rate: rateOf(res), errors: errorsOf(json), networkError: null } };
  }

  async function whoamiInternal(): Promise<{ result: WhoAmI; modhash: string | null }> {
    const { json, base } = await request('/api/me.json?raw_json=1');
    const d = (json as { data?: Record<string, unknown> } | null)?.data;
    const name = str(d?.name);
    const id = str(d?.id);
    const modhash = str(d?.modhash);
    const account = name && id ? { id: `t2_${id}`, name } : null;
    me = account && modhash ? { ...account, modhash, at: now() } : null;
    return { result: { ...base, account }, modhash: account ? modhash : null };
  }

  /** Fresh identity check + CSRF token, immediately before a write. */
  async function authorize(expectedAccountId: string): Promise<{ ok: true; modhash: string } | { ok: false; result: AgentHttpResult }> {
    const cached = me && now() - me.at < MODHASH_TTL_MS ? me : null;
    let modhash = cached?.modhash ?? null;
    let id = cached?.id ?? null;
    if (!cached) {
      const w = await whoamiInternal();
      if (w.result.networkError || w.result.status !== 200) return { ok: false, result: w.result };
      modhash = w.modhash;
      id = w.result.account?.id ?? null;
    }
    if (!id || !modhash) return { ok: false, result: { status: 401, rate: rateOf(null), errors: [['USER_REQUIRED', 'Not signed in.']], networkError: null } };
    if (id !== expectedAccountId) return { ok: false, result: { status: 409, rate: rateOf(null), errors: [['ACCOUNT_MISMATCH', 'Signed-in account changed.']], networkError: null } };
    return { ok: true, modhash };
  }

  /** A 403 on a write usually means the session ended or changed; find out which. */
  async function explainForbidden(base: AgentHttpResult, expectedAccountId: string): Promise<AgentHttpResult> {
    if (base.status !== 403) return base;
    me = null;
    const w = await whoamiInternal();
    if (!w.result.account) return { ...base, errors: [['USER_REQUIRED', 'Not signed in.'], ...base.errors] };
    if (w.result.account.id !== expectedAccountId) return { ...base, errors: [['ACCOUNT_MISMATCH', 'Signed-in account changed.'], ...base.errors] };
    return base;
  }

  function form(fields: Record<string, string>): RequestInit {
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    };
  }

  return {
    async whoami(): Promise<WhoAmI> {
      return (await whoamiInternal()).result;
    },

    /** `where`: "comments" (your comments) or "submitted" (your posts). */
    async listing(username: string, where: string, sort: string, after: string | null): Promise<ListingResult> {
      if (!USERNAME.test(username)) throw new Error('Invalid username.');
      if (!WHERE.has(where)) throw new Error('Invalid listing.');
      if (!SORTS.has(sort)) throw new Error('Invalid sort.');
      if (after !== null && !FULLNAME.test(after)) throw new Error('Invalid cursor.');
      const q = new URLSearchParams({ limit: '100', sort, raw_json: '1' });
      if (sort === 'top' || sort === 'controversial') q.set('t', 'all');
      if (after) q.set('after', after);
      const { json, base } = await request(`/user/${encodeURIComponent(username)}/${where}.json?${q}`);
      if (base.status === 200 && !isListing(json)) return { ...base, errors: [UNEXPECTED], after: null, comments: [] };
      return { ...base, ...commentsOf(json) };
    },

    async info(fullnames: string[]): Promise<InfoResult> {
      const ids = fullnames.filter((f) => FULLNAME.test(f)).slice(0, 100);
      if (!ids.length) return { status: 200, rate: rateOf(null), errors: [], networkError: null, comments: [] };
      const { json, base } = await request(`/api/info.json?raw_json=1&id=${ids.join(',')}`);
      if (base.status === 200 && !isListing(json)) return { ...base, errors: [UNEXPECTED], comments: [] };
      return { ...base, comments: commentsOf(json).comments };
    },

    /**
     * One post or comment, read from its own page (`<permalink>.json`). Used to
     * verify when Reddit refuses /api/info. Returns the item if Reddit lists it.
     */
    async thing(fullname: string, permalink: string): Promise<InfoResult> {
      if (!FULLNAME.test(fullname)) throw new Error('Invalid id.');
      const path = String(permalink).replace(/^https:\/\/(?:www|old)\.reddit\.com(?=\/)/, '');
      if (!PERMALINK.test(path)) throw new Error('Invalid permalink.');
      const { json, base } = await request(`${path.endsWith('/') ? path : `${path}/`}.json?raw_json=1&limit=1&depth=1`);
      if (base.status !== 200) return { ...base, comments: [] };
      // [post listing, comment listing]
      const listing = Array.isArray(json) ? (fullname.startsWith('t3_') ? json[0] : json[1]) : null;
      if (!isListing(listing)) return { ...base, errors: [UNEXPECTED], comments: [] };
      return { ...base, comments: commentsOf(listing).comments.filter((c) => c.name.toLowerCase() === fullname.toLowerCase()) };
    },

    async edit(fullname: string, text: string, expectedAccountId: string): Promise<AgentHttpResult> {
      if (!FULLNAME.test(fullname)) throw new Error('Invalid comment id.');
      if (typeof text !== 'string' || !text.trim() || text.length > 10_000) throw new Error('Invalid replacement text.');
      const auth = await authorize(expectedAccountId);
      if (!auth.ok) return auth.result;
      const { json, base } = await request('/api/editusertext', form({ api_type: 'json', thing_id: fullname, text, uh: auth.modhash }));
      // With api_type=json Reddit always answers {"json": {"errors": [...], ...}}; anything else is not an acknowledgement.
      if (base.status === 200 && typeof (json as { json?: unknown } | null)?.json !== 'object') return { ...base, errors: [UNEXPECTED] };
      return explainForbidden(base, expectedAccountId);
    },

    async del(fullname: string, expectedAccountId: string): Promise<AgentHttpResult> {
      if (!FULLNAME.test(fullname)) throw new Error('Invalid comment id.');
      const auth = await authorize(expectedAccountId);
      if (!auth.ok) return auth.result;
      const { json, base } = await request('/api/del', form({ id: fullname, uh: auth.modhash }));
      // Reddit answers a deletion with a JSON object (usually {}).
      if (base.status === 200 && (json === null || typeof json !== 'object')) return { ...base, errors: [UNEXPECTED] };
      return explainForbidden(base, expectedAccountId);
    },
  };
}

export type RedditAgent = ReturnType<typeof createRedditAgent>;

export const REDDIT_AGENT_METHODS = ['whoami', 'listing', 'info', 'thing', 'edit', 'del'] as const;
