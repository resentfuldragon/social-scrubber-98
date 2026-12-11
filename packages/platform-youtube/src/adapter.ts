/**
 * YouTube adapter (background / host side). Drives the My Activity page agent
 * through a PageSession. Deletion verification is batched: after N deletions
 * the page is reloaded from Google and each comment must be absent.
 */
import {
  type AccountIdentity,
  type AuthStatus,
  type DiscoveredItem,
  type Expectation,
  type ItemRef,
  type PlatformAdapter,
  type ScanPage,
  type StageOutcome,
  type VerificationPolicy,
  type VerificationResult,
  PlatformError,
} from '@ss98/shared-types';
import type { PageSession } from '@ss98/browser-bridge';
import { type AgentError, type AgentItem, type AgentLocator, type AgentStatus, isAgentError } from './agent/index.ts';
import { COMMENT_HISTORY_URL, MY_ACTIVITY_COMMENTS_URL, youtubeDescriptor } from './descriptor.ts';

export const VERIFY_BATCH_SIZE = 10;
const MAX_STALLS = 3;

/** Force English labels and the comments page while keeping /u/N/ and brand-account paths. */
export function normalizeActivityUrl(url: string | null): string {
  try {
    const u = new URL(url ?? MY_ACTIVITY_COMMENTS_URL);
    if (u.hostname !== 'myactivity.google.com') return MY_ACTIVITY_COMMENTS_URL;
    if (!u.pathname.endsWith('/page')) u.pathname = `${u.pathname.replace(/\/$/, '').replace(/\/(myactivity|activitycontrols).*$/, '')}/page`;
    u.searchParams.set('hl', 'en');
    u.searchParams.set('page', 'youtube_comments');
    return u.toString();
  } catch {
    return MY_ACTIVITY_COMMENTS_URL;
  }
}

function agentErrorToPlatform(e: AgentError): PlatformError {
  switch (e.error) {
    case 'account_mismatch':
      return new PlatformError('account_mismatch', e.message);
    case 'signed_out':
      return new PlatformError('auth_required', e.message);
    case 'hidden':
      return new PlatformError('page_unavailable', e.message);
    case 'page_error':
      return new PlatformError('network', e.message);
    default:
      return new PlatformError('unexpected_platform', e.message);
  }
}

function unwrap<T>(v: T | AgentError): T {
  if (isAgentError(v)) throw agentErrorToPlatform(v);
  return v;
}

export function toDiscovered(i: AgentItem): DiscoveredItem {
  const nativeId = i.commentId ? i.commentId : `fp:${i.fp}`;
  let permalink = i.videoUrl;
  if (permalink && i.commentId) {
    try {
      const u = new URL(permalink);
      u.searchParams.set('lc', i.commentId);
      permalink = u.toString();
    } catch {
      /* keep as is */
    }
  }
  return {
    nativeId,
    contentType: i.isReply ? 'reply' : 'comment',
    text: i.text,
    createdAt: i.createdAt,
    createdAtLabel: [i.dateLabel, i.timeLabel].filter(Boolean).join(' ') || null,
    permalink,
    meta: { videoTitle: i.videoTitle, videoUrl: i.videoUrl, channel: i.channel, isReply: i.isReply },
    locator: { fp: i.fp, commentId: i.commentId },
  };
}

function locatorOf(ref: ItemRef): AgentLocator {
  const fp = typeof ref.locator?.fp === 'string' ? ref.locator.fp : ref.nativeId.replace(/^fp:/, '');
  const commentId = typeof ref.locator?.commentId === 'string' ? ref.locator.commentId : ref.nativeId.startsWith('fp:') ? null : ref.nativeId;
  return { fp, commentId, createdAt: ref.createdAt };
}

export class YouTubeAdapter implements PlatformAdapter {
  readonly descriptor = youtubeDescriptor;

  constructor(private readonly session: PageSession) {}

  private async agentStatus(signal?: AbortSignal): Promise<AgentStatus> {
    return this.session.call<AgentStatus>('status', [], { signal, timeoutMs: 15_000 });
  }

