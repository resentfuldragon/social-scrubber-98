/**
 * Bluesky page agent: runs as a content script INSIDE a bsky.app tab the
 * extension opened. It only does two things: report which account is signed
 * in (from the navigation's "Profile" link) and delete one post from that
 * post's own page with Bluesky's "… → Delete post → Delete" buttons.
 *
 * It never reads the stored session or tokens. Markup is located through the
 * test IDs Bluesky's open-source web app renders as data-testid attributes
 * (postThreadItem-by-<handle>, postDropdownBtn, postDropdownDeleteBtn, confirmBtn).
 */

export interface BskyStatus {
  url: string;
  signedIn: 'yes' | 'no' | 'unknown';
  /** Handle (or DID) from the "Profile" navigation link. */
  handle: string | null;
  visible: boolean;
}

export interface BskyAgentError {
  error: 'account_mismatch' | 'signed_out' | 'hidden' | 'unexpected' | 'page_error' | 'not_owner' | 'rate_limited';
  message: string;
}

export interface BskyAgentEnv {
  document: Document;
  location: { href: string };
  isVisible: () => boolean;
  now?: () => number;
  pollMs?: number;
}

const NOT_FOUND = /(post not found|post has been deleted)/i;
const ERROR_TOAST = /(failed to delete|something went wrong|try again)/i;
const RATE_TOAST = /(rate limit|too many requests)/i;

function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

export function createBlueskyAgent(env: BskyAgentEnv) {
  const doc = env.document;
  const now = env.now ?? (() => Date.now());
  const pollMs = env.pollMs ?? 250;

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

  function navHandle(): string | null {
    for (const a of doc.querySelectorAll('a[href^="/profile/"]')) {
      if (!/^profile$/i.test(norm(a.getAttribute('aria-label')))) continue;
      const m = /^\/profile\/([^/?#]+)\/?$/.exec(a.getAttribute('href') ?? '');
      if (m) return decodeURIComponent(m[1]!);
    }
    return null;
  }

  function status(): BskyStatus {
    const handle = navHandle();
    const signedOut = !handle && [...doc.querySelectorAll('button, a, [role="button"]')].some((b) => /^(sign in|create account)$/i.test(norm(b.textContent)));
    return { url: env.location.href, signedIn: handle ? 'yes' : signedOut ? 'no' : 'unknown', handle, visible: env.isVisible() };
  }

  /** The thread's main post: the only `postThreadItem-by-…` element that is not a link to another post. */
  function anchor(): Element | null {
    return [...doc.querySelectorAll('[data-testid^="postThreadItem-by-"]')].find((e) => e.tagName !== 'A' && !e.hasAttribute('href')) ?? null;
  }

  function notFoundState(): boolean {
    const main = doc.querySelector('main') ?? doc.body;
    return NOT_FOUND.test(norm(main?.textContent));
  }

  function toastText(): string {
    return [...doc.querySelectorAll('[data-sonner-toast], [role="status"], [role="alert"]')].map((e) => norm(e.textContent)).filter(Boolean).join(' | ');
  }

  function same(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
  }

  return {
    async status(): Promise<BskyStatus> {
      return status();
    },

    /** On a post's own page (bsky.app/profile/<did>/post/<rkey>): … → Delete post → Delete. */
    async deletePost(rkey: string, handle: string, ctx?: { signal?: AbortSignal }): Promise<{ result: 'deleted' | 'not_found'; detail: string } | BskyAgentError> {
      if (!/^[A-Za-z0-9._:~-]{1,512}$/.test(rkey)) return { error: 'unexpected', message: 'Invalid post key.' };
      let path = '';
      try {
        path = new URL(env.location.href).pathname;
      } catch {
        /* ignore */
      }
      if (!path.endsWith(`/post/${rkey}`)) return { error: 'unexpected', message: 'The window is not on the expected post page.' };
      const visible = await until(() => env.isVisible(), 20_000, ctx?.signal);
      if (!visible) return { error: 'hidden', message: 'The bsky.app window is hidden. Keep it visible (not minimized or in a background tab) and resume.' };
      const current = await until(() => navHandle(), 10_000, ctx?.signal);
      if (!current) return { error: 'signed_out', message: 'No signed-in Bluesky account is shown on bsky.app.' };
      if (!same(current, handle)) return { error: 'account_mismatch', message: `A different Bluesky account (@${current}) is signed in on bsky.app.` };

      const found = await until(() => anchor() ?? (notFoundState() ? 'gone' : null), 15_000, ctx?.signal);
      if (found === 'gone') return { result: 'not_found', detail: 'bsky.app says this post is not found or already deleted.' };
      if (!found) return { error: 'unexpected', message: 'The post did not load on its page.' };
      const post = found as Element;
      const author = (post.getAttribute('data-testid') ?? '').replace(/^postThreadItem-by-/, '');
      if (!same(author, handle)) return { error: 'not_owner', message: `This post belongs to @${author}.` };
      if (NOT_FOUND.test(norm(post.textContent))) return { result: 'not_found', detail: 'bsky.app shows this post as deleted.' };

      const menuBtn = post.querySelector('[data-testid="postDropdownBtn"]') as HTMLElement | null;
      if (!menuBtn) return { error: 'unexpected', message: 'The post\'s "…" menu button was not found.' };
      // Re-check identity immediately before acting.
      const again = navHandle();
      if (!again || !same(again, handle)) return { error: 'account_mismatch', message: 'The signed-in Bluesky account changed.' };
      menuBtn.click();
      const del = await until(() => doc.querySelector('[data-testid="postDropdownDeleteBtn"]') as HTMLElement | null, 6_000, ctx?.signal);
      if (!del) return { error: 'unexpected', message: 'The "Delete post" menu item was not found.' };
      del.click();
      const confirm = await until(() => doc.querySelector('[data-testid="confirmModal"] [data-testid="confirmBtn"], [data-testid="confirmBtn"]') as HTMLElement | null, 8_000, ctx?.signal);
      if (!confirm) return { error: 'unexpected', message: 'Bluesky did not show the delete confirmation.' };
      const before = toastText();
      confirm.click();
      const outcome = await until(
        () => {
          const t = toastText();
          if (t && t !== before) {
            if (RATE_TOAST.test(t)) return { kind: 'rate', t };
            if (/post deleted/i.test(t)) return { kind: 'ok', t };
            if (ERROR_TOAST.test(t)) return { kind: 'error', t };
          }
          if (!post.isConnected || NOT_FOUND.test(norm(post.textContent))) return { kind: 'ok', t: '' };
          return null;
        },
        12_000,
        ctx?.signal,
      );
      if (!outcome) return { error: 'unexpected', message: 'Bluesky did not acknowledge the deletion within 12 seconds.' };
      if (outcome.kind === 'rate') return { error: 'rate_limited', message: `Bluesky is limiting actions: ${outcome.t.slice(0, 120)}` };
      if (outcome.kind === 'error') return { error: 'page_error', message: `Bluesky reported a problem: ${outcome.t.slice(0, 120)}` };
      return { result: 'deleted', detail: outcome.t ? `Bluesky said: "${outcome.t.slice(0, 80)}".` : 'The post was removed from its page.' };
    },
  };
}

export type BlueskyAgent = ReturnType<typeof createBlueskyAgent>;

export function isBskyAgentError(v: unknown): v is BskyAgentError {
  return typeof v === 'object' && v !== null && typeof (v as { error?: unknown }).error === 'string';
}
