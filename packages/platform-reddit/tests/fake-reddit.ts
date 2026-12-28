/**
 * SIMULATED Reddit server for automated tests. It models the behaviour the
 * adapter relies on (session cookie → /api/me.json with modhash, listings with
 * `after` cursors and a ~1000 item cap, /api/info, /api/editusertext,
 * /api/del, rate-limit headers). It is NOT evidence that the live site
 * behaves identically; see docs/PLATFORM-INTEGRATION.md for live-test status.
 */

export interface FakeComment {
  id: string;
  author: string;
  body: string;
  subreddit: string;
  created_utc: number;
  score: number;
  parent_id: string;
  archived?: boolean;
  deleted?: boolean;
  /** Posts (t3). `body` is the self-text; link posts have `url` and an empty body. */
  post?: { title: string; isSelf: boolean; url: string | null };
}

export class FakeReddit {
  user: { id: string; name: string; modhash: string } | null = { id: 'abc123', name: 'fixture_user', modhash: 'mh-secret-1' };
  comments: FakeComment[] = [];
  requests: { method: string; path: string; body?: string }[] = [];
  rateRemaining = 100;
  /** Fail the next N requests matching a predicate. */
  failNext: { match: (path: string) => boolean; status: number; body?: unknown; times: number }[] = [];
  listingCap = 1000;
  /** Answer /api/info with HTTP 403 (as some live sessions do). */
  infoForbidden = false;
  /** Answer the next N requests matching a predicate with a 200 HTML page instead of JSON. */
  htmlNext: { match: (path: string) => boolean; times: number }[] = [];

  seed(n: number, opts: { author?: string; start?: number } = {}): this {
    for (let i = 0; i < n; i++) {
      this.comments.push({
        id: `c${i.toString(36)}`,
        author: opts.author ?? 'fixture_user',
        body: `[fixture] reddit comment number ${i}`,
        subreddit: ['retrobattlestations', 'vintagecomputing', 'pics'][i % 3]!,
        created_utc: (opts.start ?? 1_700_000_000) - i * 3600,
        score: (i * 13) % 40,
        parent_id: i % 2 ? `t1_p${i}` : `t3_l${i}`,
      });
    }
    return this;
  }

