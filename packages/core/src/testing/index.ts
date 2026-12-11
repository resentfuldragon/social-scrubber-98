/**
 * DEVELOPMENT / TEST FIXTURES ONLY.
 *
 * A fully in-memory platform adapter used by automated tests and the UI
 * development harness. It never touches a real account. It is exported from
 * the `@ss98/core/testing` entry point, which production bundles do not import.
 */
import {
  type AccountIdentity,
  type AuthStatus,
  type DiscoveredItem,
  type Expectation,
  type ItemRef,
  type PlatformAdapter,
  type PlatformDescriptor,
  type ScanOptions,
  type ScanPage,
  type StageOutcome,
  type VerificationPolicy,
  type VerificationResult,
  PlatformError,
  operationsForCapabilities,
} from '@ss98/shared-types';

export const FIXTURE_NOTICE = 'DEVELOPMENT FIXTURE — synthetic data, not a real account.';

export interface MockComment {
  nativeId: string;
  text: string;
  createdAt: string;
  context: string;
  score: number;
  deleted: boolean;
  isReply: boolean;
  /** Fixture posts (as opposed to comments). */
  post?: { title: string; linkUrl: string | null };
}

export type MockOp = 'auth' | 'account' | 'scan' | 'delete' | 'edit' | 'verify' | 'verifyMany' | 'prepare';

export interface MockFailure {
  (op: MockOp, nativeId: string | null, call: number): PlatformError | null | undefined;
}

export interface MockAdapterOptions {
  descriptor?: Partial<PlatformDescriptor>;
  account?: AccountIdentity | null;
  comments?: MockComment[];
  pageSize?: number;
  editable?: boolean;
  verification?: VerificationPolicy;
  /** Return an error to inject for a given call. */
  fail?: MockFailure;
  /** Deletions acknowledged but silently not persisted (simulates throttling). */
  dropDeletes?: (nativeId: string, call: number) => boolean;
  /** Artificial latency per call (ms). Uses real timers. */
  latencyMs?: number;
  /** Adjust discovered items (e.g. to give fixtures YouTube-style metadata). */
  decorate?: (c: MockComment, item: DiscoveredItem) => DiscoveredItem;
}

export function mockDescriptor(id = 'mock', overrides: Partial<PlatformDescriptor> = {}): PlatformDescriptor {
  const capabilities = overrides.capabilities ?? {
    checkAuth: 'supported',
    identifyAccount: 'supported',
    scan: 'supported',
    delete: 'supported',
    edit: 'supported',
    verify: 'supported',
  };
  return {
    id,
    name: overrides.name ?? 'Mockbook',
    iconId: overrides.iconId ?? 'forum',
    contentTypes: overrides.contentTypes ?? ['comment', 'reply'],
    targets: overrides.targets ?? [{ id: 'comments', label: 'Comments', contentTypes: ['comment', 'reply'] }],
    capabilities,
    operations: overrides.operations ?? operationsForCapabilities(capabilities),
    filterFields: overrides.filterFields ?? ['subreddit', 'excludedSubreddits', 'score', 'length'],
    columns: overrides.columns ?? [
      { id: 'preview', label: 'Comment', width: 320 },
      { id: 'date', label: 'Date', width: 130 },
      { id: 'context', label: 'Subreddit', width: 120 },
      { id: 'score', label: 'Score', width: 60 },
      { id: 'status', label: 'Status', width: 120 },
    ],
    contextLabel: overrides.contextLabel ?? 'Subreddit',
    integration: overrides.integration ?? {
      method: 'In-memory fixture',
      summary: FIXTURE_NOTICE,
      startUrl: 'about:blank',
      hostPermissions: [],
      verification: 'In-memory state check.',
      requiresVisiblePage: false,
    },
    pacing: overrides.pacing ?? { minimumIntervalMs: 0, defaultIntervalMs: 0 },
    limitations: overrides.limitations ?? [FIXTURE_NOTICE],
    compliance: overrides.compliance ?? { status: 'personal_use_unreviewed', notes: FIXTURE_NOTICE, releaseBlockers: [] },
    archiveDisclaimer: overrides.archiveDisclaimer ?? 'Fixture disclaimer.',
  };
}

const SAMPLE_WORDS = 'the quick brown fox jumps over a lazy dog while reading old forum threads about retro computers and floppy disks'.split(' ');

