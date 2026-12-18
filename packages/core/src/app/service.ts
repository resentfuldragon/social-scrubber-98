/**
 * ScrubberService — the application facade shared by every edition.
 *
 * It owns scanning, the local comment cache, exclusions, jobs (via the
 * BulkEngine), backups, the activity log, settings and data removal. It has
 * no knowledge of Firefox: hosts inject storage, the platform registry, and
 * a clock.
 */
import {
  type AccountIdentity,
  type AppSettings,
  type AuthStatus,
  type BackupFormat,
  type BackupMeta,
  type BackupSnapshot,
  type ContentItem,
  type ItemStatus,
  type JobRecord,
  type LogEntry,
  type LogQuery,
  type OperationKind,
  type PlatformDescriptor,
  type PlatformId,
  type TaskRecord,
  OPERATION_LABELS,
  PlatformError,
  isActiveJobState,
  isTerminalTaskState,
  metaOf,
} from '@ss98/shared-types';
import type { Collection, DocumentDatabase, KeyValueStore } from '@ss98/storage';
import type { EntitlementProvider } from '@ss98/entitlements';
import { BulkEngine, type EngineSettings } from '../engine/index.ts';
import { ActivityLog, exportLogs } from '../logger/index.ts';
import { QueueStore } from '../queue/index.ts';
import { PlatformRegistry } from '../registry/index.ts';
import { BACKUP_DISCLAIMER, exportSnapshot, toBackupItem } from '../backup/index.ts';
import { type Rng, SCRAMBLE_SIGNATURE, cryptoRng, generateRandomWords, replacementLengthFor, withScrambleSignature } from '../text/random-words.ts';
import { type Clock, type Sleep, isoNow, maskAccount, newId, preview, sleep as defaultSleep, systemClock } from '../util/index.ts';
import { ItemStore } from './item-store.ts';
import { COLLECTIONS, type ExclusionRecord, type ExclusionType, exclusionId } from './schema.ts';
import { SettingsManager } from './settings.ts';
import type {
  CreateJobRequest,
  CreateJobResponse,
  DataScope,
  ExportedFile,
  ItemListing,
  JobPreview,
  Overview,
  PlatformOverview,
  ScanState,
  ScrubberApi,
  ServiceEvent,
} from './protocol.ts';

export interface ServiceDeps {
  db: DocumentDatabase;
  kv: KeyValueStore;
  registry: PlatformRegistry;
  entitlements: EntitlementProvider;
  appVersion: string;
  clock?: Clock;
  sleep?: Sleep;
  rng?: Rng;
  /** Delay between scan pages (ms). */
  scanPageDelayMs?: number;
}

interface AccountRecord {
  id: string; // platform id
  platform: PlatformId;
  account: AccountIdentity | null;
  auth: AuthStatus | null;
  lastScanAt: string | null;
}

const MAX_AUTO_WAIT_MS = 15 * 60_000;
const THROTTLE_COOLDOWN_MS = 5 * 60_000;

function idleScan(platform: PlatformId): ScanState {
  return { platform, state: 'idle', mode: 'full', targets: [], currentTarget: null, account: null, discovered: 0, added: 0, pages: 0, label: null, warning: null, error: null, startedAt: null, finishedAt: null };
}

/** Lower-case plural noun for what a set of targets contains, e.g. "posts and comments". */
function targetsNoun(d: PlatformDescriptor, targetIds: readonly string[]): string {
  const labels = d.targets.filter((t) => targetIds.includes(t.id)).map((t) => t.label.toLowerCase());
  return labels.length ? labels.join(' and ') : 'items';
}

export function deriveItemStatus(item: ContentItem, latest: TaskRecord | undefined, excluded: boolean): ItemStatus {
  if (excluded) return 'excluded';
  if (latest) {
    if (!isTerminalTaskState(latest.state)) return 'queued';
    if (latest.partial) return 'partial';
    if (latest.state === 'completed') return 'completed';
    if (latest.state === 'failed') return 'failed';
    if (latest.state === 'skipped' && item.lifecycle === 'deleted') return 'deleted_elsewhere';
  }
  if (item.lifecycle === 'deleted') return 'deleted_elsewhere';
  return 'not_processed';
}

