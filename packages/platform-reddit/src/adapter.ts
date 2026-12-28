/**
 * Reddit adapter (runs in the background / host process). It drives the
 * Reddit page agent through a PageSession and contains all Reddit-specific
 * business logic: ownership checks, pagination, rate limiting, error mapping
 * and verification.
 */
import {
  type AccountIdentity,
  type AuthStatus,
  type DiscoveredItem,
  type Expectation,
  type ItemRef,
  type PlatformAdapter,
  type ScanOptions,
  type ScanPage,
  type StageOutcome,
  type VerificationPolicy,
  type VerificationResult,
  PlatformError,
} from '@ss98/shared-types';
import type { PageSession } from '@ss98/browser-bridge';
import type { AgentHttpResult, InfoResult, ListingResult, RateInfo, RawComment, WhoAmI } from './agent/index.ts';
import { redditDescriptor, redditStartUrl } from './descriptor.ts';

export interface RedditAdapterOptions {
  workerHost: () => 'old' | 'new';
  /** Minimum spacing between Reddit requests (self-imposed). */
  minRequestIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Reddit listings stop at roughly 1,000 items per sort order. */
export const LISTING_CAP = 1000;
const SORTS = ['new', 'top', 'controversial', 'hot'] as const;
const MAX_INTERNAL_WAIT_MS = 10_000;

interface ScanCursor {
  username: string;
  /** "comments" or "submitted" (posts). */
  where: 'comments' | 'submitted';
  sort: number;
  after: string | null;
  countInSort: number;
  capped: boolean;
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

export function normalizeBody(s: string | null | undefined): string {
  return (s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
}

export function parseRateLimitMessage(msg: string): number | null {
  const m = /(\d+)\s*(second|minute|hour)/i.exec(msg);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase();
  return n * (unit.startsWith('second') ? 1000 : unit.startsWith('minute') ? 60_000 : 3_600_000);
}

export function toDiscovered(c: RawComment): DiscoveredItem {
  if (c.kind === 't3') {
    return {
      nativeId: c.name,
      contentType: 'post',
      // Link posts have no body; keep '' (known empty) rather than null (unavailable).
      text: c.body ?? '',
      createdAt: c.created_utc ? new Date(c.created_utc * 1000).toISOString() : null,
      createdAtLabel: null,
      permalink: c.permalink ? `https://www.reddit.com${c.permalink.startsWith('/') ? '' : '/'}${c.permalink}` : null,
      meta: { subreddit: c.subreddit, score: c.score_hidden ? null : c.score, title: c.title, linkUrl: c.url, edited: c.edited },
      locator: { archived: c.archived, locked: c.locked, isSelf: c.isSelf },
    };
  }
  const isReply = typeof c.parent_id === 'string' ? c.parent_id.startsWith('t1_') : null;
  return {
    nativeId: c.name,
    contentType: isReply ? 'reply' : 'comment',
    text: c.body,
    createdAt: c.created_utc ? new Date(c.created_utc * 1000).toISOString() : null,
    createdAtLabel: null,
    permalink: c.permalink ? `https://www.reddit.com${c.permalink.startsWith('/') ? '' : '/'}${c.permalink}` : null,
    meta: {
      subreddit: c.subreddit,
      score: c.score_hidden ? null : c.score,
      threadTitle: c.link_title,
      isReply,
      parentId: c.parent_id,
      edited: c.edited,
    },
    locator: { archived: c.archived, locked: c.locked },
  };
}

export class RedditAdapter implements PlatformAdapter {
  readonly descriptor = redditDescriptor;
  private lastRequestAt = 0;
  /** Set when Reddit refuses /api/info (HTTP 403): items are then checked on their own pages. */
  private infoRefused = false;
  private lastRate: RateInfo | null = null;
  private lastRateAt = 0;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  constructor(
    private readonly session: PageSession,
    private readonly opts: RedditAdapterOptions,
  ) {
    this.now = opts.now ?? (() => Date.now());
    this.sleep = opts.sleep ?? defaultSleep;
  }

  private startUrl(): string {
    return redditStartUrl(this.opts.workerHost());
  }

  async prepare(signal?: AbortSignal): Promise<void> {
    const info = await this.session.ensureReady({
      url: this.startUrl(),
      reusePrefixes: ['https://old.reddit.com/', 'https://www.reddit.com/'],
      signal,
    });
    if (!info.accessible) throw new PlatformError('permission_required', 'Social Scrubber 98 does not have access to reddit.com. Grant site access in the Control Panel.');
    if (!info.agentReady) throw new PlatformError('page_unavailable', 'The Reddit worker tab did not finish loading.');
  }

  /** Self-imposed pacing plus honouring Reddit's rate-limit headers. */
  private async gate(signal?: AbortSignal): Promise<void> {
    const min = this.opts.minRequestIntervalMs ?? 1000;
    const since = this.now() - this.lastRequestAt;
    if (since < min) await this.sleep(min - since, signal);
    const r = this.lastRate;
    if (r && r.remaining !== null && r.remaining < 2 && r.resetSeconds !== null) {
      const waitMs = r.resetSeconds * 1000 - (this.now() - this.lastRateAt);
      if (waitMs > MAX_INTERNAL_WAIT_MS) {
        throw new PlatformError('rate_limited', 'Reddit request budget exhausted.', { retryAfterMs: waitMs });
      }
      if (waitMs > 0) await this.sleep(waitMs, signal);
    }
    this.lastRequestAt = this.now();
  }

  private async call<T extends AgentHttpResult>(method: string, args: unknown[], signal?: AbortSignal): Promise<T> {
    await this.gate(signal);
    let res: T;
    try {
      res = await this.session.call<T>(method, args, { signal, timeoutMs: 60_000 });
    } catch (e) {
      const err = PlatformError.from(e);
      if (err.code === 'page_unavailable') {
        // The worker tab may have been closed or navigated; reopen once.
        await this.prepare(signal);
        res = await this.session.call<T>(method, args, { signal, timeoutMs: 60_000 });
      } else throw err;
    }
    if (res.rate.remaining !== null || res.rate.resetSeconds !== null) {
      this.lastRate = res.rate;
      this.lastRateAt = this.now();
    }
    return res;
  }

  /** Map an HTTP-level result to an error, or null when it succeeded. */
  private errorFor(r: AgentHttpResult, action: string): PlatformError | null {
    if (r.networkError) return new PlatformError('network', `Network error while ${action}: ${r.networkError}`);
    const codes = r.errors.map((e) => e[0].toUpperCase());
    const msg = r.errors.map((e) => e[1]).filter(Boolean).join('; ');
    if (r.status === 429 || codes.includes('RATELIMIT')) {
      const retry = (r.rate.retryAfterSeconds ?? r.rate.resetSeconds ?? 0) * 1000 || parseRateLimitMessage(msg) || 60_000;
      return new PlatformError('rate_limited', `Reddit rate limit while ${action}.`, { retryAfterMs: retry });
    }
    if (codes.includes('ACCOUNT_MISMATCH') || r.status === 409) return new PlatformError('account_mismatch', 'The signed-in Reddit account changed.');
    if (codes.includes('USER_REQUIRED') || r.status === 401) return new PlatformError('auth_required', 'Reddit reports you are not signed in.');
    if (codes.some((c) => c === 'TOO_OLD' || c === 'THREAD_LOCKED' || c === 'ARCHIVED' || c === 'SUBREDDIT_LOCKED' || c === 'COMMENT_LOCKED')) {
      return new PlatformError('edit_refused', msg || 'Reddit refused the edit (archived or locked).');
    }
    if (codes.includes('NOT_AUTHOR')) return new PlatformError('not_owner', 'Reddit reports this is not yours.');
    if (r.status === 403) return new PlatformError('forbidden', `Reddit refused the request while ${action} (HTTP 403).`);
    if (r.status === 404) return new PlatformError('not_found', `Reddit could not find the item (HTTP 404).`);
    if (r.status >= 500) return new PlatformError('network', `Reddit server error while ${action} (HTTP ${r.status}).`);
    if (r.errors.length) return new PlatformError('unexpected_platform', `Reddit returned an error while ${action}: ${codes.join(', ')} ${msg}`.trim());
    if (r.status !== 200) return new PlatformError('unexpected_platform', `Unexpected Reddit response while ${action} (HTTP ${r.status}).`);
    return null;
  }

  private accountOf(w: WhoAmI): AccountIdentity | null {
    return w.account ? { platform: 'reddit', id: w.account.id, displayName: `u/${w.account.name}` } : null;
  }

  async checkAuth(signal?: AbortSignal): Promise<AuthStatus> {
    const w = await this.call<WhoAmI>('whoami', [], signal);
    const checkedAt = new Date(this.now()).toISOString();
    if (w.networkError) throw new PlatformError('network', `Could not reach Reddit: ${w.networkError}`);
    const account = this.accountOf(w);
    if (account) return { state: 'signed_in', account, detail: null, checkedAt };
    if (w.status === 200 || w.status === 401 || w.status === 403) {
      return { state: 'signed_out', account: null, detail: 'Reddit reports no signed-in user. Sign in to Reddit in this browser.', checkedAt };
    }
    return { state: 'unknown', account: null, detail: `Unexpected response (HTTP ${w.status}).`, checkedAt };
  }

  async getCurrentAccount(signal?: AbortSignal): Promise<AccountIdentity | null> {
    const w = await this.call<WhoAmI>('whoami', [], signal);
    if (w.networkError) throw new PlatformError('network', `Could not reach Reddit: ${w.networkError}`);
    if (w.status === 429) throw this.errorFor(w, 'checking the account')!;
    if (w.status >= 500) throw new PlatformError('network', `Reddit server error (HTTP ${w.status}).`);
    return this.accountOf(w);
  }

  async scan(cursorRaw: string | null, signal?: AbortSignal, options?: ScanOptions): Promise<ScanPage> {
    let cursor: ScanCursor;
    if (cursorRaw) {
      cursor = JSON.parse(cursorRaw) as ScanCursor;
    } else {
      const w = await this.call<WhoAmI>('whoami', [], signal);
      const err = this.errorFor(w, 'checking the account');
      if (err) throw err;
      if (!w.account) throw new PlatformError('auth_required', 'Sign in to Reddit first.');
      const where = options?.target === 'posts' ? 'submitted' : 'comments';
      cursor = { username: w.account.name, where, sort: 0, after: null, countInSort: 0, capped: false };
    }
    const noun = cursor.where === 'submitted' ? 'posts' : 'comments';
    const sort = SORTS[cursor.sort]!;
    const res = await this.call<ListingResult>('listing', [cursor.username, cursor.where, sort, cursor.after], signal);
    const err = this.errorFor(res, `reading your ${noun}`);
    if (err) throw err;

    // Ownership: only keep comments authored by the signed-in user.
    const mine = res.comments.filter((c) => c.author.toLowerCase() === cursor.username.toLowerCase());
    const items = mine.map(toDiscovered);
    const count = cursor.countInSort + res.comments.length;
    const label = `Reading u/${cursor.username} ${noun} (${sort}): ${count} so far`;

    if (res.after) {
      const next: ScanCursor = { ...cursor, after: res.after, countInSort: count };
      return { items, cursor: JSON.stringify(next), done: false, progressLabel: label, warning: null };
    }
    // This sort order is exhausted. If it was capped, try the next order to reach older comments.
    const hitCap = count >= LISTING_CAP - 10;
    const capped = cursor.capped || hitCap;
    if (hitCap && cursor.sort + 1 < SORTS.length) {
      const next: ScanCursor = { username: cursor.username, where: cursor.where, sort: cursor.sort + 1, after: null, countInSort: 0, capped };
      return { items, cursor: JSON.stringify(next), done: false, progressLabel: `${label}. Listing limit reached; trying other sort orders…`, warning: null };
    }
    const warning = capped
      ? `Reddit only lists about 1,000 ${noun} per sort order. Some older ${noun} may not have been discovered; your Reddit data export lists everything.`
      : null;
    return { items, cursor: null, done: true, progressLabel: label, warning };
  }

  async deleteItem(ref: ItemRef, expected: AccountIdentity): Promise<StageOutcome> {
    const r = await this.call<AgentHttpResult>('del', [ref.nativeId, expected.id]);
    const err = this.errorFor(r, 'deleting');
    if (err) throw err;
    return { acknowledged: true, detail: 'Reddit accepted the deletion request.' };
  }

  async editItem(ref: ItemRef, text: string, expected: AccountIdentity): Promise<StageOutcome> {
    const isPost = ref.nativeId.startsWith('t3_');
    if (isPost && ref.locator?.isSelf === false) throw new PlatformError('edit_refused', 'Link posts have no text that can be overwritten (Reddit does not allow editing a link or title).');
    if (ref.locator?.archived === true) throw new PlatformError('edit_refused', `This ${isPost ? 'post' : 'comment'} is archived and can no longer be edited.`);
    const r = await this.call<AgentHttpResult>('edit', [ref.nativeId, text, expected.id]);
    const err = this.errorFor(r, 'overwriting');
    if (err) throw err;
    return { acknowledged: true, detail: 'Reddit accepted the edit.' };
  }

  private judge(c: RawComment | undefined, exp: Expectation): VerificationResult {
    if (exp.kind === 'deleted') {
      if (!c) return { verified: true, observed: 'deleted', detail: 'Reddit no longer returns this comment.' };
      if (c.author === '[deleted]') return { verified: true, observed: 'deleted', detail: 'Reddit shows the author as [deleted].' };
      return { verified: false, observed: 'present', detail: `Still attributed to u/${c.author}.` };
    }
    if (!c || c.author === '[deleted]') return { verified: false, observed: 'deleted', detail: 'Already deleted; the overwrite cannot be confirmed.' };
    if (normalizeBody(c.body) === normalizeBody(exp.text)) return { verified: true, observed: 'edited', detail: 'Reddit returns the replacement text.' };
    return { verified: false, observed: 'unchanged', detail: 'Reddit still returns different text.' };
  }

  async verify(ref: ItemRef, exp: Expectation, signal?: AbortSignal): Promise<VerificationResult> {
    if (!this.infoRefused) {
      const r = await this.call<InfoResult>('info', [[ref.nativeId]], signal);
      if (!this.refusedInfo(r)) {
        const err = this.errorFor(r, 'verifying');
        if (err) throw err;
        return this.judge(r.comments.find((c) => c.name === ref.nativeId), exp);
      }
    }
    return this.verifyOnPage(ref, exp, signal);
  }

  async verifyMany(refs: ItemRef[], exp: Expectation, signal?: AbortSignal): Promise<Map<string, VerificationResult>> {
    const out = new Map<string, VerificationResult>();
    for (let i = 0; i < refs.length; i += 100) {
      const chunk = refs.slice(i, i + 100);
      if (!this.infoRefused) {
        const r = await this.call<InfoResult>('info', [chunk.map((c) => c.nativeId)], signal);
        if (!this.refusedInfo(r)) {
          const err = this.errorFor(r, 'verifying');
          if (err) throw err;
          for (const ref of chunk) out.set(ref.itemId, this.judge(r.comments.find((c) => c.name === ref.nativeId), exp));
          continue;
        }
      }
      for (const ref of chunk) out.set(ref.itemId, await this.verifyOnPage(ref, exp, signal));
    }
    return out;
  }

  /** Reddit refused /api/info itself (HTTP 403 without an API error): stop using it for this session. */
  private refusedInfo(r: InfoResult): boolean {
    if (r.status === 403 && !r.networkError) this.infoRefused = true;
    return this.infoRefused;
  }

  /** Check one item on its own page (`<permalink>.json`), the same kind of read the scan uses. */
  private async verifyOnPage(ref: ItemRef, exp: Expectation, signal?: AbortSignal): Promise<VerificationResult> {
    if (!ref.permalink) throw new PlatformError('forbidden', 'Reddit refused the verification request (HTTP 403), and this item has no link to check it on its own page.');
    const r = await this.call<InfoResult>('thing', [ref.nativeId, ref.permalink], signal);
    const err = this.errorFor(r, 'verifying');
    if (err) throw err;
    const v = this.judge(r.comments.find((c) => c.name === ref.nativeId), exp);
    return { ...v, detail: `${v.detail} (checked on its own page)` };
  }

  verificationPolicy(): VerificationPolicy {
    return { mode: 'immediate' };
  }

  async release(): Promise<void> {
    await this.session.release();
  }
}