/** Generate synthetic comments for tests and the dev harness. */
export function makeMockComments(n: number, opts: { contexts?: string[]; start?: number; prefix?: string; postEvery?: number } = {}): MockComment[] {
  const contexts = opts.contexts ?? ['retrobattlestations', 'vintagecomputing', 'pcmasterrace', 'AskHistorians'];
  const start = opts.start ?? Date.UTC(2024, 0, 1);
  const out: MockComment[] = [];
  for (let i = 0; i < n; i++) {
    const words = Array.from({ length: 5 + (i % 9) }, (_, k) => SAMPLE_WORDS[(i * 7 + k * 3) % SAMPLE_WORDS.length]);
    out.push({
      nativeId: `${opts.prefix ?? 'c'}${i.toString(36)}`,
      text: `[fixture] ${words.join(' ')} #${i}`,
      createdAt: new Date(start + i * 3_600_000 * 7).toISOString(),
      context: contexts[i % contexts.length]!,
      score: ((i * 37) % 50) - 5,
      deleted: false,
      isReply: i % 3 === 0,
    });
    if (opts.postEvery && i % opts.postEvery === 1) {
      const last = out[out.length - 1]!;
      last.isReply = false;
      last.post = { title: `[fixture] Post title ${i}: ${words.slice(0, 4).join(' ')}`, linkUrl: i % 4 === 1 ? `https://example.com/fixture/${i}` : null };
      if (last.post.linkUrl) last.text = '';
    }
  }
  return out;
}

export class MockPlatformAdapter implements PlatformAdapter {
  readonly descriptor: PlatformDescriptor;
  account: AccountIdentity | null;
  readonly comments = new Map<string, MockComment & { body: string; editedTo: string | null }>();
  readonly calls: { op: MockOp; nativeId: string | null }[] = [];
  private readonly counters = new Map<string, number>();
  private readonly opts: MockAdapterOptions;

  constructor(opts: MockAdapterOptions = {}) {
    this.opts = opts;
    const base = mockDescriptor(opts.descriptor?.id ?? 'mock', opts.descriptor ?? {});
    if (opts.editable === false) {
      base.capabilities = { ...base.capabilities, edit: 'disabled' };
      base.operations = operationsForCapabilities(base.capabilities);
    }
    this.descriptor = base;
    this.account = opts.account === undefined ? { platform: base.id, id: 'acct-1', displayName: 'u/fixture_user' } : opts.account;
    for (const c of opts.comments ?? []) this.comments.set(c.nativeId, { ...c, body: c.text, editedTo: null });
  }

  private async tick(op: MockOp, nativeId: string | null, signal?: AbortSignal): Promise<void> {
    this.calls.push({ op, nativeId });
    if (this.opts.latencyMs) await new Promise((r) => setTimeout(r, this.opts.latencyMs));
    if (signal?.aborted) throw new PlatformError('canceled', 'Canceled.');
    const key = `${op}:${nativeId ?? ''}`;
    const n = (this.counters.get(key) ?? 0) + 1;
    this.counters.set(key, n);
    const err = this.opts.fail?.(op, nativeId, n);
    if (err) throw err;
  }

  callCount(op: MockOp, nativeId?: string): number {
    return this.calls.filter((c) => c.op === op && (nativeId === undefined || c.nativeId === nativeId)).length;
  }

  async prepare(signal?: AbortSignal): Promise<void> {
    await this.tick('prepare', null, signal);
  }

  async checkAuth(signal?: AbortSignal): Promise<AuthStatus> {
    await this.tick('auth', null, signal);
    return { state: this.account ? 'signed_in' : 'signed_out', account: this.account, detail: this.account ? null : 'Signed out (fixture).', checkedAt: new Date().toISOString() };
  }

  async getCurrentAccount(signal?: AbortSignal): Promise<AccountIdentity | null> {
    await this.tick('account', null, signal);
    return this.account;
  }

  private decorate(c: MockComment, item: DiscoveredItem): DiscoveredItem {
    return this.opts.decorate ? this.opts.decorate(c, item) : item;
  }

