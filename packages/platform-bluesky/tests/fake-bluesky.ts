/**
 * SIMULATED Bluesky for automated tests:
 *  - FakeAtproto: a fake network answering the public XRPC calls the client
 *    uses, shaped after the official lexicons (resolveHandle, listRecords,
 *    getRecord with RecordNotFound, getPosts, getProfiles, PLC DID documents,
 *    429 + RateLimit-Reset).
 *  - FakeBskyApp: a jsdom bsky.app with the data-testid markers from Bluesky's
 *    open-source web app (postThreadItem-by-<handle>, postDropdownBtn,
 *    postDropdownDeleteBtn, confirmModal/confirmBtn, sonner toasts).
 * Passing tests here does not prove the live services behave identically.
 */
import { JSDOM } from 'jsdom';

export const ME = { handle: 'fixture.bsky.social', did: 'did:plc:abcdefghijklmnopqrstuvwx' };
export const OTHER = { handle: 'friend.bsky.social', did: 'did:plc:zyxwvutsrqponmlkjihgfedc' };
export const PDS = 'https://pds.example.com';

export interface FakePost {
  rkey: string;
  text: string;
  createdAt: string;
  likes: number;
  replyTo?: { did: string; rkey: string };
  deleted?: boolean;
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', ...headers } });
}

export class FakeAtproto {
  posts: FakePost[] = [];
  requests: string[] = [];
  rateLimitNext = 0;
  handles = new Map<string, string>([
    [ME.handle, ME.did],
    [OTHER.handle, OTHER.did],
  ]);

  seed(n: number, start = Date.UTC(2026, 10, 1)): this {
    for (let i = 0; i < n; i++) {
      // TID-like keys that sort by time (newest has the largest key).
      const rkey = `3m${(1_000_000 + i).toString(36)}`;
      const p: FakePost = { rkey, text: `[fixture] bluesky post ${i}`, createdAt: new Date(start + i * 3_600_000).toISOString(), likes: i % 7 };
      if (i % 3 === 1) p.replyTo = { did: OTHER.did, rkey: `3zz${i}` };
      this.posts.push(p);
    }
    return this;
  }

  live(): FakePost[] {
    return this.posts.filter((p) => !p.deleted).sort((a, b) => (a.rkey < b.rkey ? 1 : -1));
  }

  uri(rkey: string, did = ME.did): string {
    return `at://${did}/app.bsky.feed.post/${rkey}`;
  }

  fetch = async (input: string): Promise<Response> => {
    const url = new URL(input);
    this.requests.push(url.host + url.pathname);
    if (this.rateLimitNext > 0) {
      this.rateLimitNext--;
      return json(429, { error: 'RateLimitExceeded' }, { 'ratelimit-reset': String(Math.floor(Date.now() / 1000) + 30) });
    }
    if (url.host === 'public.api.bsky.app' && url.pathname === '/xrpc/com.atproto.identity.resolveHandle') {
      const did = this.handles.get(url.searchParams.get('handle') ?? '');
      return did ? json(200, { did }) : json(400, { error: 'InvalidRequest', message: 'Unable to resolve handle' });
    }
    if (url.host === 'plc.directory') {
      const did = decodeURIComponent(url.pathname.slice(1));
      return json(200, { id: did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: PDS }] });
    }
    if (url.origin === PDS && url.pathname === '/xrpc/com.atproto.repo.listRecords') {
      if (url.searchParams.get('repo') !== ME.did) return json(400, { error: 'RepoNotFound' });
      const limit = Number(url.searchParams.get('limit') ?? 50);
      const cursor = url.searchParams.get('cursor');
      const all = this.live();
      const start = cursor ? all.findIndex((p) => p.rkey < cursor) : 0;
      const page = start < 0 ? [] : all.slice(start, start + limit);
      return json(200, {
        records: page.map((p) => ({
          uri: this.uri(p.rkey),
          cid: `bafy${p.rkey}`,
          value: {
            $type: 'app.bsky.feed.post',
            text: p.text,
            createdAt: p.createdAt,
            ...(p.replyTo ? { reply: { root: { uri: this.uri(p.replyTo.rkey, p.replyTo.did), cid: 'x' }, parent: { uri: this.uri(p.replyTo.rkey, p.replyTo.did), cid: 'x' } } } : {}),
          },
        })),
        ...(page.length === limit ? { cursor: page[page.length - 1]!.rkey } : {}),
      });
    }
    if (url.origin === PDS && url.pathname === '/xrpc/com.atproto.repo.getRecord') {
      const p = this.posts.find((x) => x.rkey === url.searchParams.get('rkey') && !x.deleted);
      return p ? json(200, { uri: this.uri(p.rkey), cid: 'x', value: { text: p.text } }) : json(400, { error: 'RecordNotFound', message: 'Could not locate record' });
    }
    if (url.host === 'public.api.bsky.app' && url.pathname === '/xrpc/app.bsky.feed.getPosts') {
      const uris = url.searchParams.getAll('uris');
      return json(200, { posts: this.posts.filter((p) => !p.deleted && uris.includes(this.uri(p.rkey))).map((p) => ({ uri: this.uri(p.rkey), likeCount: p.likes })) });
    }
    if (url.host === 'public.api.bsky.app' && url.pathname === '/xrpc/app.bsky.actor.getProfiles') {
      const actors = url.searchParams.getAll('actors');
      const known = [...this.handles].filter(([, d]) => actors.includes(d)).map(([h, d]) => ({ did: d, handle: h }));
      return json(200, { profiles: known });
    }
    return json(404, { error: 'NotFound' });
  };
}

