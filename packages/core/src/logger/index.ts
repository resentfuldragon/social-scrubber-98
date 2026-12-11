import type { LogEntry, LogLevel, LogOperation, LogQuery, PlatformId } from '@ss98/shared-types';
import type { Collection } from '@ss98/storage';
import { type Clock, isoNow, newId, systemClock } from '../util/index.ts';

const EMAIL = /([A-Za-z0-9._%+-]{1,2})[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;
// Long opaque tokens (session ids, modhashes, bearer tokens, cookies).
const TOKEN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{28,}\b/g;
const KEYED_SECRET = /\b(modhash|uh|token|access_token|refresh_token|cookie|session|sid|sapisid|authorization|bearer)\b(\s*[:=]\s*|\s+)("[^"]*"|'[^']*'|[^\s,;]+)/gi;

/** Remove credentials and mask personal data before anything is written to the log. */
export function redact(message: string): string {
  return message
    .replace(KEYED_SECRET, (_m, k: string, sep: string) => `${k}${sep}[redacted]`)
    .replace(EMAIL, (_m, head: string, domain: string) => `${head}***@${domain}`)
    .replace(TOKEN, '[redacted]')
    .slice(0, 2000);
}

export interface LogContext {
  platform?: PlatformId | null;
  operation?: LogOperation | null;
  jobId?: string | null;
}

export type LogListener = (entry: LogEntry) => void;

/**
 * Persistent activity log. Entries are redacted on write; comment text should
 * never be passed in — reference comments by id.
 */
export class ActivityLog {
  private readonly listeners = new Set<LogListener>();

  constructor(
    private readonly store: Collection<LogEntry>,
    private readonly clock: Clock = systemClock,
  ) {}

  onEntry(fn: LogListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async log(level: LogLevel, message: string, ctx: LogContext = {}): Promise<LogEntry> {
    const entry: LogEntry = {
      id: newId('log', this.clock),
      ts: isoNow(this.clock),
      level,
      platform: ctx.platform ?? null,
      operation: ctx.operation ?? null,
      jobId: ctx.jobId ?? null,
      message: redact(message),
    };
    try {
      await this.store.put(entry);
    } catch {
      // Logging must never break processing.
    }
    for (const l of this.listeners) {
      try {
        l(entry);
      } catch {
        /* ignore listener errors */
      }
    }
    return entry;
  }

  info(m: string, c?: LogContext): Promise<LogEntry> {
    return this.log('INFO', m, c);
  }
  success(m: string, c?: LogContext): Promise<LogEntry> {
    return this.log('SUCCESS', m, c);
  }
  warn(m: string, c?: LogContext): Promise<LogEntry> {
    return this.log('WARNING', m, c);
  }
  error(m: string, c?: LogContext): Promise<LogEntry> {
    return this.log('ERROR', m, c);
  }
  paused(m: string, c?: LogContext): Promise<LogEntry> {
    return this.log('PAUSED', m, c);
  }

  async query(q: LogQuery = {}): Promise<LogEntry[]> {
    const all = await this.store.all();
    const search = q.search?.trim().toLowerCase();
    const levels = q.levels && q.levels.length ? new Set(q.levels) : null;
    const out = all
      .filter((e) => (q.platform ? e.platform === q.platform : true))
      .filter((e) => (q.operation ? e.operation === q.operation : true))
      .filter((e) => (levels ? levels.has(e.level) : true))
      .filter((e) => (search ? e.message.toLowerCase().includes(search) : true))
      .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.id < b.id ? -1 : 1));
    return q.limit ? out.slice(-q.limit) : out;
  }

  async clear(): Promise<void> {
    await this.store.clear();
  }

  /** Delete entries older than the retention window. */
  async prune(retentionDays: number): Promise<number> {
    const cutoff = this.clock.now() - retentionDays * 86_400_000;
    const all = await this.store.all();
    const old = all.filter((e) => Date.parse(e.ts) < cutoff).map((e) => e.id);
    await this.store.deleteMany(old);
    return old.length;
  }
}

export function formatLogLine(e: LogEntry): string {
  const where = [e.platform, e.operation].filter(Boolean).join('/');
  return `${e.ts} [${e.level}]${where ? ` (${where})` : ''} ${e.message}`;
}

export function exportLogs(entries: readonly LogEntry[], format: 'txt' | 'json'): { filename: string; mime: string; content: string } {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  if (format === 'json') {
    return { filename: `social-scrubber-98-log-${stamp}.json`, mime: 'application/json', content: JSON.stringify(entries, null, 2) };
  }
  const header = `Social Scrubber 98 activity log — exported ${new Date().toISOString()}\r\n${'='.repeat(60)}\r\n`;
  return { filename: `social-scrubber-98-log-${stamp}.txt`, mime: 'text/plain', content: header + entries.map(formatLogLine).join('\r\n') + '\r\n' };
}
