/**
 * X page agent: runs as a content script INSIDE an x.com tab the extension
 * opened. It reads the user's own "Posts & replies" timeline and deletes a
 * post from its own page with X's "More → Delete → Delete" buttons.
 *
 * It never reads cookies or tokens and never calls X's internal APIs. Markup
 * is located through X's stable `data-testid` attributes and ARIA roles; when
 * the expected structure is missing it reports an error instead of guessing.
 */

export interface XItem {
  id: string;
  author: string;
  text: string;
  createdAt: string | null;
  isReply: boolean;
  replyTo: string | null;
  likes: number | null;
  pinned: boolean;
  hasMedia: boolean;
}

export interface XStatus {
  url: string;
  page: 'home' | 'profile' | 'status' | 'login' | 'other';
  signedIn: 'yes' | 'no' | 'unknown';
  account: { handle: string; name: string | null } | null;
  visible: boolean;
  lang: string | null;
}

export interface XAgentError {
  error: 'account_mismatch' | 'signed_out' | 'hidden' | 'unexpected' | 'page_error' | 'rate_limited' | 'not_owner';
  message: string;
}

export interface XAgentEnv {
  document: Document;
  location: { href: string };
  isVisible: () => boolean;
  /** Scroll the timeline down by roughly one screen (never jump to the end: X recycles off-screen posts). */
  scrollStep: () => void;
  now?: () => number;
  pollMs?: number;
}