export class FakeBskyApp {
  readonly dom: JSDOM;
  url = 'https://bsky.app/';
  signedIn: string | null = ME.handle;
  visible = true;
  errorToast: string | null = null;
  dropDeletes = false;
  clicks: string[] = [];

  readonly net: FakeAtproto;

  constructor(net: FakeAtproto) {
    this.net = net;
    this.dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { url: this.url });
  }

  get document(): Document {
    return this.dom.window.document;
  }

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
    const e = this.document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  load(url: string): string {
    this.url = url;
    this.dom.reconfigure({ url });
    const body = this.document.body;
    while (body.firstChild) body.removeChild(body.firstChild);
    const nav = this.el('nav');
    if (this.signedIn) {
      nav.append(this.el('a', { href: '/', role: 'link', 'aria-label': 'Home' }, 'Home'), this.el('a', { href: `/profile/${this.signedIn}`, role: 'link', 'aria-label': 'Profile' }, 'Profile'));
    } else {
      nav.append(this.el('button', {}, 'Sign in'), this.el('button', {}, 'Create account'));
    }
    body.appendChild(nav);
    const main = this.el('main');
    body.appendChild(main);
    body.appendChild(this.el('ol', { id: 'toasts' }));
    const m = /^\/profile\/([^/]+)\/post\/([^/]+)$/.exec(new URL(url).pathname);
    if (m) {
      const post = this.net.posts.find((p) => p.rkey === m[2] && !p.deleted);
      if (!post) {
        main.appendChild(this.el('div', {}, 'Post not found'));
        return this.url;
      }
      if (post.replyTo) {
        main.appendChild(this.el('a', { 'data-testid': `postThreadItem-by-${OTHER.handle}`, href: `/profile/${OTHER.handle}/post/${post.replyTo.rkey}` }, '[fixture] the parent post'));
      }
      const anchor = this.el('div', { 'data-testid': `postThreadItem-by-${ME.handle}` });
      anchor.appendChild(this.el('div', {}, post.text));
      const btn = this.el('button', { 'data-testid': 'postDropdownBtn', 'aria-label': 'Open post options menu' }, '…');
      btn.addEventListener('click', () => this.openMenu(post.rkey, anchor));
      anchor.appendChild(btn);
      main.appendChild(anchor);
    } else {
      main.appendChild(this.el('div', {}, 'Following feed'));
    }
    return this.url;
  }

  private openMenu(rkey: string, anchor: HTMLElement): void {
    this.clicks.push(`menu:${rkey}`);
    const menu = this.el('div', { role: 'menu' });
    const items: [string, string][] = [
      ['postDropdownTranslateBtn', 'Translate'],
      ['postDropdownCopyTextBtn', 'Copy post text'],
      ['postDropdownDeleteBtn', 'Delete post'],
    ];
    for (const [id, label] of items) {
      const mi = this.el('div', { role: 'menuitem', 'data-testid': id }, label);
      mi.addEventListener('click', () => {
        this.clicks.push(`item:${id}`);
        menu.remove();
        if (id === 'postDropdownDeleteBtn') this.openPrompt(rkey, anchor);
      });
      menu.appendChild(mi);
    }
    setTimeout(() => this.document.body.appendChild(menu), 5);
  }

  private openPrompt(rkey: string, anchor: HTMLElement): void {
    const dlg = this.el('div', { role: 'dialog', 'data-testid': 'confirmModal' });
    dlg.appendChild(this.el('h2', {}, 'Delete this post?'));
    const ok = this.el('button', { 'data-testid': 'confirmBtn' }, 'Delete');
    ok.addEventListener('click', () => {
      this.clicks.push(`confirm:${rkey}`);
      dlg.remove();
      setTimeout(() => {
        const toasts = this.document.getElementById('toasts')!;
        if (this.errorToast) {
          toasts.appendChild(this.el('li', { 'data-sonner-toast': '' }, this.errorToast));
          return;
        }
        if (!this.dropDeletes) this.net.posts.find((p) => p.rkey === rkey)!.deleted = true;
        anchor.remove();
        toasts.appendChild(this.el('li', { 'data-sonner-toast': '' }, 'Post deleted'));
      }, 10);
    });
    dlg.append(ok, this.el('button', {}, 'Cancel'));
    setTimeout(() => this.document.body.appendChild(dlg), 5);
  }

  agentEnv() {
    const self = this;
    return {
      document: this.document,
      location: {
        get href() {
          return self.url;
        },
      },
      isVisible: () => this.visible,
      pollMs: 5,
    };
  }
}
