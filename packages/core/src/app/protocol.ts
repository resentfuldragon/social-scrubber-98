/**
 * The application API exposed by ScrubberService to user interfaces.
 *
 * It is transport-agnostic: the Firefox extension carries it over
 * runtime.Port messaging, the dev harness calls it in-process, and a future
 * desktop app could carry it over Electron IPC or Native Messaging. Every
 * argument and return value is structured-clone/JSON safe.
 */
import type {
  AccountIdentity,
  AppSettings,
  AuthStatus,
  BackupFormat,
  BackupMeta,
  ContentItem,
  ItemStatus,
  JobOptions,
  JobRecord,
  LogEntry,
  LogQuery,
  OperationKind,
  PlatformDescriptor,
  PlatformId,
  ReplacementSpec,
  TaskRecord,
} from '@ss98/shared-types';
import type { EntitlementSnapshot } from '@ss98/entitlements';
import type { JobProgress } from '../engine/index.ts';
import type { ExclusionRecord, ExclusionType } from './schema.ts';

export interface ScanState {
  platform: PlatformId;
  state: 'idle' | 'running' | 'completed' | 'canceled' | 'failed';
  mode: 'full' | 'refresh';
  /** Target ids being scanned (e.g. ["comments", "posts"]). */
  targets: string[];
  currentTarget: string | null;
  account: AccountIdentity | null;
  /** Items returned by the platform during this scan (including already-known ones). */
  discovered: number;
  /** Items that were new to the local cache. */
  added: number;
  pages: number;
  label: string | null;
  warning: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface PlatformOverview {
  descriptor: PlatformDescriptor;
  auth: AuthStatus | null;
  /** Account whose cached comments are shown (signed-in account, or the last one scanned). */
  account: AccountIdentity | null;
  counts: { discovered: number; processed: number; successful: number; failed: number; partial: number; queued: number };
  scan: ScanState;
  lastScanAt: string | null;
}

export interface Overview {
  appVersion: string;
  platforms: PlatformOverview[];
  progress: JobProgress | null;
  activeJobs: number;
  attentionJobs: JobRecord[];
  entitlements: EntitlementSnapshot;
  settings: AppSettings;
}

export interface ItemListing {
  account: AccountIdentity | null;
  items: { item: ContentItem; status: ItemStatus }[];
}

export interface JobPreview {
  platform: PlatformId;
  account: AccountIdentity;
  operation: OperationKind;
  eligible: number;
  excluded: number;
  alreadyQueued: number;
  alreadyDeleted: number;
  /** Eligible items by kind (replies count as comments). */
  byType: { posts: number; comments: number };
  backup: { covered: number; total: number; latest: BackupMeta | null; autoSnapshot: boolean };
  irreversible: boolean;
  irreversibleText: string;
  disclaimer: string;
  /** Word the user must type, or null when below the threshold. */
  typedConfirmation: string | null;
  sample: { id: string; preview: string | null; date: string | null; context: string | null }[];
}

export interface CreateJobRequest {
  platform: PlatformId;
  operation: OperationKind;
  itemIds: string[];
  /** The account id the user saw in the confirmation dialog. */
  expectedAccountId: string;
  replacement: ReplacementSpec | null;
  options?: JobOptions;
  confirmation: { acknowledged: boolean; typed?: string };
}

export interface CreateJobResponse {
  job: JobRecord;
  skippedDuplicates: number;
  skippedAlreadyDeleted: number;
  skippedNotOwned: number;
  skippedMissing: number;
  skippedExcluded: number;
  backupId: string | null;
}

export type DataScope = 'items' | 'history' | 'logs' | 'settings' | 'backups' | 'all';

export interface ExportedFile {
  filename: string;
  mime: string;
  content: string;
}

export interface ScrubberApi {
  overview(): Promise<Overview>;
  checkAuth(platform: PlatformId): Promise<AuthStatus>;
  /** `target` is a TargetSpec id, or "all" (default) for every target the platform offers. */
  startScan(platform: PlatformId, mode: 'full' | 'refresh', target?: string): Promise<ScanState>;
  cancelScan(platform: PlatformId): Promise<void>;
  listItems(platform: PlatformId): Promise<ItemListing>;

  listExclusions(platform: PlatformId): Promise<ExclusionRecord[]>;
  addExclusions(platform: PlatformId, type: ExclusionType, values: string[]): Promise<ExclusionRecord[]>;
  removeExclusions(ids: string[]): Promise<void>;

  previewJob(platform: PlatformId, operation: OperationKind, itemIds: string[]): Promise<JobPreview>;
  createJob(req: CreateJobRequest): Promise<CreateJobResponse>;
  pauseJob(jobId: string): Promise<JobRecord>;
  resumeJob(jobId: string, confirmed: boolean): Promise<JobRecord>;
  cancelJob(jobId: string): Promise<JobRecord>;
  retryFailed(jobId: string, confirmed: boolean): Promise<JobRecord>;
  removeJob(jobId: string): Promise<void>;
  listJobs(): Promise<JobRecord[]>;
  listTasks(jobId: string): Promise<TaskRecord[]>;

  createBackup(platform: PlatformId, itemIds: string[] | null, label: string): Promise<BackupMeta | null>;
  exportItems(platform: PlatformId, itemIds: string[] | null, format: BackupFormat): Promise<ExportedFile>;
  listBackups(): Promise<BackupMeta[]>;
  exportBackup(id: string, format: BackupFormat): Promise<ExportedFile>;
  deleteBackup(id: string): Promise<void>;

  queryLogs(q: LogQuery): Promise<LogEntry[]>;
  clearLogs(): Promise<void>;
  exportLogs(format: 'txt' | 'json', q: LogQuery): Promise<ExportedFile>;

  getSettings(): Promise<AppSettings>;
  saveSettings(s: AppSettings): Promise<AppSettings>;
  clearData(scope: DataScope): Promise<void>;
}

export type ApiMethod = keyof ScrubberApi;

export type ServiceEvent =
  | { type: 'items'; platform: PlatformId }
  | { type: 'scan'; scan: ScanState }
  | { type: 'auth'; platform: PlatformId; auth: AuthStatus }
  | { type: 'job'; job: JobRecord }
  | { type: 'task'; task: TaskRecord }
  | { type: 'progress'; progress: JobProgress | null }
  | { type: 'attention'; job: JobRecord }
  | { type: 'log'; entry: LogEntry }
  | { type: 'settings'; settings: AppSettings }
  | { type: 'backups' };

/** Names of API methods that only read state (safe to call from any UI surface). */
export const READ_ONLY_METHODS: ReadonlySet<ApiMethod> = new Set<ApiMethod>([
  'overview',
  'listItems',
  'listExclusions',
  'previewJob',
  'listJobs',
  'listTasks',
  'listBackups',
  'queryLogs',
  'getSettings',
]);

export const API_METHODS: readonly ApiMethod[] = [
  'overview',
  'checkAuth',
  'startScan',
  'cancelScan',
  'listItems',
  'listExclusions',
  'addExclusions',
  'removeExclusions',
  'previewJob',
  'createJob',
  'pauseJob',
  'resumeJob',
  'cancelJob',
  'retryFailed',
  'removeJob',
  'listJobs',
  'listTasks',
  'createBackup',
  'exportItems',
  'listBackups',
  'exportBackup',
  'deleteBackup',
  'queryLogs',
  'clearLogs',
  'exportLogs',
  'getSettings',
  'saveSettings',
  'clearData',
];