  async scan(cursor: string | null, signal?: AbortSignal, options?: ScanOptions): Promise<ScanPage> {
    await this.tick('scan', cursor, signal);
    const size = this.opts.pageSize ?? 25;
    const start = cursor ? Number(cursor) : 0;
    const target = this.descriptor.targets.find((t) => t.id === options?.target) ?? this.descriptor.targets[0]!;
    const typeOf = (c: MockComment) => (c.post ? 'post' : c.isReply ? 'reply' : 'comment');
    const live = [...this.comments.values()]
      .filter((c) => !c.deleted && target.contentTypes.includes(typeOf(c)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const page = live.slice(start, start + size);
    const items: DiscoveredItem[] = page.map((c) => this.decorate(c, {
      nativeId: c.nativeId,
      contentType: typeOf(c),
      text: c.body,
      createdAt: c.createdAt,
      createdAtLabel: null,
      permalink: `https://www.reddit.com/r/${c.context}/comments/fixture/_/${c.nativeId}/`,
      meta: c.post
        ? { subreddit: c.context, score: c.score, title: c.post.title, linkUrl: c.post.linkUrl }
        : { subreddit: c.context, score: c.score, isReply: c.isReply, threadTitle: `Fixture thread about ${c.context}` },
      locator: c.post ? { isSelf: !c.post.linkUrl } : {},
    }));
    const next = start + size < live.length ? String(start + size) : null;
    return { items, cursor: next, done: next === null, progressLabel: `Fixture page ${Math.floor(start / size) + 1}`, warning: null };
  }

  private mustOwn(expected: AccountIdentity): void {
    if (!this.account) throw new PlatformError('auth_required', 'Signed out (fixture).');
    if (this.account.id !== expected.id) throw new PlatformError('account_mismatch', 'Account changed (fixture).');
  }

  async deleteItem(ref: ItemRef, expected: AccountIdentity): Promise<StageOutcome> {
    await this.tick('delete', ref.nativeId);
    this.mustOwn(expected);
    const c = this.comments.get(ref.nativeId);
    if (!c) throw new PlatformError('not_found', 'No such comment (fixture).');
    const n = this.counters.get(`delete:${ref.nativeId}`) ?? 1;
    if (!this.opts.dropDeletes?.(ref.nativeId, n)) c.deleted = true;
    return { acknowledged: true, detail: 'Deleted (fixture).' };
  }

  async editItem(ref: ItemRef, text: string, expected: AccountIdentity): Promise<StageOutcome> {
    await this.tick('edit', ref.nativeId);
    if (this.descriptor.capabilities.edit !== 'supported') throw new PlatformError('unsupported', 'Editing disabled.');
    this.mustOwn(expected);
    const c = this.comments.get(ref.nativeId);
    if (!c || c.deleted) throw new PlatformError('not_found', 'No such comment (fixture).');
    if (c.post?.linkUrl) throw new PlatformError('edit_refused', 'Link posts have no text that can be overwritten (fixture).');
    c.body = text;
    c.editedTo = text;
    return { acknowledged: true, detail: 'Edited (fixture).' };
  }

  private check(ref: ItemRef, exp: Expectation): VerificationResult {
    const c = this.comments.get(ref.nativeId);
    if (exp.kind === 'deleted') {
      if (!c || c.deleted) return { verified: true, observed: 'deleted', detail: 'Gone (fixture).' };
      return { verified: false, observed: 'present', detail: 'Still present (fixture).' };
    }
    if (!c || c.deleted) return { verified: false, observed: 'deleted', detail: 'Deleted, cannot verify edit.' };
    return c.body === exp.text ? { verified: true, observed: 'edited', detail: 'Body matches replacement.' } : { verified: false, observed: 'unchanged', detail: 'Body differs.' };
  }

  async verify(ref: ItemRef, exp: Expectation, signal?: AbortSignal): Promise<VerificationResult> {
    await this.tick('verify', ref.nativeId, signal);
    return this.check(ref, exp);
  }

  async verifyMany(refs: ItemRef[], exp: Expectation, signal?: AbortSignal): Promise<Map<string, VerificationResult>> {
    await this.tick('verifyMany', null, signal);
    return new Map(refs.map((r) => [r.itemId, this.check(r, exp)]));
  }

  verificationPolicy(): VerificationPolicy {
    return this.opts.verification ?? { mode: 'immediate' };
  }

  async release(): Promise<void> {}
}
