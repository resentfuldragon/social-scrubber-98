import type { AccountIdentity, ContentType, DiscoveredItem, ItemRef, PlatformId } from './model.ts';
import type { OperationKind, StageKind } from './operations.ts';

/**
 * `supported`   — implemented and enabled.
 * `disabled`    — technically possible but intentionally switched off (e.g. YouTube editing).
 * `unsupported` — the platform/integration cannot do it.
 * `planned`     — reserved for a future release.
 */
export type CapabilityStatus = 'supported' | 'disabled' | 'unsupported' | 'planned';

export interface PlatformCapabilities {
  checkAuth: CapabilityStatus;
  identifyAccount: CapabilityStatus;
  scan: CapabilityStatus;
  delete: CapabilityStatus;
  edit: CapabilityStatus;
  verify: CapabilityStatus;
}

/** Platform-specific filter fields a dashboard should offer. Universal filters are always shown. */
export type PlatformFilterField = 'subreddit' | 'excludedSubreddits' | 'score' | 'length' | 'video' | 'channel' | 'kind';

export type ColumnId = 'preview' | 'date' | 'context' | 'score' | 'kind' | 'channel' | 'status';

/**
 * A kind of content the user can target on a platform (e.g. "posts" or
 * "comments"). Scans and list views are scoped to the selected targets.
 */
export interface TargetSpec {
  id: string;
  /** Plural label, e.g. "Comments", "Posts", "Replies". */
  label: string;
  contentTypes: ContentType[];
}

export interface ColumnSpec {
  id: ColumnId;
  label: string;
  /** Default width in CSS pixels. */
  width: number;
}

export type ComplianceStatus =
  | 'personal_use_unreviewed'
  | 'approval_required'
  | 'approved'
  | 'blocked';

export interface PlatformDescriptor {
  id: PlatformId;
  name: string;
  /** Icon identifier from the retro icon set. */
  iconId: string;
  contentTypes: ContentType[];
  /** What the user can target. Platforms with one target show no target selector. */
  targets: TargetSpec[];
  capabilities: PlatformCapabilities;
  /** Operations offered to the user, derived from capabilities but explicit for clarity. */
  operations: OperationKind[];
  filterFields: PlatformFilterField[];
  columns: ColumnSpec[];
  /** Label for the "context" column, e.g. "Subreddit" or "Video". */
  contextLabel: string;
  integration: {
    method: string;
    summary: string;
    /** Entry point opened in a worker tab. */
    startUrl: string;
    /** Host permission match patterns required by this platform. */
    hostPermissions: string[];
    verification: string;
    /** The worker page must stay visible (dynamic loading stalls in hidden tabs). */
    requiresVisiblePage: boolean;
  };
  pacing: {
    /** Floor the user cannot go below. */
    minimumIntervalMs: number;
    defaultIntervalMs: number;
  };
  limitations: string[];
  compliance: {
    status: ComplianceStatus;
    notes: string;
    releaseBlockers: string[];
  };
  /** Shown before destructive operations. */
  archiveDisclaimer: string;
}

export type AuthState = 'signed_in' | 'signed_out' | 'unknown';

export interface AuthStatus {
  state: AuthState;
  account: AccountIdentity | null;
  detail: string | null;
  checkedAt: string;
}

export interface ScanPage {
  items: DiscoveredItem[];
  /** Opaque cursor for the next call; null when done. */
  cursor: string | null;
  done: boolean;
  progressLabel: string | null;
  /** Non-fatal warning, e.g. "listing limit reached". */
  warning: string | null;
}

export interface ScanOptions {
  /** TargetSpec id to scan. */
  target?: string;
}

export type Expectation = { kind: 'deleted' } | { kind: 'edited'; text: string };

export interface VerificationResult {
  verified: boolean;
  observed: 'deleted' | 'edited' | 'present' | 'unchanged' | 'unknown';
  detail: string | null;
}

export interface StageOutcome {
  /** Platform acknowledged the action (verification is a separate stage). */
  acknowledged: boolean;
  detail: string | null;
}

export type VerificationPolicy = { mode: 'immediate' } | { mode: 'batched'; batchSize: number };

/**
 * The contract every platform adapter implements. The core engine only talks to
 * this interface; how the adapter reaches the platform (content script, Playwright,
 * Native Messaging) is hidden behind it.
 */
export interface PlatformAdapter {
  readonly descriptor: PlatformDescriptor;

  /** Open/attach whatever the adapter needs (e.g. a worker tab). Idempotent. */
  prepare(signal?: AbortSignal): Promise<void>;

  checkAuth(signal?: AbortSignal): Promise<AuthStatus>;

  /** Cheap identity check used before every destructive stage. Null when signed out. */
  getCurrentAccount(signal?: AbortSignal): Promise<AccountIdentity | null>;

  /** Read one page of history for one target (defaults to the first target). */
  scan(cursor: string | null, signal?: AbortSignal, options?: ScanOptions): Promise<ScanPage>;

  deleteItem(ref: ItemRef, expectedAccount: AccountIdentity, signal?: AbortSignal): Promise<StageOutcome>;

  editItem(ref: ItemRef, text: string, expectedAccount: AccountIdentity, signal?: AbortSignal): Promise<StageOutcome>;

  verify(ref: ItemRef, expectation: Expectation, signal?: AbortSignal): Promise<VerificationResult>;

  /** Optional bulk verification (required when the policy for a stage is `batched`). */
  verifyMany?(refs: ItemRef[], expectation: Expectation, signal?: AbortSignal): Promise<Map<string, VerificationResult>>;

  verificationPolicy(stage: Extract<StageKind, 'verify_edit' | 'verify_delete'>): VerificationPolicy;

  /** Release resources (close worker tab, etc.). */
  release(): Promise<void>;
}

export function capabilityEnabled(status: CapabilityStatus): boolean {
  return status === 'supported';
}

export function operationsForCapabilities(c: PlatformCapabilities): OperationKind[] {
  const ops: OperationKind[] = [];
  if (capabilityEnabled(c.delete)) ops.push('delete');
  if (capabilityEnabled(c.edit)) ops.push('scramble');
  if (capabilityEnabled(c.edit) && capabilityEnabled(c.delete)) ops.push('scramble_delete');
  return ops;
}