export class ScrubberService implements ScrubberApi {
  readonly log: ActivityLog;
  readonly engine: BulkEngine;
  readonly settings: SettingsManager;
  readonly items: ItemStore;
  readonly queue: QueueStore;
  private readonly backups: Collection<BackupSnapshot>;
  private readonly exclusions: Collection<ExclusionRecord>;
  private readonly accounts: Collection<AccountRecord>;
  private readonly clock: Clock;
  private readonly sleepFn: Sleep;
  private readonly rng: Rng;
  private readonly listeners = new Set<(e: ServiceEvent) => void>();
  private readonly scans = new Map<PlatformId, { state: ScanState; abort: AbortController | null }>();

  private constructor(private readonly deps: ServiceDeps) {
    this.clock = deps.clock ?? systemClock;
    this.sleepFn = deps.sleep ?? defaultSleep;
    this.rng = deps.rng ?? cryptoRng;
    const { db } = deps;
    this.log = new ActivityLog(db.collection<LogEntry>(COLLECTIONS.logs), this.clock);
    this.settings = new SettingsManager(deps.kv, deps.registry);
    this.items = new ItemStore(db.collection<ContentItem>(COLLECTIONS.items), () => this.settings.get().backups.storeOriginalText, this.clock);
    this.queue = new QueueStore(db.collection<JobRecord>(COLLECTIONS.jobs), db.collection<TaskRecord>(COLLECTIONS.tasks));
    this.backups = db.collection<BackupSnapshot>(COLLECTIONS.backups);
    this.exclusions = db.collection<ExclusionRecord>(COLLECTIONS.exclusions);
    this.accounts = db.collection<AccountRecord>(COLLECTIONS.accounts);
    this.engine = new BulkEngine({
      queue: this.queue,
      adapters: deps.registry,
      items: this.items,
      log: this.log,
      entitlements: deps.entitlements,
      settings: () => this.engineSettings(),
      replacementText: (job, item) =>
        withScrambleSignature(
          job.replacement?.mode === 'custom' && job.replacement.customText
            ? job.replacement.customText
            : generateRandomWords({ length: replacementLengthFor(job.replacement?.wordsLength, item?.textLength ?? null), rng: this.rng }),
        ),
      isPlatformBusy: (p) => this.scans.get(p)?.state.state === 'running',
      storeText: () => this.settings.get().backups.storeOriginalText,
      clock: this.clock,
      sleep: this.sleepFn,
    });
    this.engine.on((e) => {
      if (e.type === 'job') this.emit({ type: 'job', job: e.job });
      else if (e.type === 'task') this.emit({ type: 'task', task: e.task });
      else if (e.type === 'progress') this.emit({ type: 'progress', progress: e.progress });
      else if (e.type === 'attention') this.emit({ type: 'attention', job: e.job });
      if (e.type === 'job' && (e.job.state === 'completed' || e.job.state === 'canceled')) this.emit({ type: 'items', platform: e.job.platform });
    });
    this.log.onEntry((entry) => this.emit({ type: 'log', entry }));
    this.settings.onChange((settings) => this.emit({ type: 'settings', settings }));
  }

  /** Create the service, load settings, restore interrupted jobs and prune old data. */
  static async create(deps: ServiceDeps): Promise<ScrubberService> {
    const s = new ScrubberService(deps);
    await s.settings.load();
    const { interrupted } = await s.engine.restore();
    if (interrupted) s.emit({ type: 'attention', job: (await s.queue.listJobs()).find((j) => j.pause?.reason === 'restart')! });
    await s.maintenance().catch(() => undefined);
    s.engine.kick();
    return s;
  }

