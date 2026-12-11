import type { ContentType } from './model.ts';

/** Derived per-item processing status shown in lists and used by the status filter. */
export type ItemStatus = 'not_processed' | 'queued' | 'completed' | 'failed' | 'partial' | 'excluded' | 'deleted_elsewhere';

export const ITEM_STATUS_LABELS: Readonly<Record<ItemStatus, string>> = {
  not_processed: 'Not processed',
  queued: 'Queued',
  completed: 'Done',
  failed: 'Failed',
  partial: 'Overwritten, not deleted',
  excluded: 'Excluded',
  deleted_elsewhere: 'Already deleted',
};


export interface FilterSpec {
  /** Limit to these content types (empty = all). Driven by the target selector. */
  contentTypes: ContentType[];
  /** Comma or newline separated keywords. */
  keywordsInclude: string;
  keywordsExclude: string;
  includeMode: 'any' | 'all';
  /** Inclusive lower bound, `YYYY-MM-DD` (comments newer than / on this date). */
  dateFrom: string | null;
  /** Inclusive upper bound, `YYYY-MM-DD` (comments older than / on this date). */
  dateTo: string | null;
  statuses: ItemStatus[];
  /** Reddit */
  subreddits: string;
  excludedSubreddits: string;
  scoreMin: number | null;
  scoreMax: number | null;
  lengthMin: number | null;
  lengthMax: number | null;
  /** YouTube */
  video: string;
  channel: string;
  kind: 'any' | 'comment' | 'reply';
  /**
   * What to do with items whose metadata needed by an active filter is unavailable.
   * Defaults to `exclude` so destructive selections never silently include unknowns.
   */
  unknownMetadata: 'exclude' | 'include';
}

export function emptyFilter(): FilterSpec {
  return {
    contentTypes: [],
    keywordsInclude: '',
    keywordsExclude: '',
    includeMode: 'any',
    dateFrom: null,
    dateTo: null,
    statuses: [],
    subreddits: '',
    excludedSubreddits: '',
    scoreMin: null,
    scoreMax: null,
    lengthMin: null,
    lengthMax: null,
    video: '',
    channel: '',
    kind: 'any',
    unknownMetadata: 'exclude',
  };
}