  async prepare(signal?: AbortSignal): Promise<void> {
    let info = await this.session.ensureReady({
      url: COMMENT_HISTORY_URL,
      reusePrefixes: ['https://myactivity.google.com/'],
      visible: true,
      signal,
    });
    if (!info.accessible) {
      throw new PlatformError(
        'auth_required',
        'YouTube did not open your comment history on Google My Activity. This usually means you are not signed in to Google; sign in in the worker window and try again.',
      );
    }
    if (!info.agentReady) throw new PlatformError('page_unavailable', 'The comment history page did not finish loading.');
    let st = await this.agentStatus(signal);
    if (!st.pageOk || st.hl !== 'en') {
      info = await this.session.navigate(normalizeActivityUrl(st.url), signal);
      if (!info.accessible || !info.agentReady) throw new PlatformError('page_unavailable', 'The comment history page did not load.');
      st = await this.agentStatus(signal);
    }
    if (!st.pageOk) throw new PlatformError('unexpected_platform', 'The YouTube comment history page did not load as expected.');
    if (st.structureWarning) throw new PlatformError('unexpected_platform', st.structureWarning);
  }

  private async ensureAgent(signal?: AbortSignal): Promise<void> {
    const info = await this.session.info();
    if (!info?.agentReady) await this.prepare(signal);
  }

  private accountFrom(st: AgentStatus): AccountIdentity | null {
    if (!st.account) return null;
    return {
      platform: 'youtube',
      id: st.account.email,
      displayName: st.account.name ? `${st.account.name} (${st.account.email})` : st.account.email,
    };
  }

  async checkAuth(signal?: AbortSignal): Promise<AuthStatus> {
    const checkedAt = new Date().toISOString();
    try {
      await this.prepare(signal);
    } catch (e) {
      const err = PlatformError.from(e);
      if (err.code === 'auth_required') return { state: 'signed_out', account: null, detail: err.message, checkedAt };
      throw err;
    }
    const st = await this.agentStatus(signal);
    const account = this.accountFrom(st);
    if (account) return { state: 'signed_in', account, detail: null, checkedAt };
    return { state: st.signedIn === 'no' ? 'signed_out' : 'unknown', account: null, detail: 'Could not read the Google account shown on the page.', checkedAt };
  }

  async getCurrentAccount(signal?: AbortSignal): Promise<AccountIdentity | null> {
    await this.ensureAgent(signal);
    const st = await this.agentStatus(signal);
    if (!st.pageOk) throw new PlatformError('page_unavailable', 'The worker window is no longer on the comment history page.');
    return this.accountFrom(st);
  }

  async scan(cursorRaw: string | null, signal?: AbortSignal): Promise<ScanPage> {
    let stalls = 0;
    if (cursorRaw === null) {
      // Start from a fresh copy of the page so nothing is skipped.
      const st = await this.agentStatus(signal).catch(() => null);
      const info = await this.session.navigate(normalizeActivityUrl(st?.url ?? null), signal);
      if (!info.accessible) throw new PlatformError('auth_required', 'Google redirected away from your comment history (usually to the sign-in page).');
    } else {
      stalls = (JSON.parse(cursorRaw) as { stalls: number }).stalls;
    }
    const first = await this.session.call<{ items: AgentItem[]; reachedEnd: boolean; total: number; structureWarning: string | null }>('collect', [cursorRaw === null], { signal, timeoutMs: 30_000 });
    if (first.structureWarning) throw new PlatformError('unexpected_platform', first.structureWarning);
    let items = first.items;
    let reachedEnd = first.reachedEnd;
    let stalled = false;
    if (!items.length && !reachedEnd) {
      const r = unwrap(await this.session.call<{ added: number; reachedEnd: boolean; stalled: boolean } | AgentError>('loadMore', [10_000], { signal, timeoutMs: 45_000 }));
      reachedEnd = r.reachedEnd;
      stalled = r.stalled;
      const next = await this.session.call<{ items: AgentItem[]; reachedEnd: boolean; total: number }>('collect', [false], { signal, timeoutMs: 30_000 });
      items = next.items;
      reachedEnd = reachedEnd || next.reachedEnd;
    }
    stalls = stalled ? stalls + 1 : 0;
    const total = (await this.agentStatus(signal)).itemCount;
    const discovered = items.map(toDiscovered);
    if (reachedEnd && !items.length) {
      return { items: discovered, cursor: null, done: true, progressLabel: `Reached the end of your comment history (${total} loaded).`, warning: null };
    }
    if (stalls >= MAX_STALLS) {
      return {
        items: discovered,
        cursor: null,
        done: true,
        progressLabel: `Stopped after ${total} comments.`,
        warning: 'Google stopped loading more comments before the end-of-history marker appeared. Some older comments may be missing; run Scan again later.',
      };
    }
    return { items: discovered, cursor: JSON.stringify({ stalls }), done: false, progressLabel: `Loaded ${total} comment(s) from your history…`, warning: null };
  }

