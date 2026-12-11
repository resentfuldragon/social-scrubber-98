import type { OperationKind } from './operations.ts';
import type { PlatformId } from './model.ts';

export type LogLevel = 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR' | 'PAUSED';

export const LOG_LEVELS: readonly LogLevel[] = ['INFO', 'SUCCESS', 'WARNING', 'ERROR', 'PAUSED'];

/** Operation categories for log filtering (superset of destructive operations). */
export type LogOperation = OperationKind | 'scan' | 'backup' | 'auth' | 'settings' | 'data' | 'system';

export interface LogEntry {
  id: string;
  ts: string;
  level: LogLevel;
  platform: PlatformId | null;
  operation: LogOperation | null;
  jobId: string | null;
  message: string;
}

export interface LogQuery {
  platform?: PlatformId | null;
  operation?: LogOperation | null;
  levels?: LogLevel[];
  search?: string;
  limit?: number;
}
