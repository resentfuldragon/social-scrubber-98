import type { ItemListing, JobProgress, Overview, PlatformOverview } from '@ss98/core';
import { type BackupMeta, type FilterSpec, type JobRecord, type LogEntry, emptyFilter } from '@ss98/shared-types';
import type { ControlClient } from '../shared/client.ts';
import { applyAppearance } from '../shared/env.ts';

export type Topic = 'overview' | 'items' | 'selection' | 'filters' | 'jobs' | 'backups' | 'log' | 'progress' | 'connection';

type Listener = (detail?: unknown) => void;

/**
 * Client-side view state for the Control Panel. All authoritative data lives
 * in the background service; this store caches it and refreshes on events.
 */
export class Store {
  overview: Overview | null = null;
  readonly items = new Map<string, ItemListing>();
  readonly selection = new Map<string, Set<string>>();
  readonly filters = new Map<string, FilterSpec>();
  /** Selected target per platform: a TargetSpec id or "all". */
  readonly targets = new Map<string, string>();
  jobs: JobRecord[] = [];
  backups: BackupMeta[] = [];
  progress: JobProgress | null = null;
  connected = true;
  private readonly listeners = new Map<Topic, Set<Listener>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly attentionSeen = new Set<string>();
  onAttention: ((job: JobRecord) => void) | null = null;

  constructor(readonly client: ControlClient) {
    client.on((e) => {
      switch (e.type) {
        case 'connection':
          this.connected = e.connected;
          this.emit('connection');
          if (e.connected) void this.refreshAll();
          break;
        case 'items':
          this.debounce(`items:${e.platform}`, () => void this.refreshItems(e.platform), 300);
          this.debounce('overview', () => void this.refreshOverview(), 400);
          break;
        case 'scan':
          if (this.overview) {
            const p = this.overview.platforms.find((x) => x.descriptor.id === e.scan.platform);
            if (p) p.scan = e.scan;
            this.emit('overview');
          }
          break;
        case 'auth':
          this.debounce('overview', () => void this.refreshOverview(), 100);
          break;
        case 'task':
          // Keep row statuses current while a job runs (throttled: listings can be large).
          this.debounce(`items:${e.task.platform}`, () => void this.refreshItems(e.task.platform), 1000);
          break;
        case 'job':
          this.upsertJob(e.job);
          this.debounce('overview', () => void this.refreshOverview(), 400);
          break;
        case 'progress':
          this.progress = e.progress;
          this.emit('progress');
          break;
        case 'attention':
          if (e.job && !this.attentionSeen.has(`${e.job.id}:${e.job.pause?.at}`)) {
            this.attentionSeen.add(`${e.job.id}:${e.job.pause?.at}`);
            this.onAttention?.(e.job);
          }
          break;
        case 'log':
          this.emit('log', e.entry as LogEntry);
          break;
        case 'settings':
          if (this.overview) this.overview.settings = e.settings;
          applyAppearance(e.settings.appearance);
          this.emit('overview');
          break;
        case 'backups':
          this.debounce('backups', () => void this.refreshBackups(), 200);
          break;
        default:
          break;
      }
    });
  }

  on(topic: Topic, fn: Listener): () => void {
    let set = this.listeners.get(topic);
    if (!set) this.listeners.set(topic, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  emit(topic: Topic, detail?: unknown): void {
    for (const l of this.listeners.get(topic) ?? []) l(detail);
  }

  private debounce(key: string, fn: () => void, ms: number): void {
    if (this.timers.has(key)) return;
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        fn();
      }, ms),
    );
  }

  private upsertJob(job: JobRecord): void {
    const i = this.jobs.findIndex((j) => j.id === job.id);
    if (i >= 0) this.jobs[i] = job;
    else this.jobs.unshift(job);
    this.emit('jobs');
  }

  platform(id: string): PlatformOverview | undefined {
    return this.overview?.platforms.find((p) => p.descriptor.id === id);
  }

  selected(platform: string): Set<string> {
    let s = this.selection.get(platform);
    if (!s) this.selection.set(platform, (s = new Set()));
    return s;
  }

  setSelection(platform: string, next: Set<string>): void {
    this.selection.set(platform, next);
    this.emit('selection', platform);
  }

  target(platform: string): string {
    return this.targets.get(platform) ?? 'all';
  }

  setTarget(platform: string, target: string): void {
    this.targets.set(platform, target);
    this.emit('filters', platform);
  }

  filter(platform: string): FilterSpec {
    let f = this.filters.get(platform);
    if (!f) this.filters.set(platform, (f = emptyFilter()));
    return f;
  }

  setFilter(platform: string, f: FilterSpec): void {
    this.filters.set(platform, f);
    this.emit('filters', platform);
  }

  async refreshOverview(): Promise<void> {
    this.overview = await this.client.api.overview();
    this.progress = this.overview.progress;
    applyAppearance(this.overview.settings.appearance);
    this.emit('overview');
    this.emit('progress');
  }

  async refreshItems(platform: string): Promise<void> {
    const listing = await this.client.api.listItems(platform);
    this.items.set(platform, listing);
    // Drop selections that no longer exist or became excluded.
    const valid = new Set(listing.items.filter((v) => v.status !== 'excluded').map((v) => v.item.id));
    const sel = this.selected(platform);
    const pruned = new Set([...sel].filter((id) => valid.has(id)));
    if (pruned.size !== sel.size) this.selection.set(platform, pruned);
    this.emit('items', platform);
    this.emit('selection', platform);
  }

  async refreshJobs(): Promise<void> {
    this.jobs = await this.client.api.listJobs();
    this.emit('jobs');
  }

  async refreshBackups(): Promise<void> {
    this.backups = await this.client.api.listBackups();
    this.emit('backups');
  }

  async refreshAll(): Promise<void> {
    await this.refreshOverview();
    await Promise.all([...(this.overview?.platforms ?? []).map((p) => this.refreshItems(p.descriptor.id)), this.refreshJobs(), this.refreshBackups()]);
  }
}
