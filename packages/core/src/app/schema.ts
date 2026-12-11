import type { DatabaseSchema } from '@ss98/storage';

export const COLLECTIONS = {
  items: 'items',
  jobs: 'jobs',
  tasks: 'tasks',
  logs: 'logs',
  backups: 'backups',
  exclusions: 'exclusions',
  accounts: 'accounts',
} as const;

/** Declarative schema shared by every storage implementation (IndexedDB today, SQLite later). */
export const DB_SCHEMA: DatabaseSchema = {
  name: 'social-scrubber-98',
  version: 1,
  collections: [
    { name: COLLECTIONS.items, indexes: ['accountKey', 'platform'] },
    { name: COLLECTIONS.jobs, indexes: ['state', 'platform'] },
    { name: COLLECTIONS.tasks, indexes: ['jobId', 'itemId'] },
    { name: COLLECTIONS.logs, indexes: ['ts'] },
    { name: COLLECTIONS.backups, indexes: ['platform'] },
    { name: COLLECTIONS.exclusions, indexes: ['platform'] },
    { name: COLLECTIONS.accounts, indexes: ['platform'] },
  ],
};

export type ExclusionType = 'item' | 'subreddit' | 'channel';

export interface ExclusionRecord {
  /** `${platform}:${type}:${value}` */
  id: string;
  platform: string;
  type: ExclusionType;
  value: string;
  label: string;
  createdAt: string;
}

export function exclusionId(platform: string, type: ExclusionType, value: string): string {
  return `${platform}:${type}:${type === 'item' ? value : value.toLowerCase()}`;
}