  async deleteItem(ref: ItemRef, expected: AccountIdentity): Promise<StageOutcome> {
    await this.ensureAgent();
    const r = unwrap(await this.session.call<{ result: 'deleted' | 'not_found'; detail: string } | AgentError>('deleteItem', [locatorOf(ref), expected.id], { timeoutMs: 600_000 }));
    if (r.result === 'not_found') throw new PlatformError('not_found', r.detail);
    return { acknowledged: true, detail: r.detail };
  }

  async editItem(): Promise<StageOutcome> {
    throw new PlatformError('unsupported', 'Editing YouTube comments is disabled.');
  }

  /** Cheap check against the current page only; definitive checks need verifyMany (fresh load). */
  async verify(ref: ItemRef, exp: Expectation, signal?: AbortSignal): Promise<VerificationResult> {
    if (exp.kind !== 'deleted') throw new PlatformError('unsupported', 'Only deletion can be verified on YouTube.');
    await this.ensureAgent(signal);
    const r = await this.session.call<{ present: boolean }>('locate', [locatorOf(ref)], { signal, timeoutMs: 15_000 });
    if (r.present) return { verified: false, observed: 'present', detail: 'Still listed on the page.' };
    return { verified: false, observed: 'unknown', detail: 'Not on the current page; deletion is confirmed only after a fresh page load.' };
  }

  async verifyMany(refs: ItemRef[], exp: Expectation, signal?: AbortSignal): Promise<Map<string, VerificationResult>> {
    if (exp.kind !== 'deleted') throw new PlatformError('unsupported', 'Only deletion can be verified on YouTube.');
    const info = await this.session.reload(signal);
    if (!info.accessible) throw new PlatformError('auth_required', 'Google redirected away from your comment history after reloading (signed out?).');
    if (!info.agentReady) throw new PlatformError('page_unavailable', 'The comment history page did not reload.');
    const st = await this.agentStatus(signal);
    if (!st.pageOk) throw new PlatformError('unexpected_platform', 'The page that reloaded is not your YouTube comment history.');
    const locs = refs.map(locatorOf);
    const r = unwrap(await this.session.call<{ present: string[]; absent: string[]; unknown: string[] } | AgentError>('findAll', [locs, 80], { signal, timeoutMs: 900_000 }));
    const out = new Map<string, VerificationResult>();
    refs.forEach((ref, i) => {
      const k = locs[i]!.commentId ?? locs[i]!.fp;
      if (r.absent.includes(k)) out.set(ref.itemId, { verified: true, observed: 'deleted', detail: 'No longer listed in your Google comment history after a fresh page load.' });
      else if (r.present.includes(k)) out.set(ref.itemId, { verified: false, observed: 'present', detail: 'Still listed after a fresh page load.' });
      else out.set(ref.itemId, { verified: false, observed: 'unknown', detail: 'Could not load enough history to confirm the deletion.' });
    });
    return out;
  }

  verificationPolicy(stage: 'verify_edit' | 'verify_delete'): VerificationPolicy {
    return stage === 'verify_delete' ? { mode: 'batched', batchSize: VERIFY_BATCH_SIZE } : { mode: 'immediate' };
  }

  async release(): Promise<void> {
    await this.session.release();
  }
}
