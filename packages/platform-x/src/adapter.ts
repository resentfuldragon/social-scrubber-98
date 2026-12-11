/**
 * X adapter (background / host side). Drives the x.com page agent through a
 * PageSession: scans the "Posts & replies" timeline, deletes each item from its
 * own page, and verifies by loading that page again.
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
import { type XAgentError, type XItem, type XStatus, isXAgentError } from './agent/index.ts';
import { X_HOME_URL, profileRepliesUrl, statusUrl, xDescriptor } from './descriptor.ts';

export interface XAdapterOptions {
  /** How long to wait for more timeline items per scroll (ms). */
  loadTimeoutMs?: number;
  /** Consecutive scrolls without new items before a scan ends. */
  maxStalls?: number;
}

/** X shows only the most recent 3,200 posts and replies on a profile. */
export const X_TIMELINE_LIMIT = 3200;

function toPlatformError(e: XAgentError): PlatformError {
  switch (e.error) {
    case 'account_mismatch':
      return new PlatformError('account_mismatch', e.message);
    case 'signed_out':
      return new PlatformError('auth_required', e.message);
    case 'hidden':
      return new PlatformError('page_unavailable', e.message);
    case 'rate_limited':
      return new PlatformError('rate_limited', e.message, { retryAfterMs: 15 * 60_000 });
    case 'page_error':
      return new PlatformError('network', e.message);
    case 'not_owner':
      return new PlatformError('not_owner', e.message);
    default:
      return new PlatformError('unexpected_platform', e.message);
  }
}

function unwrap<T>(v: T | XAgentError): T {
  if (isXAgentError(v)) throw toPlatformError(v);
  return v;
}

export function toDiscovered(i: XItem): DiscoveredItem {
  return {
    nativeId: i.id,
    contentType: i.isReply ? 'reply' : 'post',
    text: i.text,
    createdAt: i.createdAt,
    createdAtLabel: null,
    permalink: statusUrl(i.author, i.id),
    meta: { replyTo: i.isReply ? i.replyTo : undefined, score: i.likes, isReply: i.isReply },
    locator: { author: i.author, pinned: i.pinned },
  };
}

function idOf(ref: ItemRef): string {
  if (!/^\d{1,25}$/.test(ref.nativeId)) throw new PlatformError('invalid_request', 'Not an X post id.');
  return ref.nativeId;
}

export class XAdapter implements PlatformAdapter {
  readonly descriptor = xDescriptor;
  private readonly loadTimeoutMs: number;
  private readonly maxStalls: number;

  constructor(
    private readonly session: PageSession,
    opts: XAdapterOptions = {},
  ) {
    this.loadTimeoutMs = opts.loadTimeoutMs ?? 10_000;
    this.maxStalls = opts.maxStalls ?? 3;
  }

  private async agentStatus(signal?: AbortSignal): Promise<XStatus> {
    return this.session.call<XStatus>('status', [], { signal, timeoutMs: 15_000 });
  }

  async prepare(signal?: AbortSignal): Promise<void> {
    const info = await this.session.ensureReady({ url: X_HOME_URL, reusePrefixes: ['https://x.com/'], visible: true, signal });
    if (!info.accessible) throw new PlatformError('page_unavailable', 'x.com did not open in the worker window.');
    if (!info.agentReady) throw new PlatformError('page_unavailable', 'The x.com page did not finish loading.');
  }

  private async ensureAgent(signal?: AbortSignal): Promise<void> {
    const info = await this.session.info();
    if (!info?.agentReady) await this.prepare(signal);
  }

  private accountFrom(st: XStatus): AccountIdentity | null {
    if (!st.account) return null;
    return {
      platform: 'x',
      id: st.account.handle.toLowerCase(),
      displayName: st.account.name ? `${st.account.name} (@${st.account.handle})` : `@${st.account.handle}`,
    };
  }

  async checkAuth(signal?: AbortSignal): Promise<AuthStatus> {
    await this.prepare(signal);
    const st = await this.agentStatus(signal);
    const checkedAt = new Date().toISOString();
    const account = this.accountFrom(st);
    if (account) return { state: 'signed_in', account, detail: null, checkedAt };
    if (st.signedIn === 'no') return { state: 'signed_out', account: null, detail: 'X shows the sign-in page. Sign in to x.com in the worker window, then try again.', checkedAt };
    return { state: 'unknown', account: null, detail: 'Could not read the signed-in X account from the page.', checkedAt };
  }

  async getCurrentAccount(signal?: AbortSignal): Promise<AccountIdentity | null> {
    await this.ensureAgent(signal);
    return this.accountFrom(await this.agentStatus(signal));
  }

