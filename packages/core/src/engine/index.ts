/**
 * Bulk processing engine.
 *
 * Firefox-independent: everything platform- or browser-specific arrives
 * through injected interfaces (PlatformAdapter, Collection, Clock, Sleep).
 *
 * Safety properties:
 *  - One job, one task, one stage at a time (sequential by default).
 *  - Every stage result is persisted before the next stage starts, so a
 *    restart resumes at the right stage.
 *  - The signed-in account is re-checked before every task; a different
 *    account pauses the job immediately.
 *  - Interrupted destructive stages are re-verified before being re-executed.
 *  - Jobs interrupted by a restart require explicit confirmation to resume.
 *  - Unexpected platform behaviour stops the job instead of guessing.
 */
import {
  type AccountIdentity,
  type ContentItem,
  type ItemLifecycle,
  type ItemRef,
  type JobOptions,
  type JobRecord,
  type JobState,
  type OperationKind,
  type PauseReason,
  type PlatformAdapter,
  type PlatformId,
  type ReplacementSpec,
  type StageKind,
  type StageRecord,
  type TaskRecord,
  type WaitInfo,
  OPERATION_LABELS,
  PlatformError,
  STAGE_LABELS,
  contentNoun,
  isTerminalTaskState,
  toErrorInfo,
  toItemRef,
} from '@ss98/shared-types';
import { type EntitlementProvider, requireFeature } from '@ss98/entitlements';
import type { ActivityLog } from '../logger/index.ts';
import { QueueStore, computeTotals, isPartial, newStages, taskIdOf } from '../queue/index.ts';
import { type Clock, type Sleep, isAbortError, isoNow, maskAccount, newId, preview, sleep as defaultSleep, systemClock } from '../util/index.ts';

export interface EngineSettings {
  /** Already clamped to the platform minimum. */
  pacingMs(platform: PlatformId): number;
  maxRetries: number;
  retryBackoffMs: number;
  autoWaitOnRateLimit: boolean;
  maxConsecutiveFailures: number;
  persistQueue: boolean;
  /** Longest automatic rate-limit wait before pausing for the user. */
  maxAutoWaitMs: number;
  /** Cooldown after a batch whose deletions did not persist. */
  throttleCooldownMs: number;
}

export interface ItemAccess {
  get(itemId: string): Promise<ContentItem | undefined>;
  getMany(itemIds: readonly string[]): Promise<(ContentItem | undefined)[]>;
  setLifecycle(itemId: string, lifecycle: ItemLifecycle): Promise<void>;
}

export interface AdapterSource {
  adapter(platform: PlatformId): PlatformAdapter;
}

export interface EngineDeps {
  queue: QueueStore;
  adapters: AdapterSource;
  items: ItemAccess;
  log: ActivityLog;
  entitlements: EntitlementProvider;
  settings: () => EngineSettings;
  /** Produce the replacement text for an edit stage. */
  replacementText: (job: JobRecord, item: ContentItem | undefined) => string;
  /** Lets the host block a platform while e.g. a scan uses the same worker page. */
  isPlatformBusy?: (platform: PlatformId) => boolean;
  /** Whether original text may be persisted (affects task previews). */
  storeText?: () => boolean;
  clock?: Clock;
  sleep?: Sleep;
}

export interface JobProgress {
  jobId: string;
  platform: PlatformId;
  operation: OperationKind;
  state: JobState;
  totals: JobRecord['totals'];
  currentTaskId: string | null;
  currentNativeId: string | null;
  currentPreview: string | null;
  stage: StageKind | null;
  stageLabel: string;
  /** Finished (completed + failed + skipped + canceled) / total, 0–100. */
  percent: number;
  /** Null until enough tasks have been timed to give an honest estimate. */
  etaMs: number | null;
  wait: WaitInfo | null;
  pendingVerification: number;
}

export type EngineEvent =
  | { type: 'job'; job: JobRecord }
  | { type: 'task'; task: TaskRecord }
  | { type: 'progress'; progress: JobProgress | null }
  | { type: 'attention'; job: JobRecord };

export interface CreateJobInput {
  platform: PlatformId;
  operation: OperationKind;
  itemIds: readonly string[];
  expectedAccount: AccountIdentity;
  replacement: ReplacementSpec | null;
  options?: JobOptions;
  backupId?: string | null;
  /** Must be true: the user explicitly confirmed this bulk operation. */
  confirmed: boolean;
}

export interface CreateJobResult {
  job: JobRecord;
  skippedDuplicates: number;
  skippedAlreadyDeleted: number;
  skippedNotOwned: number;
  skippedMissing: number;
}

interface RunControl {
  pause: boolean;
  cancel: boolean;
  abort: AbortController;
}

type StageResult = 'ok' | 'deferred' | 'failed' | 'stop' | 'interrupted' | 'skip_task';
type TaskResult = 'done' | 'deferred' | 'failed' | 'skipped' | 'stop' | 'interrupted';

const MIN_ETA_SAMPLES = 3;

export class BulkEngine {
  private readonly clock: Clock;
  private readonly sleepFn: Sleep;
  private readonly listeners = new Set<(e: EngineEvent) => void>();
  private loopPromise: Promise<void> | null = null;
  private control: RunControl | null = null;
  private activeJob: JobRecord | null = null;
  private activeTasks = new Map<string, TaskRecord>();
  private progress: JobProgress | null = null;
  private durations: number[] = [];
  private batch: TaskRecord[] = [];
  private consecutiveRateLimits = 0;
  private consecutiveThrottles = 0;
  private accountCheckFailures = 0;
  private currentRun: Promise<void> | null = null;

  constructor(private readonly deps: EngineDeps) {
    this.clock = deps.clock ?? systemClock;
    this.sleepFn = deps.sleep ?? defaultSleep;
  }

  // ---------------------------------------------------------------- events

