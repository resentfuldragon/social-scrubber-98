import type { ContentType, ItemLifecycle, PlatformId } from './model.ts';
import type { OperationKind, TaskState } from './operations.ts';

/** One archived comment. Contains no credentials or session data by construction. */
export interface BackupItem {
  platform: PlatformId;
  accountName: string;
  commentId: string;
  contentType: ContentType;
  title: string | null;
  text: string | null;
  createdAt: string | null;
  createdAtLabel: string | null;
  permalink: string | null;
  videoTitle: string | null;
  videoUrl: string | null;
  channel: string | null;
  subreddit: string | null;
  threadTitle: string | null;
  linkUrl: string | null;
  replyTo: string | null;
  score: number | null;
  isReply: boolean | null;
  lifecycle: ItemLifecycle;
  selectedOperation: OperationKind | null;
  processingStatus: TaskState | 'not_processed';
}

export interface BackupSnapshot {
  id: string;
  createdAt: string;
  label: string;
  reason: 'manual' | 'pre_job';
  platform: PlatformId;
  accountId: string;
  accountName: string;
  jobId: string | null;
  itemCount: number;
  /** Item ids covered by this snapshot (used to report backup coverage). */
  itemIds: string[];
  items: BackupItem[];
  appVersion: string;
}

export type BackupMeta = Omit<BackupSnapshot, 'items' | 'itemIds'>;

export function metaOf(s: BackupSnapshot): BackupMeta {
  const { items: _items, itemIds: _ids, ...meta } = s;
  return meta;
}
