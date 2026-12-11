/**
 * SIMULATED x.com for automated tests. It models the publicly known markers
 * the agent relies on (data-testid="tweet", "cellInnerDiv", "caret",
 * "confirmationSheetConfirm", "toast", "AppTabBar_Profile_Link", time[datetime]
 * status links), a virtualised timeline that recycles cells while scrolling,
 * conversation threads (parent shown above a reply), reposts and a pinned
 * post. It is NOT a copy of X's markup and does not prove the live site
 * behaves the same way.
 */
import { JSDOM } from 'jsdom';

export interface FakeTweet {
  id: string;
  author: string;
  text: string;
  at: Date;
  likes: number;
  /** For replies: the post being answered. */
  parent?: { id: string; author: string; text: string };
  /** Show "Replying to" instead of the parent (e.g. parent unavailable). */
  replyingToOnly?: boolean;
  /** A repost by the signed-in user of someone else's post. */
  repostOf?: string;
  pinned?: boolean;
  deleted?: boolean;
}

const MENU_WORDS: Record<string, { del: string; pin: string; reply: string }> = {
  en: { del: 'Delete', pin: 'Pin to your profile', reply: 'Change who can reply' },
  fr: { del: 'Supprimer', pin: 'Épingler à votre profil', reply: 'Modifier qui peut répondre' },
  xx: { del: 'Zzzap', pin: 'Pinz', reply: 'Replyz' },
};

export class FakeX {
  readonly dom: JSDOM;
  account: { handle: string; name: string } | null = { handle: 'fixture_user', name: 'Fixture Person' };
  tweets: FakeTweet[] = [];
  url = 'https://x.com/home';
  visible = true;
  lang = 'en';
  /** Cells rendered at once (virtualisation window) and how many load per scroll. */
  windowSize = 10;
  step = 5;
  private offset = 0;
  private cells: { kind: 'tweet' | 'sep'; tweet?: FakeTweet; asParent?: boolean }[] = [];
  dropDeletes: (t: FakeTweet) => boolean = () => false;
  errorToast: string | null = null;
  clicks: string[] = [];

  constructor() {
    this.dom = new JSDOM('<!DOCTYPE html><html lang="en"><body></body></html>', { url: this.url });
  }

  get document(): Document {
    return this.dom.window.document;
  }

  /** Signed-in user's posts and replies plus a few reposts. */
  seed(n: number, start = Date.UTC(2026, 9, 1)): this {
    for (let i = 0; i < n; i++) {
      const at = new Date(start - i * 3_600_000 * 5);
      const t: FakeTweet = { id: String(1_800_000_000_000_000_000n + BigInt(i)), author: this.account!.handle, text: `[fixture] x post number ${i}`, at, likes: i * 3 };
      if (i % 3 === 1) t.parent = { id: String(1_700_000_000_000_000_000n + BigInt(i)), author: `someone${i % 4}`, text: `[fixture] someone else's post ${i}` };
      if (i % 10 === 7) {
        t.parent = undefined;
        t.replyingToOnly = true;
      }
      if (i === 0) t.pinned = true;
      this.tweets.push(t);
      if (i % 8 === 5) {
        this.tweets.push({ id: String(1_600_000_000_000_000_000n + BigInt(i)), author: 'famous_account', text: '[fixture] reposted', at, likes: 999, repostOf: 'famous_account' });
      }
    }
    return this;
  }

  isReply(t: FakeTweet): boolean {
    return !!t.parent || !!t.replyingToOnly;
  }

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
    const e = this.document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  private chrome(): HTMLElement {
    const body = this.document.body;
    while (body.firstChild) body.removeChild(body.firstChild);
    this.document.documentElement.setAttribute('lang', this.lang);
    const nav = this.el('nav');
    if (this.account) {
      nav.appendChild(this.el('a', { 'data-testid': 'AppTabBar_Profile_Link', href: `/${this.account.handle}`, 'aria-label': 'Profile' }, 'Profile'));
      const sw = this.el('div', { 'data-testid': 'SideNav_AccountSwitcher_Button', role: 'button' });
      sw.append(this.el('span', {}, this.account.name), this.el('span', {}, `@${this.account.handle}`));
      nav.appendChild(sw);
    }
    body.appendChild(nav);
    const main = this.el('main', { 'data-testid': 'primaryColumn' });
    body.appendChild(main);
    body.appendChild(this.el('div', { 'data-testid': 'toast', role: 'status', id: 'toast' }));
    return main;
  }

  private article(t: FakeTweet, opts: { asParent?: boolean; social?: string } = {}): HTMLElement {
    const author = opts.asParent ? t.parent!.author : t.repostOf ?? t.author;
    const id = opts.asParent ? t.parent!.id : t.id;
    const text = opts.asParent ? t.parent!.text : t.text;
    const art = this.el('article', { 'data-testid': 'tweet', role: 'article', tabindex: '0' });
    if (opts.social) art.appendChild(this.el('div', { 'data-testid': 'socialContext' }, opts.social));
    const name = this.el('div', { 'data-testid': 'User-Name' });
    name.append(this.el('a', { href: `/${author}` }, author === this.account?.handle ? this.account.name : author), this.el('a', { href: `/${author}` }, `@${author}`));
    const tl = this.el('a', { href: `/${author}/status/${id}` });
    tl.appendChild(this.el('time', { datetime: t.at.toISOString() }, 'Oct 1'));
    name.appendChild(tl);
    art.appendChild(name);
    const caret = this.el('button', { 'data-testid': 'caret', 'aria-label': 'More', 'aria-haspopup': 'menu' }, '...');
    caret.addEventListener('click', () => this.openMenu(art, author, id));
    art.appendChild(caret);
    if (!opts.asParent && t.replyingToOnly) {
      const r = this.el('div', {}, 'Replying to ');
      r.appendChild(this.el('a', { href: '/deleted_user' }, '@deleted_user'));
      art.appendChild(r);
    }
    const body = this.el('div', { 'data-testid': 'tweetText', lang: 'en' });
    body.appendChild(this.el('span', {}, text));
    art.appendChild(body);
    art.appendChild(this.el('div', { role: 'group', 'aria-label': `2 replies, 1 repost, ${opts.asParent ? 5 : t.likes} likes, 100 views` }));
    return art;
  }