/** "Delete" in the languages recognised for the post menu. */
const DELETE_WORDS = /^(delete|löschen|supprimer|eliminar|elimina|excluir|verwijderen|usuń|sil|slet|radera|slett|poista|smazat|удалить|削除|삭제|删除|刪除)$/i;
const DELETED_TEXT = /(doesn['’]t exist|does not exist|was deleted|has been deleted|is unavailable|no longer available)/i;
const ERROR_TOAST = /(something went wrong|try again|couldn['’]t|could not|failed)/i;
const RATE_TOAST = /(rate limit|too many|over the (daily )?limit|try again later)/i;

function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/** Visible text of a tweet body, keeping line breaks and emoji (rendered as <img alt>). */
function tweetText(el: Element | null): string {
  if (!el) return '';
  let out = '';
  const walk = (n: Node): void => {
    if (n.nodeType === 3) out += n.textContent ?? '';
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (e.tagName === 'BR') out += '\n';
      else if (e.tagName === 'IMG') out += e.getAttribute('alt') ?? '';
      else e.childNodes.forEach(walk);
    }
  };
  el.childNodes.forEach(walk);
  return out.replace(/[ \t]+\n/g, '\n').trim();
}

function parseCount(s: string): number | null {
  const m = /^([\d.,]+)\s*([KkMm])?$/.exec(s.trim());
  if (!m) return null;
  let n = Number(m[1]!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  if (m[2]) n *= m[2].toLowerCase() === 'k' ? 1_000 : 1_000_000;
  return Math.round(n);
}

export function createXAgent(env: XAgentEnv) {
  const doc = env.document;
  const now = env.now ?? (() => Date.now());
  const pollMs = env.pollMs ?? 250;
  const reported = new Set<string>();
  /**
   * Every own post seen since the page loaded. X's timeline is virtualised:
   * posts are removed from the page once scrolled away, so items are recorded
   * the moment they render. `tentative` marks items seen only at the very top
   * of the rendered window, where the post above (that would make it a reply)
   * may already have been recycled.
   */
  const cache = new Map<string, { item: XItem; tentative: boolean; firstSeen: number }>();
  let harvests = 0;

  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        return;
      }
      const t = setTimeout(resolve, ms);
      signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        },
        { once: true },
      );
    });

  async function until<T>(fn: () => T | null | undefined | false, timeoutMs: number, signal?: AbortSignal): Promise<T | null> {
    const deadline = now() + timeoutMs;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (now() >= deadline) return null;
      await wait(pollMs, signal);
    }
  }

  function account(): XStatus['account'] {
    const link = doc.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const href = link?.getAttribute('href') ?? '';
    const m = /^\/([A-Za-z0-9_]{1,30})\/?$/.exec(href);
    if (!m) return null;
    const handle = m[1]!;
    const sw = doc.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    const raw = norm(sw?.textContent);
    const name = raw ? norm(raw.replace(new RegExp(`@${handle}`, 'i'), '')) || null : null;
    return { handle, name };
  }

  function pageKind(url: string): XStatus['page'] {
    try {
      const p = new URL(url).pathname;
      if (/^\/(i\/flow\/login|login|i\/flow\/signup)/.test(p)) return 'login';
      if (p === '/home') return 'home';
      if (/^\/[^/]+\/status\/\d+/.test(p)) return 'status';
      if (/^\/[^/]+(\/with_replies)?\/?$/.test(p)) return 'profile';
    } catch {
      /* fall through */
    }
    return 'other';
  }

  function status(): XStatus {
    const url = env.location.href;
    const acct = account();
    const page = pageKind(url);
    const signedOut = !acct && (page === 'login' || !!doc.querySelector('[data-testid="loginButton"], a[href="/login"], a[href="/i/flow/login"]'));
    return {
      url,
      page,
      signedIn: acct ? 'yes' : signedOut ? 'no' : 'unknown',
      account: acct,
      visible: env.isVisible(),
      lang: doc.documentElement.getAttribute('lang'),
    };
  }

  /** Parse one tweet article. Returns null for articles without a status link (ads, cards). */
  function parseArticle(article: Element): (XItem & { repost: boolean; promoted: boolean }) | null {
    const time = article.querySelector('a[href*="/status/"] time[datetime]');
    const link = time?.closest('a[href*="/status/"]');
    if (!time || !link) return null;
    let path = link.getAttribute('href') ?? '';
    try {
      path = new URL(path, 'https://x.com').pathname;
    } catch {
      return null;
    }
    const m = /^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/.exec(path);
    if (!m) return null;
    const social = norm(article.querySelector('[data-testid="socialContext"]')?.textContent);
    // The "Replying to @x" line sits above the body; text inside the post body itself never counts.
    const replying = [...article.querySelectorAll('div, span')].find((e) => !e.closest('[data-testid="tweetText"]') && !e.querySelector('[data-testid="tweetText"]') && /^replying to\b/i.test(norm(e.textContent)) && norm(e.textContent).length < 120);
    const replyHandles = replying ? [...replying.querySelectorAll('a[href^="/"]')].map((a) => `@${(a.getAttribute('href') ?? '').replace(/^\//, '')}`) : [];
    const group = article.querySelector('[role="group"][aria-label]')?.getAttribute('aria-label') ?? '';
    const likesMatch = /([\d.,]+\s*[KkMm]?)\s+likes?\b/i.exec(group);
    const created = time.getAttribute('datetime');
    return {
      id: m[2]!,
      author: m[1]!,
      text: tweetText(article.querySelector('[data-testid="tweetText"]')),
      createdAt: created && !Number.isNaN(Date.parse(created)) ? new Date(created).toISOString() : null,
      isReply: !!replying,
      replyTo: replyHandles[0] ?? null,
      likes: likesMatch ? parseCount(likesMatch[1]!) : null,
      pinned: /pinned/i.test(social),
      hasMedia: !!article.querySelector('[data-testid="tweetPhoto"], [data-testid="videoPlayer"]'),
      repost: /repost|retweet/i.test(social),
      promoted: !!article.querySelector('[data-testid="placementTracking"]') || /^(ad|promoted)$/i.test(social),
    };
  }

  /**
   * Own items in the rendered timeline, classified as post or reply.
   * A reply either says "Replying to …" or follows (in the same thread) the
   * other person's post it answers; X renders that parent directly above it.
   */
  function timelineItems(me: string): (XItem & { tentative: boolean })[] {
    const cells = [...doc.querySelectorAll('[data-testid="cellInnerDiv"]')];
    const parsed = cells.map((c) => {
      const art = c.querySelector('article[data-testid="tweet"]');
      return art ? parseArticle(art) : null;
    });
    const out: (XItem & { tentative: boolean })[] = [];
    parsed.forEach((p, i) => {
      if (!p || p.repost || p.promoted || p.author.toLowerCase() !== me.toLowerCase()) return;
      const prev = i > 0 ? parsed[i - 1] : null;
      const parentAbove = !!prev && !prev.repost && !prev.promoted && prev.author.toLowerCase() !== me.toLowerCase();
      const isReply = p.isReply || parentAbove;
      const { repost: _r, promoted: _p, ...item } = p;
      out.push({ ...item, isReply, replyTo: p.replyTo ?? (parentAbove ? `@${prev!.author}` : null), tentative: i === 0 && !isReply });
    });
    return out;
  }

  /** Record what is rendered right now. Returns how many new posts were seen. */
  function harvest(me: string): number {
    harvests++;
    let added = 0;
    for (const { tentative, ...item } of timelineItems(me)) {
      const prev = cache.get(item.id);
      if (!prev) {
        cache.set(item.id, { item, tentative, firstSeen: harvests });
        added++;
      } else if (prev.tentative && !tentative) {
        cache.set(item.id, { item, tentative: false, firstSeen: prev.firstSeen });
      }
    }
    return added;
  }

  function renderedIds(): Set<string> {
    const ids = new Set<string>();
    for (const t of doc.querySelectorAll('article[data-testid="tweet"] a[href*="/status/"] time')) {
      const m = /\/status\/(\d+)/.exec(t.closest('a')?.getAttribute('href') ?? '');
      if (m) ids.add(m[1]!);
    }
    return ids;
  }

  function timelineError(): string | null {
    const retry = [...doc.querySelectorAll('button, [role="button"]')].find((b) => /^retry$/i.test(norm(b.textContent)));
    if (!retry) return null;
    const container = retry.closest('[data-testid="primaryColumn"]') ?? doc.body;
    return norm(container.textContent).slice(0, 160) || 'X could not load the timeline.';
  }

  function toastText(): string {
    return [...doc.querySelectorAll('[data-testid="toast"], [role="alert"]')].map((e) => norm(e.textContent)).filter(Boolean).join(' | ');
  }

  function deletedState(): boolean {
    if (doc.querySelector('[data-testid="error-detail"], [data-testid="emptyState"]')) return true;
    const col = doc.querySelector('[data-testid="primaryColumn"]') ?? doc.body;
    return DELETED_TEXT.test(norm(col?.textContent));
  }

  function focalArticle(id: string): Element | null {
    for (const art of doc.querySelectorAll('article[data-testid="tweet"]')) {
      const p = parseArticle(art);
      if (p?.id === id) return art;
    }
    return null;
  }

  function checkAccount(expected: string): XAgentError | null {
    const a = account();
    if (!a) return { error: 'signed_out', message: 'No X account is shown on the page (signed out?).' };
    if (a.handle.toLowerCase() !== expected.toLowerCase()) return { error: 'account_mismatch', message: `A different X account (@${a.handle}) is signed in.` };
    return null;
  }

  async function waitVisible(signal?: AbortSignal): Promise<XAgentError | null> {
    const ok = await until(() => env.isVisible(), 20_000, signal);
    return ok ? null : { error: 'hidden', message: 'The X window is hidden. Keep it visible (not minimized or in a background tab) and resume.' };
  }

  return {
    async status(): Promise<XStatus> {
      return status();
    },

    /** New own items of the requested kind rendered since the last call (or all, after reset). */
    async collect(reset: boolean, target: 'posts' | 'comments', me: string, final = false): Promise<{ items: XItem[]; rendered: number; error: string | null }> {
      if (reset) {
        reported.clear();
        cache.clear();
      }
      harvest(me);
      const fresh: XItem[] = [];
      for (const [id, c] of cache) {
        if (reported.has(id)) continue;
        // Give items seen only at the top of the window a chance to be seen with their context.
        if (c.tentative && !final && harvests - c.firstSeen < 2) continue;
        reported.add(id);
        if ((target === 'comments') === c.item.isReply) fresh.push(c.item);
      }
      return { items: fresh, rendered: renderedIds().size, error: timelineError() };
    },

    /** Scroll to load more of the timeline; resolves when new posts render or the timeout passes. */
    async loadMore(timeoutMs: number, me: string, ctx?: { signal?: AbortSignal }): Promise<{ added: number; stalled: boolean; error: string | null } | XAgentError> {
      const hidden = await waitVisible(ctx?.signal);
      if (hidden) return hidden;
      harvest(me);
      env.scrollStep();
      let lastScroll = now();
      const grew = await until(
        () => {
          const added = harvest(me);
          if (added) return added;
          // Nudge again only occasionally so nothing is skipped while X is still loading.
          if (now() - lastScroll >= 1000) {
            env.scrollStep();
            lastScroll = now();
          }
          return 0;
        },
        Math.min(Math.max(timeoutMs, 500), 30_000),
        ctx?.signal,
      );
      return { added: grew ?? 0, stalled: !grew, error: timelineError() };
    },

    /** On a post's own page: More → Delete → confirm. */
    async deleteStatus(id: string, expected: string, ctx?: { signal?: AbortSignal }): Promise<{ result: 'deleted' | 'not_found'; detail: string } | XAgentError> {
      if (!/^\d{1,25}$/.test(id)) return { error: 'unexpected', message: 'Invalid post id.' };
      const hidden = await waitVisible(ctx?.signal);
      if (hidden) return hidden;
      const acc = checkAccount(expected);
      if (acc) return acc;
      const found = await until(() => focalArticle(id) ?? (deletedState() ? 'gone' : null), 15_000, ctx?.signal);
      if (found === 'gone') return { result: 'not_found', detail: 'X says this post does not exist.' };
      if (!found) return { error: 'unexpected', message: 'The post did not load on its page.' };
      const article = found as Element;
      const parsed = parseArticle(article)!;
      if (parsed.author.toLowerCase() !== expected.toLowerCase()) return { error: 'not_owner', message: `This post belongs to @${parsed.author}.` };
      const caret = article.querySelector('[data-testid="caret"]') as HTMLElement | null;
      if (!caret) return { error: 'unexpected', message: 'The post\'s "More" menu button was not found.' };
      // Re-check identity immediately before acting.
      const acc2 = checkAccount(expected);
      if (acc2) return acc2;
      caret.click();
      const del = await until(() => [...doc.querySelectorAll('[role="menu"] [role="menuitem"], [data-testid="Dropdown"] [role="menuitem"]')].find((m) => DELETE_WORDS.test(norm(m.textContent))) as HTMLElement | undefined, 6_000, ctx?.signal);
      if (!del) {
        const KE = doc.defaultView?.KeyboardEvent;
        if (KE) doc.dispatchEvent(new KE('keydown', { key: 'Escape', bubbles: true }));
        return { error: 'unexpected', message: 'The Delete option was not found in the post menu. Set X\'s display language to English and try again.' };
      }
      del.click();
      const confirm = await until(() => doc.querySelector('[data-testid="confirmationSheetConfirm"]') as HTMLElement | null, 8_000, ctx?.signal);
      if (!confirm) return { error: 'unexpected', message: 'X did not show the delete confirmation.' };
      const toastBefore = toastText();
      confirm.click();
      const outcome = await until(
        () => {
          const t = toastText();
          if (t && t !== toastBefore) {
            if (RATE_TOAST.test(t)) return { kind: 'rate', t };
            if (/deleted/i.test(t)) return { kind: 'ok', t };
            if (ERROR_TOAST.test(t)) return { kind: 'error', t };
          }
          if (!article.isConnected || deletedState()) return { kind: 'ok', t: '' };
          return null;
        },
        12_000,
        ctx?.signal,
      );
      if (!outcome) return { error: 'unexpected', message: 'X did not acknowledge the deletion within 12 seconds.' };
      if (outcome.kind === 'rate') return { error: 'rate_limited', message: `X is limiting actions: ${outcome.t.slice(0, 120)}` };
      if (outcome.kind === 'error') return { error: 'page_error', message: `X reported a problem: ${outcome.t.slice(0, 120)}` };
      return { result: 'deleted', detail: outcome.t ? `X said: "${outcome.t.slice(0, 80)}".` : 'The post was removed from its page.' };
    },

    /** After a fresh load of a post's page: is it still there? */
    async checkStatus(id: string, ctx?: { signal?: AbortSignal }): Promise<{ state: 'present' | 'deleted' | 'unknown' }> {
      const r = await until(() => (focalArticle(id) ? 'present' : deletedState() ? 'deleted' : null), 15_000, ctx?.signal);
      return { state: r ?? 'unknown' };
    },
  };
}

export type XAgent = ReturnType<typeof createXAgent>;

export function isXAgentError(v: unknown): v is XAgentError {
  return typeof v === 'object' && v !== null && typeof (v as { error?: unknown }).error === 'string';
}