  on(fn: (e: ServiceEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: ServiceEvent): void {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        /* ignore */
      }
    }
  }

  private now(): string {
    return isoNow(this.clock);
  }

  private engineSettings(): EngineSettings {
    const p = this.settings.get().processing;
    return {
      pacingMs: (platform) => this.settings.pacingFor(platform),
      maxRetries: p.maxRetries,
      retryBackoffMs: p.retryBackoffMs,
      autoWaitOnRateLimit: p.autoWaitOnRateLimit,
      maxConsecutiveFailures: p.maxConsecutiveFailures,
      persistQueue: p.persistQueue,
      maxAutoWaitMs: MAX_AUTO_WAIT_MS,
      throttleCooldownMs: THROTTLE_COOLDOWN_MS,
    };
  }

  private descriptor(platform: PlatformId) {
    if (!this.deps.registry.has(platform)) throw new PlatformError('invalid_request', `Unknown platform "${platform}".`);
    return this.deps.registry.get(platform);
  }

  private async accountRecord(platform: PlatformId): Promise<AccountRecord> {
    return (await this.accounts.get(platform)) ?? { id: platform, platform, account: null, auth: null, lastScanAt: null };
  }

  /** The account whose cached data is shown for a platform. */
  private async displayAccount(platform: PlatformId): Promise<AccountIdentity | null> {
    const rec = await this.accountRecord(platform);
    return rec.auth?.state === 'signed_in' && rec.auth.account ? rec.auth.account : rec.account;
  }

  async maintenance(): Promise<void> {
    const s = this.settings.get();
    await this.log.prune(s.backups.logRetentionDays);
    const cutoff = this.clock.now() - s.backups.finishedJobRetentionDays * 86_400_000;
    for (const j of await this.queue.listJobs()) {
      if ((j.state === 'completed' || j.state === 'canceled') && j.finishedAt && Date.parse(j.finishedAt) < cutoff) {
        await this.queue.deleteJob(j.id);
      }
    }
  }

  // ---------------------------------------------------------------- overview

  async overview(): Promise<Overview> {
    const latest = await this.queue.latestTaskByItem();
    const platforms: PlatformOverview[] = [];
    for (const descriptor of this.deps.registry.list()) {
      const rec = await this.accountRecord(descriptor.id);
      const account = await this.displayAccount(descriptor.id);
      const counts = { discovered: 0, processed: 0, successful: 0, failed: 0, partial: 0, queued: 0 };
      if (account) {
        const items = await this.items.listForAccount(descriptor.id, account.id);
        counts.discovered = items.length;
        for (const it of items) {
          const t = latest.get(it.id);
          if (!t) continue;
          if (!isTerminalTaskState(t.state)) counts.queued++;
          else if (t.state === 'completed') {
            counts.successful++;
            counts.processed++;
          } else if (t.state === 'failed') {
            counts.failed++;
            counts.processed++;
            if (t.partial) counts.partial++;
          } else if (t.partial) {
            counts.partial++;
          }
        }
      }
      platforms.push({
        descriptor,
        auth: rec.auth,
        account,
        counts,
        scan: this.scans.get(descriptor.id)?.state ?? idleScan(descriptor.id),
        lastScanAt: rec.lastScanAt,
      });
    }
    const jobs = await this.queue.listJobs();
    return {
      appVersion: this.deps.appVersion,
      platforms,
      progress: this.engine.getProgress(),
      activeJobs: jobs.filter((j) => isActiveJobState(j.state)).length,
      attentionJobs: jobs.filter((j) => j.state === 'requires_attention' || (j.state === 'paused' && j.pause?.reason !== 'user')),
      entitlements: this.deps.entitlements.snapshot(),
      settings: this.settings.get(),
    };
  }

  // ------------------------------------------------------------ auth & scan

  async checkAuth(platform: PlatformId): Promise<AuthStatus> {
    const d = this.descriptor(platform);
    const adapter = this.deps.registry.adapter(platform);
    let auth: AuthStatus;
    try {
      await adapter.prepare();
      auth = await adapter.checkAuth();
    } catch (e) {
      const err = PlatformError.from(e);
      auth = { state: err.code === 'auth_required' ? 'signed_out' : 'unknown', account: null, detail: err.message, checkedAt: this.now() };
    }
    const rec = await this.accountRecord(platform);
    rec.auth = auth;
    if (auth.account) rec.account = auth.account;
    await this.accounts.put(rec);
    this.emit({ type: 'auth', platform, auth });
    if (auth.state === 'signed_in' && auth.account) {
      await this.log.info(`${d.name}: signed in as ${maskAccount(auth.account.displayName)}.`, { platform, operation: 'auth' });
    } else {
      await this.log.warn(`${d.name}: not signed in${auth.detail ? ` (${auth.detail})` : ''}.`, { platform, operation: 'auth' });
    }
    return auth;
  }

  async startScan(platform: PlatformId, mode: 'full' | 'refresh', target: string = 'all'): Promise<ScanState> {
    const d = this.descriptor(platform);
    const targets = target === 'all' ? d.targets.map((t) => t.id) : d.targets.filter((t) => t.id === target).map((t) => t.id);
    if (!targets.length) throw new PlatformError('invalid_request', `${d.name} has no target "${target}".`);
    if (d.capabilities.scan !== 'supported') throw new PlatformError('unsupported', `${d.name} scanning is not available.`);
    const existing = this.scans.get(platform);
    if (existing?.state.state === 'running') return existing.state;
    if (this.engine.activePlatform() === platform) {
      throw new PlatformError('invalid_request', `A ${d.name} job is running. Pause or stop it before scanning.`);
    }
    const state: ScanState = { ...idleScan(platform), state: 'running', mode, targets, startedAt: this.now(), label: 'Connecting…' };
    const abort = new AbortController();
    this.scans.set(platform, { state, abort });
    this.emit({ type: 'scan', scan: { ...state } });
    void this.runScan(platform, state, abort.signal).finally(() => {
      const cur = this.scans.get(platform);
      if (cur) cur.abort = null;
      this.engine.kick();
    });
    return { ...state };
  }

  async cancelScan(platform: PlatformId): Promise<void> {
    this.scans.get(platform)?.abort?.abort();
  }

  private async runScan(platform: PlatformId, state: ScanState, signal: AbortSignal): Promise<void> {
    const d = this.descriptor(platform);
    const adapter = this.deps.registry.adapter(platform);
    const ctx = { platform, operation: 'scan' } as const;
    const push = () => this.emit({ type: 'scan', scan: { ...state } });
    try {
      await adapter.prepare(signal);
      const auth = await adapter.checkAuth(signal);
      const rec = await this.accountRecord(platform);
      rec.auth = auth;
      if (auth.account) rec.account = auth.account;
      await this.accounts.put(rec);
      this.emit({ type: 'auth', platform, auth });
      if (auth.state !== 'signed_in' || !auth.account) {
        throw new PlatformError('auth_required', auth.detail ?? `Sign in to ${d.name} first.`);
      }
      const account = auth.account;
      state.account = account;
      const noun = targetsNoun(d, state.targets);
      await this.log.info(`${d.name} scan of ${noun} started (${state.mode === 'refresh' ? 'refresh' : 'full scan'}).`, ctx);
      // Each target (e.g. comments, then posts) is read to completion, or until a refresh finds nothing new.
      for (const target of state.targets) {
      state.currentTarget = target;
      const tLabel = d.targets.find((t) => t.id === target)?.label.toLowerCase() ?? target;
      let cursor: string | null = null;
      for (;;) {
        state.label = cursor === null ? `Reading your ${tLabel}…` : state.label;
        push();
        const page = await adapter.scan(cursor, signal, { target });
        // Never store items under the wrong account: confirm identity for every page.
        const now = await adapter.getCurrentAccount(signal);
        if (!now || now.id !== account.id) {
          throw new PlatformError('account_mismatch', `The signed-in ${d.name} account changed during the scan. Results from the new account were discarded.`);
        }
        const { added } = await this.items.upsertDiscovered(platform, account.id, page.items);
        state.pages++;
        state.discovered += page.items.length;
        state.added += added;
        state.label = page.progressLabel ?? `Read ${state.discovered} item(s)…`;
        if (page.warning) state.warning = page.warning;
        push();
        this.emit({ type: 'items', platform });
        if (page.done || !page.cursor) break;
        if (state.mode === 'refresh' && page.items.length > 0 && added === 0) {
          state.label = `Up to date: no new ${noun} since the last scan.`;
          break;
        }
        cursor = page.cursor;
        await this.sleepFn(this.deps.scanPageDelayMs ?? Math.max(1000, Math.floor(d.pacing.minimumIntervalMs / 2)), signal);
      }
      }
      state.currentTarget = null;
      state.state = 'completed';
      state.finishedAt = this.now();
      const total = await this.items.countForAccount(platform, account.id);
      if (state.label?.startsWith('Up to date') !== true) state.label = `Scan complete. ${total} item(s) in the local list.`;
      rec.lastScanAt = state.finishedAt;
      await this.accounts.put(rec);
      await this.log.info(`${state.discovered} ${d.name} ${noun} discovered (${state.added} new).`, ctx);
      if (state.warning) await this.log.warn(state.warning, ctx);
    } catch (e) {
      const err = PlatformError.from(e);
      state.finishedAt = this.now();
      if (err.code === 'canceled' || signal.aborted) {
        state.state = 'canceled';
        state.label = `Scan canceled after ${state.discovered} item(s).`;
        await this.log.warn(`${d.name} scan canceled by user after ${state.discovered} item(s).`, ctx);
      } else {
        state.state = 'failed';
        state.error = err.message;
        state.label = 'Scan failed.';
        await this.log.error(`${d.name} scan failed: ${err.message}`, ctx);
      }
    } finally {
      push();
      this.emit({ type: 'items', platform });
    }
  }

  // ------------------------------------------------------------------ items

  private async exclusionSets(platform: PlatformId): Promise<{ items: Set<string>; subreddits: Set<string>; channels: Set<string> }> {
    const ex = await this.exclusions.where('platform', platform);
    return {
      items: new Set(ex.filter((e) => e.type === 'item').map((e) => e.value)),
      subreddits: new Set(ex.filter((e) => e.type === 'subreddit').map((e) => e.value.toLowerCase())),
      channels: new Set(ex.filter((e) => e.type === 'channel').map((e) => e.value.toLowerCase())),
    };
  }

  private isExcluded(item: ContentItem, sets: Awaited<ReturnType<ScrubberService['exclusionSets']>>): boolean {
    if (sets.items.has(item.id)) return true;
    if (item.meta.subreddit && sets.subreddits.has(item.meta.subreddit.toLowerCase())) return true;
    if (item.meta.channel && sets.channels.has(item.meta.channel.toLowerCase())) return true;
    return false;
  }

  async listItems(platform: PlatformId): Promise<ItemListing> {
    this.descriptor(platform);
    const account = await this.displayAccount(platform);
    if (!account) return { account: null, items: [] };
    const [items, latest, sets] = await Promise.all([this.items.listForAccount(platform, account.id), this.queue.latestTaskByItem(), this.exclusionSets(platform)]);
    items.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    return { account, items: items.map((item) => ({ item, status: deriveItemStatus(item, latest.get(item.id), this.isExcluded(item, sets)) })) };
  }

  async listExclusions(platform: PlatformId): Promise<ExclusionRecord[]> {
    return (await this.exclusions.where('platform', platform)).sort((a, b) => a.label.localeCompare(b.label));
  }

  async addExclusions(platform: PlatformId, type: ExclusionType, values: string[]): Promise<ExclusionRecord[]> {
    this.descriptor(platform);
    const out: ExclusionRecord[] = [];
    for (const raw of values) {
      const value = type === 'subreddit' ? raw.replace(/^\/?r\//i, '').trim() : raw.trim();
      if (!value) continue;
      let label = type === 'subreddit' ? `r/${value}` : value;
      if (type === 'item') {
        const it = await this.items.get(value);
        label = it ? `${it.nativeId}: ${preview(it.text, 40) ?? '(text not stored)'}` : value;
      }
      const rec: ExclusionRecord = { id: exclusionId(platform, type, value), platform, type, value, label, createdAt: this.now() };
      await this.exclusions.put(rec);
      out.push(rec);
    }
    if (out.length) {
      await this.log.info(`${out.length} ${type} exclusion(s) added.`, { platform, operation: 'settings' });
      this.emit({ type: 'items', platform });
    }
    return out;
  }

  async removeExclusions(ids: string[]): Promise<void> {
    const recs = (await this.exclusions.getMany(ids)).filter((r): r is ExclusionRecord => !!r);
    await this.exclusions.deleteMany(ids);
    for (const p of new Set(recs.map((r) => r.platform))) this.emit({ type: 'items', platform: p });
  }

  // ------------------------------------------------------------------- jobs

  private irreversibleText(op: OperationKind, platformName: string, byType: { posts: number; comments: number }): string {
    const noun = byType.posts && byType.comments ? 'posts and comments' : byType.posts ? 'posts' : 'comments';
    const one = byType.posts && !byType.comments ? 'post' : byType.posts ? 'item' : 'comment';
    switch (op) {
      case 'delete':
        return `Deleting is permanent. ${platformName} does not offer a way to restore deleted ${noun}, and Social Scrubber 98 cannot undo it.`;
      case 'scramble':
        return `Overwriting replaces the text on the platform, ending with "${SCRAMBLE_SIGNATURE}". The original text cannot be restored there (your backup keeps a local copy).${byType.posts ? ' Post titles cannot be changed, and link posts have no text to overwrite.' : ''}`;
      case 'scramble_delete':
        return `Each ${one} is overwritten, the overwrite is verified, and then it is permanently deleted. Neither step can be undone.`;
    }
  }

  private async backupCoverage(platform: PlatformId, accountId: string, itemIds: readonly string[]): Promise<{ covered: number; latest: BackupMeta | null }> {
    const backups = (await this.backups.where('platform', platform)).filter((b) => b.accountId === accountId);
    const ids = new Set<string>();
    for (const b of backups) for (const id of b.itemIds) ids.add(id);
    const latest = backups.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return { covered: itemIds.filter((id) => ids.has(id)).length, latest: latest ? metaOf(latest) : null };
  }

  async previewJob(platform: PlatformId, operation: OperationKind, itemIds: string[]): Promise<JobPreview> {
    const d = this.descriptor(platform);
    if (!d.operations.includes(operation)) throw new PlatformError('unsupported', `${d.name} does not support ${OPERATION_LABELS[operation]}.`);
    const account = await this.displayAccount(platform);
    if (!account) throw new PlatformError('auth_required', `Check your ${d.name} sign-in first.`);
    const [items, active, sets] = await Promise.all([this.items.getMany(itemIds), this.queue.itemsWithActiveTasks(), this.exclusionSets(platform)]);
    let eligible = 0;
    let excluded = 0;
    let alreadyQueued = 0;
    let alreadyDeleted = 0;
    const byType = { posts: 0, comments: 0 };
    const sample: JobPreview['sample'] = [];
    for (const it of items) {
      if (!it || it.accountId !== account.id) continue;
      if (this.isExcluded(it, sets)) {
        excluded++;
        continue;
      }
      if (active.has(it.id)) {
        alreadyQueued++;
        continue;
      }
      if (it.lifecycle === 'deleted') {
        alreadyDeleted++;
        continue;
      }
      eligible++;
      if (it.contentType === 'post') byType.posts++;
      else byType.comments++;
      if (sample.length < 50) {
        const text = it.contentType === 'post' ? [it.meta.title, it.text].filter(Boolean).join(' — ') : it.text;
        sample.push({ id: it.id, preview: preview(text || null, 100), date: it.createdAt, context: it.meta.subreddit ? `r/${it.meta.subreddit}` : it.meta.videoTitle ?? it.meta.replyTo ?? null });
      }
    }
    const coverage = await this.backupCoverage(platform, account.id, itemIds);
    const s = this.settings.get();
    return {
      platform,
      account,
      operation,
      eligible,
      excluded,
      alreadyQueued,
      alreadyDeleted,
      byType,
      backup: { covered: coverage.covered, total: itemIds.length, latest: coverage.latest, autoSnapshot: s.backups.autoSnapshotBeforeJob && s.backups.storeOriginalText },
      irreversible: true,
      irreversibleText: this.irreversibleText(operation, d.name, byType),
      disclaimer: d.archiveDisclaimer,
      typedConfirmation: eligible >= s.general.typedConfirmationThreshold ? (operation === 'scramble' ? 'SCRAMBLE' : 'DELETE') : null,
      sample,
    };
  }

  async createJob(req: CreateJobRequest): Promise<CreateJobResponse> {
    const d = this.descriptor(req.platform);
    if (!req.confirmation.acknowledged) throw new PlatformError('confirmation_required', 'Please confirm the operation.');
    const preview0 = await this.previewJob(req.platform, req.operation, req.itemIds);
    if (preview0.typedConfirmation && req.confirmation.typed?.trim().toUpperCase() !== preview0.typedConfirmation) {
      throw new PlatformError('confirmation_required', `Type ${preview0.typedConfirmation} to confirm this operation.`);
    }
    if (this.scans.get(req.platform)?.state.state === 'running') {
      throw new PlatformError('invalid_request', `A ${d.name} scan is running. Wait for it to finish or cancel it first.`);
    }
    // Verify the live account matches what the user confirmed, right before authorizing.
    const adapter = this.deps.registry.adapter(req.platform);
    await adapter.prepare();
    const live = await adapter.getCurrentAccount();
    if (!live) throw new PlatformError('auth_required', `You are not signed in to ${d.name}.`);
    if (live.id !== req.expectedAccountId) {
      throw new PlatformError('account_mismatch', `The signed-in ${d.name} account (${live.displayName}) is not the account you confirmed. Nothing was changed.`);
    }
    const sets = await this.exclusionSets(req.platform);
    const loaded = await this.items.getMany(req.itemIds);
    const allowed: string[] = [];
    let skippedExcluded = 0;
    loaded.forEach((it, i) => {
      if (it && this.isExcluded(it, sets)) skippedExcluded++;
      else allowed.push(req.itemIds[i]!);
    });

    let backupId: string | null = null;
    const s = this.settings.get();
    if (s.backups.autoSnapshotBeforeJob && s.backups.storeOriginalText && allowed.length) {
      const meta = await this.createBackupInternal(req.platform, live, allowed, `Automatic snapshot before ${OPERATION_LABELS[req.operation]}`, 'pre_job');
      backupId = meta?.id ?? null;
    }
    const result = await this.engine.createJob({
      platform: req.platform,
      operation: req.operation,
      itemIds: allowed,
      expectedAccount: live,
      replacement: req.replacement,
      options: req.options ?? {},
      backupId,
      confirmed: true,
    });
    this.emit({ type: 'items', platform: req.platform });
    return { ...result, skippedExcluded, backupId };
  }

  pauseJob(jobId: string): Promise<JobRecord> {
    return this.engine.pause(jobId);
  }

  resumeJob(jobId: string, confirmed: boolean): Promise<JobRecord> {
    return this.engine.resume(jobId, { confirmed });
  }

  async cancelJob(jobId: string): Promise<JobRecord> {
    const j = await this.engine.cancel(jobId);
    this.emit({ type: 'items', platform: j.platform });
    return j;
  }

  retryFailed(jobId: string, confirmed: boolean): Promise<JobRecord> {
    return this.engine.retryFailed(jobId, { confirmed });
  }

  async removeJob(jobId: string): Promise<void> {
    const j = await this.queue.getJob(jobId);
    await this.engine.removeJob(jobId);
    if (j) this.emit({ type: 'items', platform: j.platform });
  }

  async listJobs(): Promise<JobRecord[]> {
    return (await this.queue.listJobs()).reverse();
  }

  listTasks(jobId: string): Promise<TaskRecord[]> {
    return this.queue.tasksFor(jobId);
  }

  // ---------------------------------------------------------------- backups

  private async snapshotItems(platform: PlatformId, account: AccountIdentity, itemIds: string[] | null): Promise<ContentItem[]> {
    if (itemIds === null) return this.items.listForAccount(platform, account.id);
    return (await this.items.getMany(itemIds)).filter((i): i is ContentItem => !!i && i.accountId === account.id);
  }

  private buildSnapshot(platform: PlatformId, account: AccountIdentity, items: ContentItem[], latest: Map<string, TaskRecord>, label: string, reason: 'manual' | 'pre_job'): BackupSnapshot {
    return {
      id: newId('bak', this.clock),
      createdAt: this.now(),
      label,
      reason,
      platform,
      accountId: account.id,
      accountName: account.displayName,
      jobId: null,
      itemCount: items.length,
      itemIds: items.map((i) => i.id),
      items: items.map((i) => toBackupItem(i, account.displayName, latest.get(i.id))),
      appVersion: this.deps.appVersion,
    };
  }

  private async createBackupInternal(platform: PlatformId, account: AccountIdentity, itemIds: string[] | null, label: string, reason: 'manual' | 'pre_job'): Promise<BackupMeta | null> {
    if (!this.settings.get().backups.storeOriginalText) return null;
    const items = await this.snapshotItems(platform, account, itemIds);
    if (!items.length) return null;
    const snap = this.buildSnapshot(platform, account, items, await this.queue.latestTaskByItem(), label, reason);
    await this.backups.put(snap);
    await this.log.info(`Backup "${label}" saved locally (${snap.itemCount} comment(s)).`, { platform, operation: 'backup' });
    this.emit({ type: 'backups' });
    return metaOf(snap);
  }

  async createBackup(platform: PlatformId, itemIds: string[] | null, label: string): Promise<BackupMeta | null> {
    const account = await this.displayAccount(platform);
    if (!account) throw new PlatformError('invalid_request', 'No comments have been scanned for this platform yet.');
    return this.createBackupInternal(platform, account, itemIds, label.trim() || 'Manual backup', 'manual');
  }

  /** Export comments directly to a file without keeping an internal copy. */
  async exportItems(platform: PlatformId, itemIds: string[] | null, format: BackupFormat): Promise<ExportedFile> {
    const account = await this.displayAccount(platform);
    if (!account) throw new PlatformError('invalid_request', 'No comments have been scanned for this platform yet.');
    const items = await this.snapshotItems(platform, account, itemIds);
    if (!items.length) throw new PlatformError('invalid_request', 'There are no comments to export.');
    const snap = this.buildSnapshot(platform, account, items, await this.queue.latestTaskByItem(), 'Exported backup', 'manual');
    // Record coverage (ids only, no text) so the confirmation dialog can report backup status.
    const record: BackupSnapshot = this.settings.get().backups.storeOriginalText ? snap : { ...snap, items: [] };
    await this.backups.put({ ...record, label: `Exported ${format.toUpperCase()} file` });
    this.emit({ type: 'backups' });
    await this.log.info(`Exported ${items.length} comment(s) as ${format.toUpperCase()}.`, { platform, operation: 'backup' });
    return exportSnapshot(snap, format);
  }

  async listBackups(): Promise<BackupMeta[]> {
    return (await this.backups.all()).map(metaOf).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async exportBackup(id: string, format: BackupFormat): Promise<ExportedFile> {
    const snap = await this.backups.get(id);
    if (!snap) throw new PlatformError('invalid_request', 'Backup not found.');
    if (snap.items.length === 0 && snap.itemCount > 0) {
      throw new PlatformError('invalid_request', 'This record only tracks which comments were exported; it holds no comment text (text storage was disabled).');
    }
    return exportSnapshot(snap, format);
  }

  async deleteBackup(id: string): Promise<void> {
    await this.backups.delete(id);
    await this.log.info('Internal backup removed.', { operation: 'backup' });
    this.emit({ type: 'backups' });
  }

  // ------------------------------------------------------------------- logs

  queryLogs(q: LogQuery): Promise<LogEntry[]> {
    return this.log.query(q);
  }

  async clearLogs(): Promise<void> {
    await this.log.clear();
    await this.log.info('Activity log cleared.', { operation: 'data' });
  }

  async exportLogs(format: 'txt' | 'json', q: LogQuery): Promise<ExportedFile> {
    return exportLogs(await this.log.query(q), format);
  }

  // --------------------------------------------------------------- settings

  async getSettings(): Promise<AppSettings> {
    return this.settings.get();
  }

  async saveSettings(next: AppSettings): Promise<AppSettings> {
    const before = this.settings.get();
    const saved = await this.settings.save(next);
    if (before.backups.storeOriginalText && !saved.backups.storeOriginalText) {
      const n = await this.items.stripStoredText();
      await this.log.info(`Original comment text storage disabled; removed stored text from ${n} comment(s).`, { operation: 'settings' });
    } else {
      await this.log.info('Settings saved.', { operation: 'settings' });
    }
    return saved;
  }

  // ------------------------------------------------------------ data removal

  async clearData(scope: DataScope): Promise<void> {
    const ctx = { operation: 'data' } as const;
    const busy = (await this.queue.listJobs()).some((j) => isActiveJobState(j.state));
    if ((scope === 'history' || scope === 'items' || scope === 'all') && busy) {
      throw new PlatformError('invalid_request', 'Stop or finish all queued jobs before clearing comments or operation history.');
    }
    if (scope === 'items' || scope === 'all') {
      const n = await this.items.clear();
      await this.deps.db.collection(COLLECTIONS.exclusions).clear();
      await this.accounts.clear();
      await this.log.info(`Cleared ${n} cached comment(s).`, ctx);
    }
    if (scope === 'history' || scope === 'all') {
      await this.deps.db.collection(COLLECTIONS.tasks).clear();
      await this.deps.db.collection(COLLECTIONS.jobs).clear();
      await this.log.info('Operation history cleared.', ctx);
    }
    if (scope === 'backups' || scope === 'all') {
      await this.backups.clear();
      await this.log.info('Internal backups removed.', ctx);
      this.emit({ type: 'backups' });
    }
    if (scope === 'settings' || scope === 'all') {
      await this.settings.reset();
      await this.log.info('Settings reset to defaults.', ctx);
    }
    if (scope === 'logs' || scope === 'all') {
      await this.log.clear();
      await this.log.info('Activity log cleared.', ctx);
    }
    for (const d of this.deps.registry.list()) this.emit({ type: 'items', platform: d.id });
  }
}

export { BACKUP_DISCLAIMER };
