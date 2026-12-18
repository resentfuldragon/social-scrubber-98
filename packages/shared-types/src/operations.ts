import type { AccountIdentity, ContentType, PlatformId } from './model.ts';
import type { ErrorInfo } from './errors.ts';

export type OperationKind = 'delete' | 'scramble' | 'scramble_delete';

export type StageKind = 'edit' | 'verify_edit' | 'delete' | 'verify_delete';

/** Ordered stages for each operation. Every destructive stage is followed by an independent verification stage. */
export const OPERATION_STAGES: Readonly<Record<OperationKind, readonly StageKind[]>> = {
  delete: ['delete', 'verify_delete'],
  scramble: ['edit', 'verify_edit'],
  scramble_delete: ['edit', 'verify_edit', 'delete', 'verify_delete'],
};

export const OPERATION_LABELS: Readonly<Record<OperationKind, string>> = {
  delete: 'Delete',
  scramble: 'Scramble',
  scramble_delete: 'Scramble and Delete',
};

export const STAGE_LABELS: Readonly<Record<StageKind, string>> = {
  edit: 'Overwriting comment',
  verify_edit: 'Verifying overwrite',
  delete: 'Deleting comment',
  verify_delete: 'Verifying deletion',
};

export function operationRequiresEdit(op: OperationKind): boolean {
  return op === 'scramble' || op === 'scramble_delete';
}

export function operationRequiresDelete(op: OperationKind): boolean {
  return op === 'delete' || op === 'scramble_delete';
}

export interface ReplacementSpec {
  /** `words`: random safe-for-work words generated locally. `custom`: user supplied text. */
  mode: 'words' | 'custom';
  customText?: string;
  /** Approximate length of generated text. `match` mirrors the original length where known. */
  wordsLength?: 'match' | 'short' | 'medium' | 'long';
}

export interface JobOptions {
  /**
   * Scramble and Delete only: if the platform refuses the overwrite because the comment
   * is archived or locked, skip the overwrite and still delete the comment.
   */
  deleteIfEditRefused?: boolean;
}

export type TaskState =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'paused'
  | 'canceled'
  | 'requires_attention';

export const TASK_STATE_LABELS: Readonly<Record<TaskState, string>> = {
  pending: 'Pending',
  in_progress: 'In Progress',
  completed: 'Completed',
  failed: 'Failed',
  skipped: 'Skipped',
  paused: 'Paused',
  canceled: 'Canceled',
  requires_attention: 'Requires Attention',
};

export type StageState = 'pending' | 'in_progress' | 'completed' | 'failed' | 'skipped';

export interface StageRecord {
  kind: StageKind;
  state: StageState;
  startedAt: string | null;
  completedAt: string | null;
  attempts: number;
  error: string | null;
  /** Free-form verification detail, e.g. "author is [deleted]". */
  detail: string | null;
}

export interface TaskRecord {
  /** `${jobId}:${itemId}` — one task per item per job (duplicate prevention). */
  id: string;
  jobId: string;
  itemId: string;
  platform: PlatformId;
  accountId: string;
  nativeId: string;
  /** Kind of content (post/comment/reply). Optional for records created before posts were supported. */
  contentType?: ContentType;
  operation: OperationKind;
  order: number;
  state: TaskState;
  stages: StageRecord[];
  attempts: number;
  lastError: ErrorInfo | null;
  /** The replacement text applied by an edit stage (needed for verification). */
  replacementText: string | null;
  /** True when a destructive stage succeeded but a later one did not (e.g. overwritten, not deleted). */
  partial: boolean;
  /** Short preview for queue display. Null when original-text storage is disabled. */
  preview: string | null;
  skipReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export type JobState = 'pending' | 'running' | 'paused' | 'completed' | 'canceled' | 'requires_attention';

export const JOB_STATE_LABELS: Readonly<Record<JobState, string>> = {
  pending: 'Queued',
  running: 'Running',
  paused: 'Paused',
  completed: 'Completed',
  canceled: 'Canceled',
  requires_attention: 'Requires Attention',
};

export type PauseReason =
  | 'user'
  | 'rate_limited'
  | 'session_expired'
  | 'account_changed'
  | 'network'
  | 'unexpected_platform'
  | 'restart'
  | 'too_many_failures'
  | 'page_unavailable'
  | 'verification_throttled';

export interface PauseInfo {
  reason: PauseReason;
  message: string;
  at: string;
}

/** A cooldown during which a running job waits (e.g. platform rate limit). */
export interface WaitInfo {
  reason: PauseReason;
  message: string;
  until: string;
}

export interface JobTotals {
  total: number;
  pending: number;
  inProgress: number;
  completed: number;
  failed: number;
  skipped: number;
  canceled: number;
  attention: number;
  /** Tasks where an overwrite succeeded but deletion did not. */
  partial: number;
}

export interface JobRecord {
  id: string;
  platform: PlatformId;
  account: AccountIdentity;
  operation: OperationKind;
  replacement: ReplacementSpec | null;
  options: JobOptions;
  state: JobState;
  pause: PauseInfo | null;
  wait: WaitInfo | null;
  /** Set when the job was interrupted (e.g. browser restart): the user must explicitly confirm before destructive work resumes. */
  requiresConfirmation: boolean;
  totals: JobTotals;
  backupId: string | null;
  createdAt: string;
  authorizedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

export function emptyTotals(): JobTotals {
  return { total: 0, pending: 0, inProgress: 0, completed: 0, failed: 0, skipped: 0, canceled: 0, attention: 0, partial: 0 };
}

export function isTerminalTaskState(state: TaskState): boolean {
  return state === 'completed' || state === 'failed' || state === 'skipped' || state === 'canceled';
}

export function isActiveJobState(state: JobState): boolean {
  return state === 'pending' || state === 'running' || state === 'paused' || state === 'requires_attention';
}