  private json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
    this.rateRemaining = Math.max(0, this.rateRemaining - 1);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-ratelimit-remaining': String(this.rateRemaining), 'x-ratelimit-reset': '300', 'x-ratelimit-used': '1', ...extra },
    });
  }

  seedPosts(n: number, opts: { author?: string; start?: number } = {}): this {
    for (let i = 0; i < n; i++) {
      const link = i % 3 === 2;
      this.comments.push({
        id: `p${i.toString(36)}`,
        author: opts.author ?? 'fixture_user',
        body: link ? '' : `[fixture] text post body ${i}`,
        subreddit: ['retrobattlestations', 'pics'][i % 2]!,
        created_utc: (opts.start ?? 1_700_000_000) - i * 7200 - 1800,
        score: (i * 7) % 30,
        parent_id: '',
        post: { title: `[fixture] Post ${i}`, isSelf: !link, url: link ? `https://example.com/link/${i}` : null },
      });
    }
    return this;
  }

  private kindOf(c: FakeComment): 't1' | 't3' {
    return c.post ? 't3' : 't1';
  }

  private toThing(c: FakeComment) {
    if (c.post) {
      return {
        kind: 't3',
        data: {
          id: c.id,
          name: `t3_${c.id}`,
          author: c.deleted ? '[deleted]' : c.author,
          title: c.post.title,
          selftext: c.deleted ? '[deleted]' : c.body,
          is_self: c.post.isSelf,
          url: c.post.isSelf ? `https://www.reddit.com/r/${c.subreddit}/comments/${c.id}/x/` : c.post.url,
          subreddit: c.subreddit,
          created_utc: c.created_utc,
          score: c.score,
          score_hidden: false,
          permalink: `/r/${c.subreddit}/comments/${c.id}/x/`,
          edited: false,
          archived: !!c.archived,
          locked: false,
          num_comments: 3,
        },
      };
    }
    return {
      kind: 't1',
      data: {
        id: c.id,
        name: `t1_${c.id}`,
        author: c.deleted ? '[deleted]' : c.author,
        author_fullname: c.deleted ? null : `t2_${c.author}`,
        body: c.deleted ? '[deleted]' : c.body,
        subreddit: c.subreddit,
        created_utc: c.created_utc,
        score: c.score,
        score_hidden: false,
        permalink: `/r/${c.subreddit}/comments/x/_/${c.id}/`,
        link_title: `Thread in ${c.subreddit}`,
        parent_id: c.parent_id,
        edited: false,
        archived: !!c.archived,
        locked: false,
        // Fields the agent must not forward:
        author_flair_text: 'secret flair',
        all_awardings: [],
      },
    };
  }

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? init.body : undefined;
    this.requests.push({ method, path: url.pathname + url.search, body });
    const fail = this.failNext.find((f) => f.times > 0 && f.match(url.pathname));
    if (fail) {
      fail.times--;
      return this.json(fail.status, fail.body ?? { error: fail.status });
    }
    const html = this.htmlNext.find((f) => f.times > 0 && f.match(url.pathname));
    if (html) {
      html.times--;
      return new Response('<!DOCTYPE html><html><body>Something went wrong</body></html>', { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } });
    }
    // A post or comment page as JSON: [post listing, comment listing].
    const page = /^\/r\/[^/]+\/comments\/([^/]+)\/[^/]*\/(?:([^/]+)\/)?\.json$/.exec(url.pathname);
    if (page) {
      const listing = (things: FakeComment[]) => ({ kind: 'Listing', data: { after: null, children: things.map((c) => this.toThing(c)) } });
      if (page[2]) {
        const c = this.comments.find((x) => !x.post && x.id === page[2]);
        return this.json(200, [listing([]), listing(c ? [c] : [])]);
      }
      const p = this.comments.find((x) => x.post && x.id === page[1]);
      return this.json(200, [listing(p ? [p] : []), listing([])]);
    }
    if (url.pathname === '/api/me.json') {
      if (!this.user) return this.json(200, {});
      return this.json(200, { kind: 't2', data: { id: this.user.id, name: this.user.name, modhash: this.user.modhash } });
    }
    const listing = /^\/user\/([^/]+)\/(comments|submitted)\.json$/.exec(url.pathname);
    if (listing) {
      const name = decodeURIComponent(listing[1]!);
      const kind = listing[2] === 'submitted' ? 't3' : 't1';
      const sort = url.searchParams.get('sort') ?? 'new';
      let mine = this.comments.filter((c) => c.author.toLowerCase() === name.toLowerCase() && !c.deleted && this.kindOf(c) === kind);
      mine = sort === 'top' ? [...mine].sort((a, b) => b.score - a.score) : [...mine].sort((a, b) => b.created_utc - a.created_utc);
      mine = mine.slice(0, this.listingCap);
      const after = url.searchParams.get('after');
      const start = after ? mine.findIndex((c) => `${kind}_${c.id}` === after) + 1 : 0;
      const page = mine.slice(start, start + 100);
      const nextAfter = start + 100 < mine.length ? `${kind}_${page[page.length - 1]!.id}` : null;
      return this.json(200, { kind: 'Listing', data: { after: nextAfter, children: page.map((c) => this.toThing(c)) } });
    }
    if (url.pathname === '/api/info.json') {
      if (this.infoForbidden) return this.json(403, { message: 'Forbidden', error: 403 });
      const ids = (url.searchParams.get('id') ?? '').split(',');
      const found = this.comments.filter((c) => ids.includes(`${this.kindOf(c)}_${c.id}`));
      return this.json(200, { kind: 'Listing', data: { after: null, children: found.map((c) => this.toThing(c)) } });
    }
    if (method === 'POST' && (url.pathname === '/api/del' || url.pathname === '/api/editusertext')) {
      const form = new URLSearchParams(body ?? '');
      if (!this.user) return this.json(403, { message: 'Forbidden', error: 403 });
      if (form.get('uh') !== this.user.modhash) return this.json(403, { json: { errors: [['BAD_CSRF', 'bad modhash']] } });
      const full = form.get('id') ?? form.get('thing_id') ?? '';
      const c = this.comments.find((x) => `${this.kindOf(x)}_${x.id}` === full);
      if (url.pathname === '/api/del') {
        if (c && c.author === this.user.name) c.deleted = true;
        return this.json(200, {});
      }
      if (!c || c.author !== this.user.name) return this.json(200, { json: { errors: [['NOT_AUTHOR', 'not yours', 'thing_id']] } });
      if (c.archived) return this.json(200, { json: { errors: [['TOO_OLD', "that's a piece of history now", 'parent']] } });
      if (c.post && !c.post.isSelf) return this.json(200, { json: { errors: [['NOT_EDITABLE', 'link posts cannot be edited', 'thing_id']] } });
      c.body = form.get('text') ?? '';
      return this.json(200, { json: { errors: [], data: { things: [this.toThing(c)] } } });
    }
    return this.json(404, { error: 404 });
  };
}