  on(fn: (e: EngineEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: EngineEvent): void {
    for (const l of this.listeners) {
      try {
        l(e);
      } catch {
        /* listener errors never affect processing */
      }
    }
  }

  private now(): string {
    return isoNow(this.clock);
  }

  getProgress(): JobProgress | null {
    return this.progress;
  }

  activePlatform(): PlatformId | null {
    return this.activeJob?.platform ?? null;
  }

  isRunning(): boolean {
    return this.loopPromise !== null;
  }

  /** Resolves when the processing loop is idle (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.loopPromise) await this.loopPromise;
  }

  // -------------------------------------------------------------- lifecycle

  /**
   * Called once at startup. Jobs that were running or queued when the browser
   * closed are paused and must be explicitly re-confirmed by the user.
   */
  async restore(): Promise<{ interrupted: number }> {
    const { queue, log } = this.deps;
    const settings = this.deps.settings();
    let interrupted = 0;
    for (const job of await queue.listJobs()) {
      if (job.state !== 'running' && job.state !== 'pending' && job.state !== 'paused' && job.state !== 'requires_attention') continue;
      const tasks = await queue.tasksFor(job.id);
      let changed = false;
      for (const t of tasks) {
        if (t.state === 'in_progress') {
          t.state = 'paused';
          for (const s of t.stages) if (s.state === 'in_progress') s.state = 'pending';
          t.updatedAt = this.now();
          changed = true;
        }
      }
      if (job.state === 'running' || job.state === 'pending') {
        interrupted++;
        if (!settings.persistQueue) {
          for (const t of tasks) if (!isTerminalTaskState(t.state)) t.state = 'canceled';
          job.state = 'canceled';
          job.finishedAt = this.now();
          await log.warn(`Job ${job.id} was canceled after a restart (queue persistence is disabled).`, { platform: job.platform, operation: job.operation, jobId: job.id });
        } else {
          job.state = 'paused';
          job.pause = {
            reason: 'restart',
            message: 'Interrupted by a browser restart or extension reload. Review and confirm to resume.',
            at: this.now(),
          };
          job.requiresConfirmation = true;
          await log.paused(`${OPERATION_LABELS[job.operation]} job ${job.id} was interrupted and needs confirmation before it resumes.`, {
            platform: job.platform,
            operation: job.operation,
            jobId: job.id,
          });
        }
        changed = true;
      }
      job.wait = null;
      if (changed) {
        job.totals = computeTotals(tasks);
        job.updatedAt = this.now();
        await queue.putTasks(tasks);
        await queue.putJob(job);
      }
    }
    return { interrupted };
  }

  // -------------------------------------------------------------- commands

  async createJob(input: CreateJobInput): Promise<CreateJobResult> {
    const { queue, items, entitlements, log } = this.deps;
    if (!input.confirmed) {
      throw new PlatformError('confirmation_required', 'Destructive operations must be explicitly confirmed.');
    }
    const adapter = this.deps.adapters.adapter(input.platform);
    if (!adapter.descriptor.operations.includes(input.operation)) {
      throw new PlatformError('unsupported', `${adapter.descriptor.name} does not support "${OPERATION_LABELS[input.operation]}".`);
    }
    requireFeature(entitlements, 'basic_comment_deletion');
    if (input.operation !== 'delete') requireFeature(entitlements, 'comment_scrambling');
    if (input.replacement?.mode === 'custom') {
      requireFeature(entitlements, 'custom_replacement_text');
      if (!input.replacement.customText?.trim()) throw new PlatformError('invalid_request', 'Custom replacement text is empty.');
    }
    if (input.operation !== 'delete' && !input.replacement) {
      throw new PlatformError('invalid_request', 'A replacement text option is required for scrambling.');
    }
    const max = entitlements.snapshot().maxItemsPerJob;
    if (max !== null && input.itemIds.length > max) {
      throw new PlatformError('invalid_request', `This edition can process at most ${max} comments per job.`);
    }
    if (input.itemIds.length === 0) throw new PlatformError('invalid_request', 'No comments selected.');

    const active = await queue.itemsWithActiveTasks();
    const unique = [...new Set(input.itemIds)];
    const loaded = await items.getMany(unique);
    const now = this.now();
    const jobId = newId('job', this.clock);
    const tasks: TaskRecord[] = [];
    const res = { skippedDuplicates: 0, skippedAlreadyDeleted: 0, skippedNotOwned: 0, skippedMissing: 0 };
    const storeText = this.deps.storeText?.() ?? true;
    let order = 0;
    for (let i = 0; i < unique.length; i++) {
      const id = unique[i]!;
      const item = loaded[i];
      if (!item) {
        res.skippedMissing++;
        continue;
      }
      if (item.platform !== input.platform || item.accountId !== input.expectedAccount.id) {
        res.skippedNotOwned++;
        continue;
      }
      if (active.has(id)) {
        res.skippedDuplicates++;
        continue;
      }
      const task: TaskRecord = {
        id: taskIdOf(jobId, id),
        jobId,
        itemId: id,
        platform: input.platform,
        accountId: item.accountId,
        nativeId: item.nativeId,
        contentType: item.contentType,
        operation: input.operation,
        order: order++,
        state: 'pending',
        stages: newStages(input.operation),
        attempts: 0,
        lastError: null,
        replacementText: null,
        partial: false,
        preview: storeText ? preview(item.text, 80) : null,
        skipReason: null,
        createdAt: now,
        updatedAt: now,
      };
      if (item.lifecycle === 'deleted') {
        task.state = 'skipped';
        task.skipReason = 'Already deleted.';
        res.skippedAlreadyDeleted++;
      }
      tasks.push(task);
    }
    if (tasks.length === 0 || tasks.every((t) => t.state === 'skipped')) {
      throw new PlatformError('invalid_request', 'None of the selected comments can be processed (already queued, deleted, or not owned by this account).');
    }

    const job: JobRecord = {
      id: jobId,
      platform: input.platform,
      account: input.expectedAccount,
      operation: input.operation,
      replacement: input.replacement,
      options: input.options ?? {},
      state: 'pending',
      pause: null,
      wait: null,
      requiresConfirmation: false,
      totals: computeTotals(tasks),
      backupId: input.backupId ?? null,
      createdAt: now,
      authorizedAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: now,
    };
    await queue.putTasks(tasks);
    await queue.putJob(job);
    await log.info(
      `${OPERATION_LABELS[job.operation]} job ${job.id} authorized for ${job.totals.total - job.totals.skipped} item(s) on ${adapter.descriptor.name} as ${maskAccount(job.account.displayName)}.`,
      { platform: job.platform, operation: job.operation, jobId: job.id },
    );
    this.emit({ type: 'job', job });
    this.kick();
    return { job, ...res };
  }

  async pause(jobId: string): Promise<JobRecord> {
    const job = await this.mustGetJob(jobId);
    if (this.activeJob?.id === jobId && this.control) {
      this.control.pause = true;
      this.control.abort.abort();
      await this.idleOf(jobId);
      return (await this.deps.queue.getJob(jobId)) ?? job;
    }
    if (job.state === 'pending') {
      return this.setPausedInactive(job, 'user', 'Paused by user.');
    }
    return job;
  }

  async resume(jobId: string, opts: { confirmed: boolean }): Promise<JobRecord> {
    const { queue, log } = this.deps;
    const job = await this.mustGetJob(jobId);
    if (job.state !== 'paused' && job.state !== 'requires_attention') return job;
    if (job.requiresConfirmation && !opts.confirmed) {
      throw new PlatformError('confirmation_required', 'This job was interrupted. Confirm that you want destructive processing to resume.');
    }
    if (!opts.confirmed && job.pause && (job.pause.reason === 'account_changed' || job.pause.reason === 'session_expired' || job.pause.reason === 'restart')) {
      throw new PlatformError('confirmation_required', 'Confirm the account before resuming.');
    }
    // Verify the original account before continuing.
    const adapter = this.deps.adapters.adapter(job.platform);
    await adapter.prepare();
    const current = await adapter.getCurrentAccount();
    if (!current) throw new PlatformError('auth_required', `Sign in to ${adapter.descriptor.name} as ${job.account.displayName} first.`);
    if (current.id !== job.account.id) {
      throw new PlatformError('account_mismatch', `Signed in as ${current.displayName}, but this job belongs to ${job.account.displayName}. Switch back to the original account to resume.`);
    }
    const tasks = await queue.tasksFor(jobId);
    for (const t of tasks) {
      if (t.state === 'paused' || t.state === 'requires_attention') {
        t.state = 'pending';
        t.updatedAt = this.now();
      }
    }
    job.state = 'pending';
    job.pause = null;
    job.wait = null;
    job.requiresConfirmation = false;
    job.totals = computeTotals(tasks);
    job.updatedAt = this.now();
    await queue.putTasks(tasks);
    await queue.putJob(job);
    await log.info(`Job ${job.id} resumed by user.`, { platform: job.platform, operation: job.operation, jobId });
    this.emit({ type: 'job', job });
    this.kick();
    return job;
  }

  async cancel(jobId: string): Promise<JobRecord> {
    const job = await this.mustGetJob(jobId);
    if (this.activeJob?.id === jobId && this.control) {
      this.control.cancel = true;
      this.control.abort.abort();
      await this.idleOf(jobId);
      return (await this.deps.queue.getJob(jobId)) ?? job;
    }
    if (job.state === 'completed' || job.state === 'canceled') return job;
    const tasks = await this.deps.queue.tasksFor(jobId);
    return this.finalizeCanceled(job, tasks);
  }

  /** Re-queue failed tasks. The caller must have re-confirmed with the user. */
  async retryFailed(jobId: string, opts: { confirmed: boolean }): Promise<JobRecord> {
    const { queue, log } = this.deps;
    if (!opts.confirmed) throw new PlatformError('confirmation_required', 'Retrying failed comments must be confirmed.');
    const job = await this.mustGetJob(jobId);
    if (this.activeJob?.id === jobId) throw new PlatformError('invalid_request', 'Wait for the job to stop before retrying failed comments.');
    const tasks = await queue.tasksFor(jobId);
    let n = 0;
    for (const t of tasks) {
      if (t.state !== 'failed') continue;
      t.state = 'pending';
      t.partial = false;
      t.lastError = null;
      for (const s of t.stages) {
        if (s.state === 'failed') {
          s.state = 'pending';
          s.error = null;
          s.attempts = 0;
        }
      }
      t.updatedAt = this.now();
      n++;
    }
    if (n === 0) return job;
    job.state = 'pending';
    job.pause = null;
    job.wait = null;
    job.finishedAt = null;
    job.requiresConfirmation = false;
    job.totals = computeTotals(tasks);
    job.updatedAt = this.now();
    await queue.putTasks(tasks);
    await queue.putJob(job);
    await log.info(`Retrying ${n} failed comment(s) in job ${job.id}.`, { platform: job.platform, operation: job.operation, jobId });
    this.emit({ type: 'job', job });
    this.kick();
    return job;
  }

  async removeJob(jobId: string): Promise<void> {
    const job = await this.mustGetJob(jobId);
    if (job.state !== 'completed' && job.state !== 'canceled') {
      throw new PlatformError('invalid_request', 'Only finished or canceled jobs can be removed. Stop the job first.');
    }
    await this.deps.queue.deleteJob(jobId);
  }

  /** Start the processing loop if it is not already running. */
  kick(): void {
    if (this.loopPromise) return;
    this.loopPromise = this.loop()
      .catch(async (e) => {
        await this.deps.log.error(`Task engine stopped unexpectedly: ${PlatformError.from(e).message}`, { operation: 'system' });
      })
      .finally(() => {
        this.loopPromise = null;
      });
  }

  // ------------------------------------------------------------ internals

  private async mustGetJob(id: string): Promise<JobRecord> {
    const j = await this.deps.queue.getJob(id);
    if (!j) throw new PlatformError('invalid_request', `Job ${id} not found.`);
    return j;
  }

  private async idleOf(jobId: string): Promise<void> {
    while (this.activeJob?.id === jobId && this.currentRun) {
      await this.currentRun;
    }
  }

  private async loop(): Promise<void> {
    for (;;) {
      const job = await this.nextRunnableJob();
      if (!job) return;
      const run = this.runJob(job);
      this.currentRun = run.catch(() => undefined);
      try {
        await run;
      } finally {
        this.currentRun = null;
      }
    }
  }

  private async nextRunnableJob(): Promise<JobRecord | null> {
    const jobs = await this.deps.queue.listJobs();
    for (const j of jobs) {
      if (j.state !== 'pending') continue;
      if (this.deps.isPlatformBusy?.(j.platform)) continue;
      return j;
    }
    return null;
  }

  private async saveTask(task: TaskRecord): Promise<void> {
    task.updatedAt = this.now();
    this.activeTasks.set(task.id, task);
    await this.deps.queue.putTask(task);
    this.emit({ type: 'task', task });
  }

  private async saveJob(job: JobRecord): Promise<void> {
    job.totals = computeTotals(this.activeJob?.id === job.id ? this.activeTasks.values() : await this.deps.queue.tasksFor(job.id));
    job.updatedAt = this.now();
    await this.deps.queue.putJob(job);
    this.emit({ type: 'job', job });
  }

  private updateProgress(job: JobRecord, task: TaskRecord | null, stage: StageKind | null, label?: string): void {
    const totals = computeTotals(this.activeTasks.values());
    const finished = totals.completed + totals.failed + totals.skipped + totals.canceled;
    const remaining = totals.total - finished;
    let etaMs: number | null = null;
    if (this.durations.length >= MIN_ETA_SAMPLES && remaining > 0) {
      const recent = this.durations.slice(-20);
      etaMs = Math.round((recent.reduce((a, b) => a + b, 0) / recent.length) * remaining);
    }
    this.progress = {
      jobId: job.id,
      platform: job.platform,
      operation: job.operation,
      state: job.state,
      totals,
      currentTaskId: task?.id ?? null,
      currentNativeId: task?.nativeId ?? null,
      currentPreview: task?.preview ?? null,
      stage,
      stageLabel: label ?? (stage ? STAGE_LABELS[stage] : job.state === 'running' ? 'Preparing…' : ''),
      percent: totals.total ? Math.floor((finished / totals.total) * 100) : 0,
      etaMs,
      wait: job.wait,
      pendingVerification: this.batch.length,
    };
    this.emit({ type: 'progress', progress: this.progress });
  }

  private async runJob(job: JobRecord): Promise<void> {
    const { log, queue } = this.deps;
    const ctl: RunControl = { pause: false, cancel: false, abort: new AbortController() };
    this.control = ctl;
    this.activeJob = job;
    this.activeTasks = new Map((await queue.tasksFor(job.id)).map((t) => [t.id, t]));
    this.durations = [];
    this.batch = [];
    this.consecutiveRateLimits = 0;
    this.consecutiveThrottles = 0;
    this.accountCheckFailures = 0;
    const ctx = { platform: job.platform, operation: job.operation, jobId: job.id } as const;

    try {
      job.state = 'running';
      job.startedAt ??= this.now();
      job.pause = null;
      job.wait = null;
      await this.saveJob(job);
      await log.info(`${OPERATION_LABELS[job.operation]} job ${job.id} started.`, ctx);
      this.updateProgress(job, null, null, 'Preparing…');

      const adapter = this.deps.adapters.adapter(job.platform);
      try {
        await adapter.prepare(ctl.abort.signal);
      } catch (e) {
        if (await this.handleControl(job, ctl)) return;
        await this.pauseForError(job, null, PlatformError.from(e));
        return;
      }

      let consecutiveFailures = 0;
      for (;;) {
        if (await this.handleControl(job, ctl)) return;

        // Account safety: never continue under a different account.
        const accountOk = await this.verifyAccount(job, adapter, ctl);
        if (accountOk === 'stop') return;
        if (accountOk === 'interrupted') continue;

        const task = this.nextTask();
        if (!task) {
          if (this.batch.length) {
            const r = await this.flushBatch(job, adapter, ctl);
            if (r === 'stop') return;
            continue;
          }
          await this.finishJob(job);
          return;
        }

        const started = this.clock.now();
        const result = await this.processTask(job, task, adapter, ctl);
        if (result === 'stop') return;
        if (result === 'interrupted') continue;
        if (result === 'failed') {
          consecutiveFailures++;
          if (consecutiveFailures >= this.deps.settings().maxConsecutiveFailures) {
            await this.setPaused(job, 'too_many_failures', `Paused after ${consecutiveFailures} consecutive failures. Review the errors before resuming.`, 'requires_attention');
            return;
          }
        } else {
          consecutiveFailures = 0;
        }

        const policy = adapter.verificationPolicy('verify_delete');
        if (policy.mode === 'batched' && this.batch.length >= policy.batchSize) {
          const r = await this.flushBatch(job, adapter, ctl);
          if (r === 'stop') return;
        }

        if (this.nextTask()) {
          try {
            await this.sleepFn(this.deps.settings().pacingMs(job.platform), ctl.abort.signal);
          } catch {
            /* paused/canceled during pacing — handled at loop top */
          }
        }
        this.durations.push(this.clock.now() - started);
        this.updateProgress(job, null, null, 'Working…');
      }
    } finally {
      this.control = null;
      this.activeJob = null;
      this.batch = [];
      this.progress = null;
      this.emit({ type: 'progress', progress: null });
    }
  }

  /** Returns true when the job stopped because of a pause or cancel request. */
  private async handleControl(job: JobRecord, ctl: RunControl): Promise<boolean> {
    if (ctl.cancel) {
      // Edits and deletions that already reached the platform are verified before the job closes,
      // so they are recorded as done (or overwritten, not deleted) rather than canceled.
      const adapter = this.deps.adapters.adapter(job.platform);
      if (this.batch.length) await this.flushBatch(job, adapter, new RunControlNoAbort()).catch(() => undefined);
      await this.verifySentStages(job, adapter).catch(() => undefined);
      await this.finalizeCanceled(job, [...this.activeTasks.values()]);
      return true;
    }
    if (ctl.pause) {
      await this.setPaused(job, 'user', 'Paused by user.', 'paused');
      return true;
    }
    return false;
  }

  /**
   * On Stop: for each unfinished task whose edit or deletion has been sent but not yet verified,
   * run that one verification (nothing new is sent to the platform).
   */
  private async verifySentStages(job: JobRecord, adapter: PlatformAdapter): Promise<void> {
    const ctx = { platform: job.platform, operation: job.operation, jobId: job.id } as const;
    for (const task of this.activeTasks.values()) {
      if (isTerminalTaskState(task.state)) continue;
      const i = task.stages.findIndex((s) => s.state !== 'completed' && s.state !== 'skipped');
      const stage = task.stages[i];
      const sent = task.stages[i - 1];
      if (!stage || (stage.kind !== 'verify_edit' && stage.kind !== 'verify_delete')) continue;
      if (!sent || sent.state !== 'completed' || (sent.kind !== 'edit' && sent.kind !== 'delete')) continue;
      if (adapter.verificationPolicy(stage.kind).mode !== 'immediate') continue;
      const item = await this.deps.items.get(task.itemId);
      if (!item) continue;
      try {
        const v = await adapter.verify(toItemRef(item), this.expectationFor(task, stage.kind), new AbortController().signal);
        stage.detail = v.detail;
        if (v.verified) {
          stage.state = 'completed';
          stage.completedAt = this.now();
        }
      } catch {
        continue; // left unverified; it is canceled below
      }
      if (task.stages.every((s) => s.state === 'completed' || s.state === 'skipped')) {
        await this.completeTask(job, task, item.id);
        await this.deps.log.success(this.successMessage(job, task), ctx);
      } else {
        await this.saveTask(task);
      }
    }
  }

  private nextTask(): TaskRecord | null {
    const inBatch = new Set(this.batch.map((t) => t.id));
    let best: TaskRecord | null = null;
    for (const t of this.activeTasks.values()) {
      if (inBatch.has(t.id)) continue;
      if (t.state !== 'pending' && t.state !== 'paused' && t.state !== 'requires_attention' && t.state !== 'in_progress') continue;
      if (!best || t.order < best.order) best = t;
    }
    return best;
  }

  private async verifyAccount(job: JobRecord, adapter: PlatformAdapter, ctl: RunControl): Promise<'ok' | 'stop' | 'interrupted'> {
    let account: AccountIdentity | null;
    try {
      account = await adapter.getCurrentAccount(ctl.abort.signal);
    } catch (e) {
      const err = PlatformError.from(e);
      if (err.code === 'canceled' || isAbortError(e)) return 'interrupted';
      if (err.code === 'auth_required' || err.code === 'account_mismatch' || err.code === 'unexpected_platform') {
        await this.pauseForError(job, null, err);
        return 'stop';
      }
      this.accountCheckFailures++;
      const r = await this.handleTransient(job, null, err, ctl, this.accountCheckFailures);
      return r === 'retry' ? 'interrupted' : 'stop';
    }
    this.accountCheckFailures = 0;
    if (!account) {
      await this.setPaused(job, 'session_expired', `Your ${adapter.descriptor.name} session has expired or you signed out. Sign in as ${job.account.displayName}, then resume.`, 'requires_attention');
      return 'stop';
    }
    if (account.id !== job.account.id) {
      await this.setPaused(
        job,
        'account_changed',
        `The signed-in ${adapter.descriptor.name} account changed (now ${account.displayName}). Processing paused to protect the other account. Switch back to ${job.account.displayName} and resume.`,
        'requires_attention',
      );
      return 'stop';
    }
    return 'ok';
  }

  private expectationFor(task: TaskRecord, kind: StageKind): { kind: 'deleted' } | { kind: 'edited'; text: string } {
    if (kind === 'edit' || kind === 'verify_edit') return { kind: 'edited', text: task.replacementText ?? '' };
    return { kind: 'deleted' };
  }

  private async processTask(job: JobRecord, task: TaskRecord, adapter: PlatformAdapter, ctl: RunControl): Promise<TaskResult> {
    const { items, log } = this.deps;
    const item = await items.get(task.itemId);
    const ctx = { platform: job.platform, operation: job.operation, jobId: job.id } as const;
    if (!item) {
      task.state = 'skipped';
      task.skipReason = 'Comment is no longer in the local cache.';
      await this.saveTask(task);
      await this.saveJob(job);
      return 'skipped';
    }
    if (item.accountId !== job.account.id) {
      task.state = 'skipped';
      task.skipReason = 'Comment does not belong to the job account.';
      await this.saveTask(task);
      await this.saveJob(job);
      return 'skipped';
    }
    const ref = toItemRef(item);
    task.state = 'in_progress';
    task.attempts++;
    await this.saveTask(task);

    for (const stage of task.stages) {
      if (stage.state === 'completed' || stage.state === 'skipped') continue;
      this.updateProgress(job, task, stage.kind);
      const r = await this.runStage(job, task, stage, ref, item, adapter, ctl);
      if (r === 'ok') continue;
      if (r === 'deferred') {
        await this.saveJob(job);
        return 'deferred';
      }
      if (r === 'skip_task') {
        await this.saveJob(job);
        return 'skipped';
      }
      if (r === 'failed') {
        await this.saveJob(job);
        return 'failed';
      }
      if (r === 'interrupted') {
        task.state = 'pending';
        await this.saveTask(task);
        return 'interrupted';
      }
      return 'stop';
    }

    await this.completeTask(job, task, item.id);
    await log.success(this.successMessage(job, task), ctx);
    return 'done';
  }

  private successMessage(job: JobRecord, task: TaskRecord): string {
    const name = this.deps.adapters.adapter(job.platform).descriptor.name;
    const noun = contentNoun(task.contentType ?? 'comment');
    const editSkipped = task.stages.find((s) => s.kind === 'edit')?.state === 'skipped';
    switch (job.operation) {
      case 'delete':
        return `${name} ${noun} ${task.nativeId} successfully deleted (verified).`;
      case 'scramble':
        return `${name} ${noun} ${task.nativeId} successfully overwritten (verified).`;
      case 'scramble_delete':
        return editSkipped
          ? `${name} ${noun} ${task.nativeId} could not be overwritten (platform refused) and was deleted (verified).`
          : `${name} ${noun} ${task.nativeId} overwritten and deleted (both verified).`;
    }
  }

  private async completeTask(job: JobRecord, task: TaskRecord, itemId: string): Promise<void> {
    task.state = 'completed';
    task.partial = false;
    task.lastError = null;
    await this.saveTask(task);
    await this.deps.items.setLifecycle(itemId, job.operation === 'scramble' ? 'edited' : 'deleted');
    await this.saveJob(job);
  }

  private async runStage(
    job: JobRecord,
    task: TaskRecord,
    stage: StageRecord,
    ref: ItemRef,
    item: ContentItem,
    adapter: PlatformAdapter,
    ctl: RunControl,
  ): Promise<StageResult> {
    const isVerify = stage.kind === 'verify_delete' || stage.kind === 'verify_edit';
    if (isVerify) {
      const policy = adapter.verificationPolicy(stage.kind as 'verify_delete' | 'verify_edit');
      if (policy.mode === 'batched' && adapter.verifyMany) {
        if (!this.batch.some((t) => t.id === task.id)) this.batch.push(task);
        stage.detail = 'Awaiting batch verification after page reload.';
        await this.saveTask(task);
        return 'deferred';
      }
    }

    // A destructive stage that was started before (interrupted or retried) is checked first,
    // so an action that already reached the platform is never repeated blindly.
    if (!isVerify && stage.startedAt && stage.attempts > 0) {
      const pre = await this.preCheck(task, stage, ref, adapter, ctl);
      if (pre === 'done') return 'ok';
    }

    if (stage.kind === 'edit' && task.replacementText === null) {
      task.replacementText = this.deps.replacementText(job, item);
    }
    stage.state = 'in_progress';
    stage.startedAt ??= this.now();
    stage.attempts++;
    await this.saveTask(task);

    for (;;) {
      try {
        await this.execStage(job, task, stage, ref, adapter, ctl);
        stage.state = 'completed';
        stage.completedAt = this.now();
        stage.error = null;
        await this.saveTask(task);
        this.consecutiveRateLimits = 0;
        return 'ok';
      } catch (e) {
        const err = PlatformError.from(e);
        const d = await this.handleStageError(job, task, stage, ref, adapter, err, ctl);
        if (d === 'retry') {
          stage.attempts++;
          stage.state = 'in_progress';
          await this.saveTask(task);
          continue;
        }
        return d;
      }
    }
  }

  private async preCheck(task: TaskRecord, stage: StageRecord, ref: ItemRef, adapter: PlatformAdapter, ctl: RunControl): Promise<'done' | 'proceed'> {
    if (stage.kind === 'edit' && task.replacementText === null) return 'proceed';
    try {
      const v = await adapter.verify(ref, this.expectationFor(task, stage.kind), ctl.abort.signal);
      if (v.verified) {
        stage.state = 'completed';
        stage.completedAt = this.now();
        stage.detail = 'Already applied before the interruption (verified).';
        await this.saveTask(task);
        return 'done';
      }
    } catch {
      /* fall through and execute normally */
    }
    return 'proceed';
  }

  private async execStage(job: JobRecord, task: TaskRecord, stage: StageRecord, ref: ItemRef, adapter: PlatformAdapter, ctl: RunControl): Promise<void> {
    switch (stage.kind) {
      case 'edit': {
        // Destructive calls are not aborted mid-flight; pause takes effect after they return.
        const out = await adapter.editItem(ref, task.replacementText ?? '', job.account);
        stage.detail = out.detail;
        return;
      }
      case 'delete': {
        const out = await adapter.deleteItem(ref, job.account);
        stage.detail = out.detail;
        return;
      }
      case 'verify_edit':
      case 'verify_delete': {
        const v = await adapter.verify(ref, this.expectationFor(task, stage.kind), ctl.abort.signal);
        stage.detail = v.detail;
        if (!v.verified) {
          throw new PlatformError('verification_failed', v.detail ?? (stage.kind === 'verify_edit' ? 'The overwrite could not be confirmed.' : 'The deletion could not be confirmed.'));
        }
        return;
      }
    }
  }

  private async failTask(job: JobRecord, task: TaskRecord, stage: StageRecord | null, err: PlatformError): Promise<'failed'> {
    if (stage) {
      stage.state = 'failed';
      stage.error = err.message;
    }
    task.state = 'failed';
    task.lastError = toErrorInfo(err, this.now());
    task.partial = isPartial(task);
    await this.saveTask(task);
    const ctx = { platform: job.platform, operation: job.operation, jobId: job.id } as const;
    const noun = contentNoun(task.contentType ?? 'comment');
    await this.deps.log.error(`${noun.charAt(0).toUpperCase()}${noun.slice(1)} ${task.nativeId}: ${err.message}${task.partial ? ` (${noun} was overwritten but NOT deleted)` : ''}`, ctx);
    return 'failed';
  }

  private async handleStageError(
    job: JobRecord,
    task: TaskRecord,
    stage: StageRecord,
    ref: ItemRef,
    adapter: PlatformAdapter,
    err: PlatformError,
    ctl: RunControl,
  ): Promise<'retry' | StageResult> {
    const settings = this.deps.settings();
    switch (err.code) {
      case 'canceled':
        stage.state = 'pending';
        await this.saveTask(task);
        return 'interrupted';

      case 'rate_limited':
      case 'network':
      case 'page_unavailable': {
        const r = await this.handleTransient(job, task, err, ctl, stage.attempts);
        if (r === 'retry') return 'retry';
        stage.state = 'pending';
        await this.saveTask(task);
        return r === 'interrupted' ? 'interrupted' : 'stop';
      }

      case 'auth_required':
        stage.state = 'pending';
        await this.markAttention(task);
        await this.setPaused(job, 'session_expired', `Sign-in required: ${err.message} Sign in as ${job.account.displayName}, then resume.`, 'requires_attention');
        return 'stop';

      case 'account_mismatch':
        stage.state = 'pending';
        await this.markAttention(task);
        await this.setPaused(job, 'account_changed', `${err.message} Processing paused to protect the other account.`, 'requires_attention');
        return 'stop';

      case 'unexpected_platform':
        stage.state = 'pending';
        await this.markAttention(task);
        await this.setPaused(job, 'unexpected_platform', `Stopped safely: ${err.message}`, 'requires_attention');
        return 'stop';

      case 'not_owner':
        stage.state = 'skipped';
        task.state = 'skipped';
        task.skipReason = 'The platform reports this comment is not owned by the signed-in account.';
        await this.saveTask(task);
        await this.deps.log.warn(`Comment ${task.nativeId} skipped: not owned by the signed-in account.`, { platform: job.platform, operation: job.operation, jobId: job.id });
        return 'skip_task';

      case 'not_found': {
        if (stage.kind === 'delete') {
          // The comment could not be located to delete it; the verification stage decides whether it is gone.
          stage.state = 'completed';
          stage.completedAt = this.now();
          stage.detail = `Comment could not be located (${err.message}); verifying whether it is already deleted.`;
          await this.saveTask(task);
          return 'ok';
        }
        if (stage.kind === 'edit') {
          try {
            const v = await adapter.verify(ref, { kind: 'deleted' }, ctl.abort.signal);
            if (v.verified) {
              for (const s of task.stages) if (s.state !== 'completed') s.state = 'skipped';
              task.state = 'skipped';
              task.skipReason = 'Comment was already deleted.';
              await this.saveTask(task);
              await this.deps.items.setLifecycle(task.itemId, 'deleted');
              return 'skip_task';
            }
          } catch {
            /* fall through to failure */
          }
        }
        return this.failTask(job, task, stage, new PlatformError('not_found', `Comment could not be located. ${err.message}`));
      }

      case 'edit_refused':
        if (stage.kind === 'edit' && job.operation === 'scramble_delete' && job.options.deleteIfEditRefused) {
          stage.state = 'skipped';
          stage.detail = `Overwrite refused by platform (${err.message}); deleting without overwrite as configured.`;
          const ve = task.stages.find((s) => s.kind === 'verify_edit');
          if (ve) {
            ve.state = 'skipped';
            ve.detail = 'Skipped: overwrite was refused.';
          }
          await this.saveTask(task);
          await this.deps.log.warn(`Comment ${task.nativeId} could not be overwritten (${err.message}); deleting without overwrite.`, { platform: job.platform, operation: job.operation, jobId: job.id });
          return 'ok';
        }
        return this.failTask(job, task, stage, err);

      case 'verification_failed':
        if (stage.attempts < 3) {
          // Platforms can take a moment to reflect changes; re-check a few times before failing.
          try {
            await this.sleepFn(Math.min(settings.retryBackoffMs, 4000) * stage.attempts, ctl.abort.signal);
          } catch {
            stage.state = 'pending';
            await this.saveTask(task);
            return 'interrupted';
          }
          return 'retry';
        }
        return this.failTask(job, task, stage, err);

      default:
        return this.failTask(job, task, stage, err);
    }
  }

  private async markAttention(task: TaskRecord): Promise<void> {
    task.state = 'requires_attention';
    await this.saveTask(task);
  }

  /**
   * Shared handling for rate limits and transient network/page failures.
   * Returns `retry` after waiting, or `stop` after pausing the job.
   */
  private async handleTransient(job: JobRecord, task: TaskRecord | null, err: PlatformError, ctl: RunControl, attempts: number): Promise<'retry' | 'stop' | 'interrupted'> {
    const settings = this.deps.settings();
    const ctx = { platform: job.platform, operation: job.operation, jobId: job.id } as const;
    if (err.code === 'rate_limited') {
      this.consecutiveRateLimits++;
      const wait = Math.max(err.retryAfterMs ?? 60_000, 5_000);
      if (settings.autoWaitOnRateLimit && wait <= settings.maxAutoWaitMs && this.consecutiveRateLimits <= 5) {
        await this.deps.log.warn(`Platform rate limit detected. Waiting ${Math.ceil(wait / 1000)}s before continuing.`, ctx);
        const ok = await this.cooldown(job, 'rate_limited', `Waiting for the platform rate limit to reset.`, wait, ctl);
        return ok ? 'retry' : 'interrupted';
      }
      if (task) await this.markAttention(task);
      await this.setPaused(job, 'rate_limited', `Platform rate limit detected (${err.message}). Paused; resume later.`, 'paused');
      return 'stop';
    }
    // network / page_unavailable
    if (attempts <= settings.maxRetries) {
      const backoff = settings.retryBackoffMs * 2 ** Math.max(0, attempts - 1);
      await this.deps.log.warn(`${err.message} Retrying in ${Math.ceil(backoff / 1000)}s (attempt ${attempts} of ${settings.maxRetries}).`, ctx);
      const ok = await this.cooldown(job, err.code === 'network' ? 'network' : 'page_unavailable', err.message, backoff, ctl);
      return ok ? 'retry' : 'interrupted';
    }
    if (task) await this.markAttention(task);
    await this.setPaused(job, err.code === 'network' ? 'network' : 'page_unavailable', `${err.message} Paused after ${settings.maxRetries} retries.`, 'requires_attention');
    return 'stop';
  }

  private async pauseForError(job: JobRecord, task: TaskRecord | null, err: PlatformError): Promise<void> {
    const reasonFor: Partial<Record<string, PauseReason>> = {
      auth_required: 'session_expired',
      account_mismatch: 'account_changed',
      rate_limited: 'rate_limited',
      network: 'network',
      page_unavailable: 'page_unavailable',
    };
    if (task) await this.markAttention(task);
    await this.setPaused(job, reasonFor[err.code] ?? 'unexpected_platform', err.message, 'requires_attention');
  }

  /** Visible, abortable wait while the job stays in the running state. */
  private async cooldown(job: JobRecord, reason: PauseReason, message: string, ms: number, ctl: RunControl): Promise<boolean> {
    job.wait = { reason, message, until: new Date(this.clock.now() + ms).toISOString() };
    await this.saveJob(job);
    this.updateProgress(job, null, null, message);
    try {
      await this.sleepFn(ms, ctl.abort.signal);
      return true;
    } catch {
      return false;
    } finally {
      job.wait = null;
      await this.saveJob(job);
    }
  }

  private async flushBatch(job: JobRecord, adapter: PlatformAdapter, ctl: RunControl | RunControlNoAbort): Promise<'ok' | 'stop'> {
    const tasks = [...this.batch];
    if (!tasks.length) return 'ok';
    const ctx = { platform: job.platform, operation: job.operation, jobId: job.id } as const;
    const items = await this.deps.items.getMany(tasks.map((t) => t.itemId));
    const refs: ItemRef[] = [];
    items.forEach((it) => {
      if (it) refs.push(toItemRef(it));
    });
    this.updateProgress(job, null, 'verify_delete', `Verifying ${tasks.length} deletion(s) after a fresh page load…`);

    let results: Map<string, { verified: boolean; observed: string; detail: string | null }>;
    for (;;) {
      try {
        results = await adapter.verifyMany!(refs, { kind: 'deleted' }, ctl.abort.signal);
        break;
      } catch (e) {
        const err = PlatformError.from(e);
        if (err.code === 'canceled') return 'stop';
        if (err.code === 'rate_limited' || err.code === 'network' || err.code === 'page_unavailable') {
          const r = await this.handleTransient(job, null, err, ctl as RunControl, 1);
          if (r === 'retry') continue;
          return 'stop';
        }
        await this.pauseForError(job, null, err);
        return 'stop';
      }
    }

    this.batch = [];
    let notPersisted = 0;
    const maxRetries = this.deps.settings().maxRetries;
    for (const task of tasks) {
      const stage = task.stages.find((s) => s.kind === 'verify_delete')!;
      const r = results.get(task.itemId);
      if (r?.verified) {
        stage.state = 'completed';
        stage.completedAt = this.now();
        stage.detail = r.detail ?? 'Not present after a fresh page load.';
        await this.completeTask(job, task, task.itemId);
        await this.deps.log.success(this.successMessage(job, task), ctx);
        continue;
      }
      if (r?.observed === 'present') {
        notPersisted++;
        if (task.attempts <= maxRetries) {
          // The platform showed the deletion but did not persist it; redo the delete later.
          const del = task.stages.find((s) => s.kind === 'delete')!;
          del.state = 'pending';
          del.startedAt = null;
          del.attempts = 0;
          stage.state = 'pending';
          stage.detail = 'Still present after page reload; deletion will be retried.';
          task.state = 'pending';
          await this.saveTask(task);
          await this.deps.log.warn(`Comment ${task.nativeId} reappeared after a page reload; the deletion did not persist and will be retried.`, ctx);
          continue;
        }
        await this.failTask(job, task, stage, new PlatformError('verification_failed', 'Deletion did not persist: the comment is still listed after a fresh page load.'));
        continue;
      }
      await this.failTask(job, task, stage, new PlatformError('verification_failed', r?.detail ?? 'Deletion could not be confirmed after a fresh page load.'));
    }
    await this.saveJob(job);

    if (notPersisted > 0 && notPersisted * 2 >= tasks.length) {
      this.consecutiveThrottles++;
      const settings = this.deps.settings();
      const msg = `${notPersisted} of ${tasks.length} deletions did not persist after reload. The platform appears to be throttling deletions.`;
      await this.deps.log.warn(msg, ctx);
      if (ctl instanceof RunControlNoAbort) return 'ok';
      if (settings.autoWaitOnRateLimit && this.consecutiveThrottles <= 3) {
        // If the cooldown is interrupted by pause/cancel, the main loop handles it.
        await this.cooldown(job, 'verification_throttled', 'Cooling down: deletions are not persisting.', settings.throttleCooldownMs, ctl);
        return 'ok';
      }
      await this.setPaused(job, 'verification_throttled', `${msg} Paused; try again later.`, 'requires_attention');
      return 'stop';
    }
    this.consecutiveThrottles = 0;
    return 'ok';
  }

  private async setPaused(job: JobRecord, reason: PauseReason, message: string, state: 'paused' | 'requires_attention'): Promise<void> {
    for (const t of this.activeTasks.values()) {
      if (t.state === 'in_progress') {
        t.state = 'paused';
        for (const s of t.stages) if (s.state === 'in_progress') s.state = 'pending';
        await this.saveTask(t);
      }
    }
    job.state = state;
    job.pause = { reason, message, at: this.now() };
    job.wait = null;
    await this.saveJob(job);
    const ctx = { platform: job.platform, operation: job.operation, jobId: job.id } as const;
    if (reason === 'user') await this.deps.log.paused('User paused operation.', ctx);
    else await this.deps.log.paused(message, ctx);
    if (state === 'requires_attention' || reason !== 'user') this.emit({ type: 'attention', job });
    this.updateProgress(job, null, null, message);
  }

  private async setPausedInactive(job: JobRecord, reason: PauseReason, message: string): Promise<JobRecord> {
    job.state = 'paused';
    job.pause = { reason, message, at: this.now() };
    job.updatedAt = this.now();
    await this.deps.queue.putJob(job);
    await this.deps.log.paused('User paused operation.', { platform: job.platform, operation: job.operation, jobId: job.id });
    this.emit({ type: 'job', job });
    return job;
  }

  private async finalizeCanceled(job: JobRecord, tasks: TaskRecord[]): Promise<JobRecord> {
    for (const t of tasks) {
      if (!isTerminalTaskState(t.state)) {
        t.state = 'canceled';
        t.partial = isPartial(t);
        t.updatedAt = this.now();
      }
    }
    await this.deps.queue.putTasks(tasks);
    if (this.activeJob?.id === job.id) for (const t of tasks) this.activeTasks.set(t.id, t);
    job.state = 'canceled';
    job.pause = null;
    job.wait = null;
    job.finishedAt = this.now();
    job.totals = computeTotals(tasks);
    job.updatedAt = this.now();
    await this.deps.queue.putJob(job);
    this.emit({ type: 'job', job });
    await this.deps.log.warn(`Job ${job.id} stopped by user. ${job.totals.completed} completed, ${job.totals.canceled} canceled.`, { platform: job.platform, operation: job.operation, jobId: job.id });
    return job;
  }

  private async finishJob(job: JobRecord): Promise<void> {
    job.state = 'completed';
    job.finishedAt = this.now();
    job.pause = null;
    job.wait = null;
    await this.saveJob(job);
    const t = job.totals;
    const level = t.failed > 0 ? 'warn' : 'success';
    await this.deps.log[level](
      `${OPERATION_LABELS[job.operation]} job ${job.id} finished: ${t.completed} succeeded, ${t.failed} failed, ${t.skipped} skipped${t.partial ? `, ${t.partial} overwritten but not deleted` : ''}.`,
      { platform: job.platform, operation: job.operation, jobId: job.id },
    );
  }
}

/** Control object used when verifying during a stop: waits are not aborted. */
class RunControlNoAbort {
  readonly pause = false;
  readonly cancel = false;
  readonly abort = new AbortController();
}
