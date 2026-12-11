/**
 * Bluesky adapter (background / host side).
 *  - Account: the handle shown in the signed-in bsky.app window, resolved to a DID.
 *  - Scan: every post record in the user's repository (complete, exact post/reply split).
 *  - Delete: Bluesky's own Delete post button in the signed-in bsky.app window.
 *  - Verify: the repository no longer contains the record (AT Protocol getRecord).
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
import { AtprotoClient, type AtprotoClientOptions, type RepoRecord, isDid, isRkey, parseAtUri } from './api.ts';
import { type BskyAgentError, type BskyStatus, isBskyAgentError } from './agent/index.ts';
import { BSKY_HOME_URL, blueskyDescriptor, postUrl } from './descriptor.ts';

export type BlueskyAdapterOptions = AtprotoClientOptions;

function toPlatformError(e: BskyAgentError): PlatformError {
  switch (e.error) {
    case 'account_mismatch':
      return new PlatformError('account_mismatch', e.message);
    case 'signed_out':
      return new PlatformError('auth_required', e.message);
    case 'hidden':
      return new PlatformError('page_unavailable', e.message);
    case 'rate_limited':
      return new PlatformError('rate_limited', e.message, { retryAfterMs: 5 * 60_000 });
    case 'page_error':
      return new PlatformError('network', e.message);
    case 'not_owner':
      return new PlatformError('not_owner', e.message);
    default:
      return new PlatformError('unexpected_platform', e.message);
  }
}

function unwrap<T>(v: T | BskyAgentError): T {
  if (isBskyAgentError(v)) throw toPlatformError(v);
  return v;
}

interface Cursor {
  did: string;
  handle: string;
  repoCursor: string | null;
  checked: number;
  found: number;
}

export function recordToItem(r: RepoRecord, did: string, extra: { likes?: number; replyToHandle?: string | null } = {}): DiscoveredItem | null {
  const at = parseAtUri(r.uri);
  if (!at || at.did !== did || at.collection !== 'app.bsky.feed.post' || !isRkey(at.rkey)) return null;
  const v = r.value;
  const isReply = !!v.reply && typeof v.reply === 'object';
  const created = typeof v.createdAt === 'string' && !Number.isNaN(Date.parse(v.createdAt)) ? new Date(v.createdAt).toISOString() : null;
  const parent = isReply && typeof v.reply?.parent?.uri === 'string' ? parseAtUri(v.reply.parent.uri) : null;
  return {
    nativeId: at.rkey,
    contentType: isReply ? 'reply' : 'post',
    text: typeof v.text === 'string' ? v.text : '',
    createdAt: created,
    createdAtLabel: null,
    permalink: postUrl(did, at.rkey),
    meta: {
      isReply,
      score: extra.likes ?? null,
      replyTo: isReply ? (extra.replyToHandle ? `@${extra.replyToHandle}` : parent ? parent.did : null) : undefined,
    },
    locator: { did, rkey: at.rkey, uri: r.uri },
  };
}

export class BlueskyAdapter implements PlatformAdapter {
  readonly descriptor = blueskyDescriptor;
  private readonly api: AtprotoClient;

  constructor(
    private readonly session: PageSession,
    opts: BlueskyAdapterOptions,
  ) {
    this.api = new AtprotoClient(opts);
  }

  private async pageStatus(signal?: AbortSignal): Promise<BskyStatus> {
    return this.session.call<BskyStatus>('status', [], { signal, timeoutMs: 15_000 });
  }

  async prepare(signal?: AbortSignal): Promise<void> {
    const info = await this.session.ensureReady({ url: BSKY_HOME_URL, reusePrefixes: ['https://bsky.app/'], visible: true, signal });
    if (!info.accessible) throw new PlatformError('page_unavailable', 'bsky.app did not open in the worker window.');
    if (!info.agentReady) throw new PlatformError('page_unavailable', 'The bsky.app page did not finish loading.');
  }

  private async ensureAgent(signal?: AbortSignal): Promise<void> {
    const info = await this.session.info();
    if (!info?.agentReady) await this.prepare(signal);
  }

  /** Signed-in account on bsky.app, identified by its DID (stable even if the handle changes). */
  private async account(signal?: AbortSignal): Promise<{ identity: AccountIdentity; handle: string } | null> {
    await this.ensureAgent(signal);
    const st = await this.pageStatus(signal);
    if (!st.handle) return null;
    const did = await this.api.resolveHandle(st.handle, signal);
    const handle = isDid(st.handle) ? st.handle : st.handle.toLowerCase();
    return { identity: { platform: 'bluesky', id: did, displayName: isDid(handle) ? handle : `@${handle}` }, handle };
  }

  async checkAuth(signal?: AbortSignal): Promise<AuthStatus> {
    await this.prepare(signal);
    const checkedAt = new Date().toISOString();
    const st = await this.pageStatus(signal);
    if (!st.handle) {
      return {
        state: st.signedIn === 'no' ? 'signed_out' : 'unknown',
        account: null,
        detail: st.signedIn === 'no' ? 'Sign in to bsky.app in the worker window, then try again.' : 'Could not read the signed-in Bluesky account from bsky.app.',
        checkedAt,
      };
    }
    const a = await this.account(signal);
    return { state: 'signed_in', account: a!.identity, detail: null, checkedAt };
  }

  async getCurrentAccount(signal?: AbortSignal): Promise<AccountIdentity | null> {
    return (await this.account(signal))?.identity ?? null;
  }

  async scan(cursorRaw: string | null, signal?: AbortSignal, options?: ScanOptions): Promise<ScanPage> {
    const target = options?.target === 'comments' ? 'comments' : 'posts';
    const noun = target === 'comments' ? 'replies' : 'posts';
    let cur: Cursor;
    if (cursorRaw === null) {
      const a = await this.account(signal);
      if (!a) throw new PlatformError('auth_required', 'Sign in to bsky.app first.');
      cur = { did: a.identity.id, handle: a.handle, repoCursor: null, checked: 0, found: 0 };
    } else {
      cur = JSON.parse(cursorRaw) as Cursor;
    }
    const pds = await this.api.resolvePds(cur.did, signal);
    const page = await this.api.listPosts(pds, cur.did, cur.repoCursor, signal);
    const wanted = page.records.filter((r) => (target === 'comments') === !!r.value.reply);
    // Best-effort enrichment: like counts and the handle of the account replied to.
    const likes = wanted.length ? await this.api.likeCounts(wanted.map((r) => r.uri), signal).catch(() => new Map<string, number>()) : new Map<string, number>();
    const parentDids = wanted.map((r) => (typeof r.value.reply?.parent?.uri === 'string' ? parseAtUri(r.value.reply.parent.uri)?.did : undefined)).filter((d): d is string => !!d);
    const handles = parentDids.length ? await this.api.handles(parentDids, signal).catch(() => new Map<string, string>()) : new Map<string, string>();
    const items = wanted
      .map((r) => {
        const pdid = typeof r.value.reply?.parent?.uri === 'string' ? parseAtUri(r.value.reply.parent.uri)?.did : undefined;
        return recordToItem(r, cur.did, { likes: likes.get(r.uri), replyToHandle: pdid ? handles.get(pdid) ?? null : null });
      })
      .filter((i): i is DiscoveredItem => !!i);
    cur.checked += page.records.length;
    cur.found += items.length;
    cur.repoCursor = page.cursor;
    const label = `Reading @${cur.handle} ${noun}: ${cur.found} found (${cur.checked} records checked)`;
    if (!page.cursor) return { items, cursor: null, done: true, progressLabel: label, warning: null };
    return { items, cursor: JSON.stringify(cur), done: false, progressLabel: label, warning: null };
  }

  private refOf(ref: ItemRef): { did: string; rkey: string } {
    const did = typeof ref.locator?.did === 'string' ? ref.locator.did : ref.accountId;
    const rkey = typeof ref.locator?.rkey === 'string' ? ref.locator.rkey : ref.nativeId;
    if (!isDid(did) || !isRkey(rkey)) throw new PlatformError('invalid_request', 'Not a Bluesky post reference.');
    return { did, rkey };
  }

  async deleteItem(ref: ItemRef, expected: AccountIdentity): Promise<StageOutcome> {
    const { did, rkey } = this.refOf(ref);
    if (did !== expected.id) throw new PlatformError('not_owner', 'This post is not in the job account\'s repository.');
    // Confirm the signed-in bsky.app account is the job account right before acting.
    const a = await this.account();
    if (!a) throw new PlatformError('auth_required', 'No signed-in Bluesky account on bsky.app.');
    if (a.identity.id !== expected.id) throw new PlatformError('account_mismatch', `bsky.app is signed in as ${a.identity.displayName}, not ${expected.displayName}.`);
    const info = await this.session.navigate(postUrl(did, rkey));
    if (!info.accessible || !info.agentReady) throw new PlatformError('page_unavailable', 'The post page did not load.');
    const r = unwrap(await this.session.call<{ result: 'deleted' | 'not_found'; detail: string } | BskyAgentError>('deletePost', [rkey, a.handle], { timeoutMs: 90_000 }));
    if (r.result === 'not_found') throw new PlatformError('not_found', r.detail);
    return { acknowledged: true, detail: r.detail };
  }

  async editItem(): Promise<StageOutcome> {
    throw new PlatformError('unsupported', 'Bluesky posts cannot be overwritten.');
  }

  /** Independent check through the AT Protocol: the record must be gone from the repository. */
  async verify(ref: ItemRef, exp: Expectation, signal?: AbortSignal): Promise<VerificationResult> {
    if (exp.kind !== 'deleted') throw new PlatformError('unsupported', 'Only deletion can be verified on Bluesky.');
    const { did, rkey } = this.refOf(ref);
    const pds = await this.api.resolvePds(did, signal);
    const exists = await this.api.postExists(pds, did, rkey, signal);
    return exists
      ? { verified: false, observed: 'present', detail: 'The post is still in your Bluesky repository.' }
      : { verified: true, observed: 'deleted', detail: 'Your Bluesky repository no longer contains this post (AT Protocol getRecord).' };
  }

  verificationPolicy(): VerificationPolicy {
    return { mode: 'immediate' };
  }

  async release(): Promise<void> {
    await this.session.release();
  }
}