  async scan(cursorRaw: string | null, signal?: AbortSignal, options?: ScanOptions): Promise<ScanPage> {
    const target = options?.target === 'comments' ? 'comments' : 'posts';
    const noun = target === 'comments' ? 'replies' : 'posts';
    let cur: { handle: string; stalls: number; found: number };
    if (cursorRaw === null) {
      await this.ensureAgent(signal);
      const st = await this.agentStatus(signal);
      if (!st.account) throw new PlatformError('auth_required', 'Sign in to X first.');
      cur = { handle: st.account.handle, stalls: 0, found: 0 };
      // Always start from a fresh copy of the "Posts & replies" timeline (it lists both kinds, up to 3,200).
      const info = await this.session.navigate(profileRepliesUrl(cur.handle), signal);
      if (!info.accessible || !info.agentReady) throw new PlatformError('page_unavailable', 'Your X profile did not load.');
    } else {
      cur = JSON.parse(cursorRaw) as typeof cur;
    }
    type Collected = { items: XItem[]; rendered: number; error: string | null };
    let page = await this.session.call<Collected>('collect', [cursorRaw === null, target, cur.handle], { signal, timeoutMs: 30_000 });
    let items = page.items;
    let stalled = false;
    if (!items.length) {
      const r = unwrap(await this.session.call<{ added: number; stalled: boolean; error: string | null } | XAgentError>('loadMore', [this.loadTimeoutMs, cur.handle], { signal, timeoutMs: this.loadTimeoutMs + 30_000 }));
      stalled = r.stalled;
      // When nothing more loads, flush items still waiting for context.
      page = await this.session.call<Collected>('collect', [false, target, cur.handle, stalled], { signal, timeoutMs: 30_000 });
      items = page.items;
      if (r.error && !items.length) throw new PlatformError('network', `X could not load more of your timeline: ${r.error}`);
    }
    if (page.error && !items.length && cursorRaw === null) throw new PlatformError('network', `X could not load your timeline: ${page.error}`);
    cur.stalls = stalled && !items.length ? cur.stalls + 1 : 0;
    cur.found += items.length;
    const discovered = items.map(toDiscovered);
    const label = `Reading @${cur.handle} ${noun}: ${cur.found} found`;
    if (cur.stalls >= this.maxStalls) {
      return {
        items: discovered,
        cursor: null,
        done: true,
        progressLabel: `Reached the end of what X shows for @${cur.handle} (${cur.found} ${noun}).`,
        warning: `X only shows your ${X_TIMELINE_LIMIT.toLocaleString()} most recent posts and replies on your profile. Older ones are in your X data archive but cannot be listed from the website.`,
      };
    }
    return { items: discovered, cursor: JSON.stringify(cur), done: false, progressLabel: label, warning: null };
  }

  private urlFor(ref: ItemRef): string {
    const id = idOf(ref);
    const author = typeof ref.locator?.author === 'string' ? ref.locator.author : null;
    return author ? statusUrl(author, id) : `https://x.com/i/status/${id}`;
  }

  async deleteItem(ref: ItemRef, expected: AccountIdentity): Promise<StageOutcome> {
    const id = idOf(ref);
    const info = await this.session.navigate(this.urlFor(ref));
    if (!info.accessible || !info.agentReady) throw new PlatformError('page_unavailable', 'The post page did not load.');
    const r = unwrap(await this.session.call<{ result: 'deleted' | 'not_found'; detail: string } | XAgentError>('deleteStatus', [id, expected.id], { timeoutMs: 90_000 }));
    if (r.result === 'not_found') throw new PlatformError('not_found', r.detail);
    return { acknowledged: true, detail: r.detail };
  }

  async editItem(): Promise<StageOutcome> {
    throw new PlatformError('unsupported', 'Scrambling is not available for X.');
  }

  /** Load the post's page fresh from X and check whether it still exists. */
  async verify(ref: ItemRef, exp: Expectation, signal?: AbortSignal): Promise<VerificationResult> {
    if (exp.kind !== 'deleted') throw new PlatformError('unsupported', 'Only deletion can be verified on X.');
    const id = idOf(ref);
    const info = await this.session.navigate(this.urlFor(ref), signal);
    if (!info.accessible || !info.agentReady) throw new PlatformError('page_unavailable', 'The post page did not load for verification.');
    const r = await this.session.call<{ state: 'present' | 'deleted' | 'unknown' }>('checkStatus', [id], { signal, timeoutMs: 45_000 });
    if (r.state === 'deleted') return { verified: true, observed: 'deleted', detail: 'X shows that this post no longer exists (fresh page load).' };
    if (r.state === 'present') return { verified: false, observed: 'present', detail: 'The post is still shown on its page.' };
    return { verified: false, observed: 'unknown', detail: 'The post page did not show a clear result.' };
  }

  verificationPolicy(): VerificationPolicy {
    return { mode: 'immediate' };
  }

  async release(): Promise<void> {
    await this.session.release();
  }
}