  private cell(child: HTMLElement | null): HTMLElement {
    const c = this.el('div', { 'data-testid': 'cellInnerDiv' });
    const inner = this.el('div');
    if (child) inner.appendChild(child);
    c.appendChild(inner);
    return c;
  }

  private buildCells(): void {
    const live = this.tweets.filter((t) => !t.deleted).sort((a, b) => (a.pinned ? -1 : b.pinned ? 1 : b.at.getTime() - a.at.getTime()));
    this.cells = [];
    for (const t of live) {
      if (t.parent) this.cells.push({ kind: 'tweet', tweet: t, asParent: true });
      this.cells.push({ kind: 'tweet', tweet: t });
      this.cells.push({ kind: 'sep' });
    }
  }

  private renderTimeline(): void {
    const main = this.document.querySelector('[data-testid="primaryColumn"]')!;
    let list = this.document.getElementById('timeline');
    if (!list) {
      list = this.el('section', { id: 'timeline', 'aria-label': 'Profile timelines' });
      main.appendChild(list);
    }
    while (list.firstChild) list.removeChild(list.firstChild);
    for (const c of this.cells.slice(this.offset, this.offset + this.windowSize)) {
      if (c.kind === 'sep') {
        list.appendChild(this.cell(null));
        continue;
      }
      const t = c.tweet!;
      const social = t.repostOf ? 'You reposted' : t.pinned && !c.asParent ? 'Pinned' : undefined;
      list.appendChild(this.cell(this.article(t, { asParent: c.asParent, social })));
    }
  }

  /** Navigate (full page load). */
  load(url: string): string {
    const u = new URL(url);
    if (!this.account && u.pathname !== '/i/flow/login') u.pathname = '/i/flow/login';
    this.url = u.toString();
    this.dom.reconfigure({ url: this.url });
    this.offset = 0;
    const main = this.chrome();
    if (!this.account) {
      main.append(this.el('h1', {}, 'Sign in to X'), this.el('button', { 'data-testid': 'loginButton' }, 'Sign in'));
      return this.url;
    }
    const status = /^\/([^/]+)\/status\/(\d+)/.exec(u.pathname);
    if (status) {
      const t = this.tweets.find((x) => x.id === status[2] && !x.repostOf);
      if (!t || t.deleted) {
        main.appendChild(this.el('div', { 'data-testid': 'error-detail' }, "Hmm...this page doesn't exist. Try searching for something else."));
        return this.url;
      }
      if (t.parent) main.appendChild(this.cell(this.article(t, { asParent: true })));
      main.appendChild(this.cell(this.article(t)));
      return this.url;
    }
    if (/^\/[^/]+\/with_replies$/.test(u.pathname)) {
      this.buildCells();
      this.renderTimeline();
      return this.url;
    }
    main.appendChild(this.el('div', {}, 'Home timeline'));
    return this.url;
  }

  private openMenu(art: HTMLElement, author: string, id: string): void {
    this.clicks.push(`caret:${id}`);
    const words = MENU_WORDS[this.lang] ?? MENU_WORDS.en!;
    const menu = this.el('div', { role: 'menu', 'data-testid': 'Dropdown' });
    const items = author === this.account?.handle ? [words.del, words.pin, words.reply] : [`Follow @${author}`, 'Mute', 'Report post'];
    for (const label of items) {
      const mi = this.el('div', { role: 'menuitem', tabindex: '0' }, label);
      mi.addEventListener('click', () => {
        this.clicks.push(`menu:${label}`);
        menu.remove();
        if (label === words.del) this.openConfirm(art, id);
      });
      menu.appendChild(mi);
    }
    setTimeout(() => this.document.body.appendChild(menu), 5);
  }

  private openConfirm(art: HTMLElement, id: string): void {
    const dlg = this.el('div', { role: 'alertdialog', 'data-testid': 'confirmationSheetDialog' });
    dlg.appendChild(this.el('h1', {}, 'Delete post?'));
    const ok = this.el('button', { 'data-testid': 'confirmationSheetConfirm' }, 'Delete');
    const cancel = this.el('button', { 'data-testid': 'confirmationSheetCancel' }, 'Cancel');
    ok.addEventListener('click', () => {
      this.clicks.push(`confirm:${id}`);
      dlg.remove();
      setTimeout(() => {
        const toast = this.document.getElementById('toast')!;
        if (this.errorToast) {
          toast.textContent = this.errorToast;
          return;
        }
        const t = this.tweets.find((x) => x.id === id)!;
        if (!this.dropDeletes(t)) t.deleted = true;
        art.closest('[data-testid="cellInnerDiv"]')?.remove();
        toast.textContent = 'Your post was deleted';
      }, 10);
    });
    dlg.append(ok, cancel);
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
      scrollStep: () => {
        setTimeout(() => {
          if (this.offset + this.windowSize < this.cells.length) {
            this.offset = Math.min(this.offset + this.step, Math.max(0, this.cells.length - this.windowSize));
            this.renderTimeline();
          }
        }, 5);
      },
      pollMs: 5,
    };
  }
}
